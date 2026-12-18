import { spawn } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import type { McpEvent, Mission } from '@shared/types'
import { handleMcp } from '../src/main/mcp'
import type { BoardItem } from '@shared/board'
import { MCP_SERVER, MCP_TOOLS } from '../src/main/mcpServer'
import { agentCommand as agentArgv, commandText, findAgent, sldevMcp } from '@renderer/lib/agents'

const agentCommand = (...a: Parameters<typeof agentArgv>): string => commandText(agentArgv(...a))

const server = sldevMcp({ command: '/opt/sldev/sldev-io', script: '/data/sldev-mcp.cjs' }, 'm-1')

describe('attaching the MCP server', () => {
  it('Claude Code gets an inline --mcp-config', () => {
    const cmd = agentCommand(findAgent('claude'), {}, 'go', undefined, { mcp: server })
    expect(cmd).toBe(
      `claude --mcp-config '{"mcpServers":{"sldev":{"type":"stdio","command":"/opt/sldev/sldev-io","args":["/data/sldev-mcp.cjs","--mission","m-1"],"env":{"ELECTRON_RUN_AS_NODE":"1"}}}}' go`
    )
  })
  it('Codex gets a -c inline table before the exec subcommand', () => {
    expect(agentCommand(findAgent('codex'), { print: true }, 'go', undefined, { mcp: server })).toBe(
      `codex -c 'mcp_servers.sldev={command="/opt/sldev/sldev-io",args=["/data/sldev-mcp.cjs","--mission","m-1"],env={ELECTRON_RUN_AS_NODE="1"}}' exec go`
    )
  })
  it('agents without a per-run flag are left alone', () => {
    expect(agentCommand(findAgent('gemini'), {}, 'go', undefined, { mcp: server })).toBe('gemini -i go')
  })
})

/** Runs the real server script over stdio against a stand-in for the app's loopback server. */
async function session(lines: object[]): Promise<{ replies: Record<string, unknown>[]; calls: Record<string, unknown>[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'sldev-mcp-'))
  const calls: Record<string, unknown>[] = []
  const http = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      calls.push({ token: req.headers['x-sldev-token'], url: req.url, ...JSON.parse(body) })
      res.end(JSON.stringify({ text: 'Status updated.' }))
    })
  })
  const port = await new Promise<number>((r) => http.listen(0, '127.0.0.1', () => r((http.address() as { port: number }).port)))
  writeFileSync(join(dir, 'sldev-mcp.cjs'), MCP_SERVER)
  writeFileSync(join(dir, 'mcp-endpoint.json'), JSON.stringify({ port, token: 'secret' }))
  const child = spawn(process.execPath, [join(dir, 'sldev-mcp.cjs'), '--mission', 'm-1'], { cwd: dir })
  const replies: Record<string, unknown>[] = []
  let out = ''
  child.stdout.on('data', (d) => {
    out += d
    let i
    while ((i = out.indexOf('\n')) >= 0) {
      replies.push(JSON.parse(out.slice(0, i)))
      out = out.slice(i + 1)
    }
  })
  for (const l of lines) child.stdin.write(JSON.stringify(l) + '\n')
  const want = lines.filter((l) => 'id' in l).length
  for (let t = 0; t < 100 && replies.length < want; t++) await new Promise((r) => setTimeout(r, 30))
  child.kill()
  http.close()
  return { replies, calls }
}

describe('the MCP server', () => {
  it('speaks MCP over stdio and forwards tool calls with the token from its endpoint file', async () => {
    const { replies, calls } = await session([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sldev_status', arguments: { state: 'needs_input', message: 'Which database?' } } },
      { jsonrpc: '2.0', id: 4, method: 'nope' }
    ])
    const byId = (id: number) => replies.find((r) => r.id === id)!
    expect(byId(1)).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'sldev' } } })
    expect((byId(2).result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name))
    expect(byId(3)).toMatchObject({ id: 3, result: { content: [{ type: 'text', text: 'Status updated.' }], isError: false } })
    expect(byId(4)).toMatchObject({ id: 4, error: { code: -32601 } })
    expect(calls).toEqual([{ token: 'secret', url: '/mcp', mission: 'm-1', tool: 'sldev_status', args: { state: 'needs_input', message: 'Which database?' }, cwd: expect.any(String) }])
  })
})

describe('tool calls', () => {
  const m = (id: string, root: string, extra: Partial<Mission> = {}): Mission => ({ id, title: `T ${id}`, prompt: 'p', root, cwd: root, options: { agent: 'codex' }, status: 'working', createdAt: 0, updatedAt: 0, ...extra })
  const deps = (events: McpEvent[]) => ({ missions: () => [m('a', '/p'), m('b', '/p', { status: 'waiting' }), m('c', '/other')], send: (e: McpEvent) => events.push(e) })

  it('status goes to the window', async () => {
    const events: McpEvent[] = []
    expect(await handleMcp({ mission: 'a', tool: 'sldev_status', args: { state: 'done', message: 'Added tests' }, cwd: '/p' }, deps(events))).toEqual({ text: 'Status updated.' })
    expect(events).toEqual([{ mission: 'a', type: 'status', state: 'done', text: 'Added tests' }])
  })
  it('rejects a bad state and unknown sessions', async () => {
    expect((await handleMcp({ mission: 'a', tool: 'sldev_status', args: { state: 'sleeping' }, cwd: '/p' }, deps([]))).error).toContain('working, needs_input or done')
    expect((await handleMcp({ mission: 'zz', tool: 'sldev_rules', args: {}, cwd: '/p' }, deps([]))).error).toContain('not started by sldev-io')
  })
  it('sldev_check reads a draft the way the app will, and says when it sits where the app never looks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sldev-check-'))
    const drafts = join(root, '.sldev', 'drafts')
    mkdirSync(drafts, { recursive: true })
    const wt = join(root, 'wt', '.sldev', 'drafts')
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(drafts, 'mission-ok.md'), '---\ntitle: "Fix: the parser"\n---\nDo it.\n')
    writeFileSync(join(drafts, 'stories-bad.json'), '{"stories": [{"title": "A",}]}')
    writeFileSync(join(wt, 'mission-ok.md'), '---\ntitle: Fine\n---\nDo it.\n')
    const deps = { missions: () => [m('a', root, { cwd: join(root, 'wt') })], send: () => undefined }
    const check = async (path: string) => (await handleMcp({ mission: 'a', tool: 'sldev_check', args: { path }, cwd: root }, deps)).text ?? ''
    expect(await check(join(drafts, 'mission-ok.md'))).toMatch(/OK\. A build mission: "Fix: the parser"/)
    expect(await check(join(drafts, 'stories-bad.json'))).toMatch(/NOT OK[\s\S]*Not valid JSON/)
    // relative to the agent's own folder: a worktree's drafts folder isn't the project's
    expect(await check('.sldev/drafts/mission-ok.md')).toMatch(/OK[\s\S]*reads drafts from .*Move it there/)
    expect((await handleMcp({ mission: 'a', tool: 'sldev_check', args: { path: 'nope.md' }, cwd: root }, deps)).error).toContain('Could not read')
  })
  it('lists the other missions of the same project only', async () => {
    const r = await handleMcp({ mission: 'a', tool: 'sldev_missions', args: {}, cwd: '/p' }, deps([]))
    expect(r.text).toBe('b · codex · waiting · in place · T b')
  })
  const card = (key: number, root: string, extra: Partial<BoardItem> = {}): BoardItem => ({ id: `i${key}`, root, key, title: `Card ${key}`, body: '', column: 'ready', labels: [], priority: 'normal', createdAt: key, updatedAt: key, order: key, ...extra })
  const withBoard = (events: McpEvent[]) => ({ ...deps(events), board: () => [card(1, '/p', { labels: ['bug'], priority: 'high' }), card(2, '/p', { column: 'done' }), card(3, '/other')] })
  it('lists the board of the same project, by column', async () => {
    expect((await handleMcp({ mission: 'a', tool: 'sldev_board', args: {}, cwd: '/p' }, withBoard([]))).text).toBe('#1 [ready · high · bug] Card 1\n#2 [done] Card 2')
    expect((await handleMcp({ mission: 'a', tool: 'sldev_board', args: { column: 'backlog' }, cwd: '/p' }, withBoard([]))).text).toBe('No cards in backlog.')
  })
  it('files a card for the window to add to Proposed, and says who filed it', async () => {
    const events: McpEvent[] = []
    const r = await handleMcp({ mission: 'a', tool: 'sldev_board_add', args: { title: 'Add tests for auth', details: 'src/auth.ts has none.', labels: ['Tests', 'auth'], priority: 'urgent' }, cwd: '/p' }, withBoard(events))
    expect(r.text).toBe('Filed "Add tests for auth" in Proposed.')
    expect(events).toEqual([{ mission: 'a', type: 'board-add', card: { title: 'Add tests for auth', body: 'src/auth.ts has none.\n\nFiled by codex during mission "T a".', labels: ['tests', 'auth'], priority: 'normal' } }])
  })
  it('rewrites a card it was asked to refine, only in Backlog or Proposed', async () => {
    const events: McpEvent[] = []
    const board = () => [card(1, '/p', { column: 'backlog' }), card(2, '/p', { column: 'progress' })]
    const r = await handleMcp({ mission: 'a', tool: 'sldev_board_update', args: { key: 1, title: 'Add rate limiting', details: '**Acceptance criteria**', labels: ['api'] }, cwd: '/p' }, { ...deps(events), board })
    expect(r.text).toContain('Rewrote #1')
    expect(events).toEqual([{ mission: 'a', type: 'board-update', key: 1, card: { title: 'Add rate limiting', body: '**Acceptance criteria**', labels: ['api'], priority: 'normal' } }])
    expect((await handleMcp({ mission: 'a', tool: 'sldev_board_update', args: { key: 2, title: 'x' }, cwd: '/p' }, { ...deps([]), board })).error).toContain('only cards in Backlog or Proposed')
    expect((await handleMcp({ mission: 'a', tool: 'sldev_board_update', args: { key: 9, title: 'x' }, cwd: '/p' }, { ...deps([]), board })).error).toContain('No card #9')
  })
  it('only a Lead may delegate, and only in the app', async () => {
    const asked: string[] = []
    const lead = async (r: { tool: string }) => (asked.push(r.tool), { text: 'ok' })
    expect((await handleMcp({ mission: 'a', tool: 'sldev_delegate', args: { title: 't', brief: 'b' }, cwd: '/p' }, { ...deps([]), lead })).error).toContain('Only a Lead mission')
    expect((await handleMcp({ mission: 'a', tool: 'sldev_wait', args: {}, cwd: '/p' }, deps([]))).error).toContain('live in the sldev-io app')
    const withLead = { missions: () => [m('l', '/p', { kind: { id: 'lead', name: 'Lead', readOnly: false } })], send: () => undefined, lead }
    expect(await handleMcp({ mission: 'l', tool: 'sldev_integrate', args: { ids: ['x'] }, cwd: '/p' }, withLead)).toEqual({ text: 'ok' })
    expect(asked).toEqual(['sldev_integrate'])
  })
  it('hands a suggested issue to the window, but not from evals, helpers, the CLI or without a title', async () => {
    const asked: Array<{ tool: string; args: Record<string, unknown> }> = []
    const suggest = async (r: { tool: string; args: Record<string, unknown> }) => (asked.push(r), { text: 'Suggested.' })
    expect(await handleMcp({ mission: 'a', tool: 'sldev_suggest_issue', args: { title: 'Fix the flaky test' }, cwd: '/p' }, { ...deps([]), suggest })).toEqual({ text: 'Suggested.' })
    expect(asked.map((r) => r.args.title)).toEqual(['Fix the flaky test'])
    expect((await handleMcp({ mission: 'a', tool: 'sldev_suggest_issue', args: { title: ' ' }, cwd: '/p' }, { ...deps([]), suggest })).error).toBe('title is empty')
    expect((await handleMcp({ mission: 'a', tool: 'sldev_suggest_issue', args: { title: 'x' }, cwd: '/p' }, deps([]))).error).toContain('go through the sldev-io app')
    const helper = { missions: () => [m('e', '/p', { eval: { run: 'r', attempt: 'a' } }), m('h', '/p', { explains: { mission: 'spec:x.md' } })], send: () => undefined, suggest }
    expect((await handleMcp({ mission: 'e', tool: 'sldev_suggest_issue', args: { title: 'x' }, cwd: '/p' }, helper)).error).toContain('does not suggest issues')
    expect((await handleMcp({ mission: 'h', tool: 'sldev_suggest_issue', args: { title: 'x' }, cwd: '/p' }, helper)).error).toContain('does not suggest issues')
    expect(asked).toHaveLength(1)
  })
  it('has no board outside the app (the CLI)', async () => {
    expect((await handleMcp({ mission: 'a', tool: 'sldev_board_add', args: { title: 'x' }, cwd: '/p' }, deps([]))).error).toContain('lives in the sldev-io app')
  })
  it('never reads another project\'s mission', async () => {
    expect((await handleMcp({ mission: 'a', tool: 'sldev_mission_diff', args: { id: 'c' }, cwd: '/p' }, deps([]))).error).toContain('No mission with that id')
  })
})
