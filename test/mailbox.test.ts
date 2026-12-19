import { spawn, spawnSync } from 'child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HookEvent, McpEvent, Mission } from '@shared/types'
import { Mailbox } from '../src/main/mailbox'
import { hookInfoFor, MAILBOX_DIR, startHookServer, stopHookServer } from '../src/main/hooks'
import type { McpRequest } from '../src/main/mcp'

const line = (mission: string, event: string, input: unknown = {}, report?: string): string => JSON.stringify({ mission, event, input: JSON.stringify(input), ...(report ? { report } : {}) }) + '\n'

describe('the mailbox reader', () => {
  let dir: string
  let events: { mission: string; event: string; input: string; report?: string }[]
  let requests: McpRequest[]
  let known: Set<string>
  let box: Mailbox

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-mailbox-'))
    events = []
    requests = []
    known = new Set(['m-1', 'm-2'])
    box = new Mailbox({
      onHook: (mission, event, input, report) => events.push({ mission, event, input, ...(report ? { report } : {}) }),
      onMcp: async (r) => (requests.push(r), r.tool === 'boom' ? Promise.reject(new Error('x')) : { text: `answered ${r.tool}` }),
      known: (id) => known.has(id)
    })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps a partial last line until the rest of it arrives', async () => {
    box.watch(dir)
    const full = line('m-1', 'SessionStart', { session_id: 's1' })
    writeFileSync(join(dir, 'm-1.jsonl'), full + full.slice(0, 20))
    await box.poll()
    expect(events.map((e) => e.event)).toEqual(['SessionStart'])
    appendFileSync(join(dir, 'm-1.jsonl'), full.slice(20))
    await box.poll()
    expect(events.map((e) => e.event)).toEqual(['SessionStart', 'SessionStart'])
    expect(JSON.parse(events[1].input)).toEqual({ session_id: 's1' })
    // nothing new: nothing delivered again
    await box.poll()
    expect(events).toHaveLength(2)
  })

  it('reads every line of a file that grows while it is read, once, across chunks and split characters', async () => {
    box.watch(dir)
    const file = join(dir, 'm-1.jsonl')
    // over a 1 MB chunk, with a multi-byte character in every line so some fall across a chunk's edge
    const big = (n: number): string => line('m-1', 'PreToolUse', { tool_name: 'Edit', n, pad: 'é→'.repeat(700) })
    let text = ''
    for (let i = 0; i < 600; i++) text += big(i)
    writeFileSync(file, text)
    const first = box.poll()
    // appended while the poll is reading
    for (let i = 600; i < 650; i++) appendFileSync(file, big(i))
    await first
    await box.poll()
    const ns = events.map((e) => JSON.parse(e.input).n)
    expect(ns).toEqual([...Array(650).keys()])
    expect(JSON.parse(events[10].input).pad).toBe('é→'.repeat(700))
  })

  it('takes what is in a folder when it is first watched as history', async () => {
    writeFileSync(join(dir, 'm-1.jsonl'), line('m-1', 'Stop'))
    box.watch(dir)
    await box.poll()
    expect(events).toEqual([])
    appendFileSync(join(dir, 'm-1.jsonl'), line('m-1', 'UserPromptSubmit', { prompt: 'again' }))
    // a mission whose file appears later is read from its start
    writeFileSync(join(dir, 'm-2.jsonl'), line('m-2', 'SessionStart'))
    await box.poll()
    expect(events.map((e) => `${e.mission} ${e.event}`).sort()).toEqual(['m-1 UserPromptSubmit', 'm-2 SessionStart'])
  })

  it('starts over on a file that shrank or was made again, and ignores lines naming another mission or torn ones', async () => {
    box.watch(dir)
    const file = join(dir, 'm-1.jsonl')
    writeFileSync(file, line('m-1', 'SessionStart') + line('m-1', 'Stop'))
    await box.poll()
    truncateSync(file, 0)
    writeFileSync(file, line('m-1', 'UserPromptSubmit'))
    await box.poll()
    // deleted and written again, longer than before
    rmSync(file)
    writeFileSync(file, line('m-2', 'Stop') + '{"mission": "m-1", "ev\n' + line('m-1', 'Notification', {}, 'the last words') + line('m-1', 'SessionEnd'))
    await box.poll()
    expect(events.map((e) => e.event)).toEqual(['SessionStart', 'Stop', 'UserPromptSubmit', 'Notification', 'SessionEnd'])
    expect(events[3].report).toBe('the last words')
  })

  it('answers a request file through the handler and removes the request', async () => {
    box.watch(dir)
    writeFileSync(join(dir, 'm-1.123-abc-0.req.json'), JSON.stringify({ mission: 'm-1', tool: 'sldev_status', args: { state: 'working' }, cwd: '/workspace' }))
    writeFileSync(join(dir, 'm-1.123-abc-1.req.json'), JSON.stringify({ mission: 'm-1', tool: 'boom', args: {} }))
    writeFileSync(join(dir, 'm-1.123-abc-2.req.json'), 'not json')
    await box.poll()
    const res = (n: number): string => join(dir, `m-1.123-abc-${n}.res.json`)
    await until(() => [0, 1, 2].every((n) => existsSync(res(n))))
    expect(JSON.parse(readFileSync(res(0), 'utf8'))).toEqual({ text: 'answered sldev_status' })
    expect(JSON.parse(readFileSync(res(1), 'utf8'))).toEqual({ error: 'Bad request' })
    expect(JSON.parse(readFileSync(res(2), 'utf8'))).toEqual({ error: 'Bad request' })
    expect(requests.find((r) => r.tool === 'sldev_status')).toEqual({ mission: 'm-1', tool: 'sldev_status', args: { state: 'working' }, cwd: '/workspace' })
    expect(readdirSync(dir).filter((f) => f.endsWith('.req.json'))).toEqual([])
    // answered once, however often it's polled
    await box.poll()
    expect(requests).toHaveLength(2)
  })

  it("removes a deleted mission's files once they are old, and answers nobody took", async () => {
    box.watch(dir)
    const old = (Date.now() - 11 * 60_000) / 1000
    for (const f of ['m-1.jsonl', 'm-gone.jsonl', 'm-gone.1-a-0.res.json', 'm-1.1-a-0.res.json', 'm-gone.brief.md', 'm-1.brief.md', 'hook-relay.cjs']) {
      writeFileSync(join(dir, f), '')
      utimesSync(join(dir, f), old, old)
    }
    writeFileSync(join(dir, 'm-new.jsonl'), '')
    await box.poll()
    expect(readdirSync(dir).sort()).toEqual(['hook-relay.cjs', 'm-1.brief.md', 'm-1.jsonl', 'm-new.jsonl'])
  })
})

describe('the docker hook info and its scripts', () => {
  let data: string
  let repo: string
  let hooks: HookEvent[]
  let mcp: McpEvent[]
  const mission = { id: 'm-box', root: '', cwd: '', title: 'In a box', options: { agent: 'claude' }, status: 'working' } as unknown as Mission

  beforeEach(async () => {
    data = mkdtempSync(join(tmpdir(), 'sldev-data-'))
    repo = mkdtempSync(join(tmpdir(), 'sldev-repo-'))
    mission.root = mission.cwd = repo
    hooks = []
    mcp = []
    await startHookServer({ dir: data, node: process.execPath, onHook: (e) => hooks.push(e), mcp: { missions: () => [mission], send: (e) => mcp.push(e) } })
  })
  afterEach(() => {
    stopHookServer()
    rmSync(data, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  })

  const container = { kind: 'docker' as const, container: 'shop-web-1', mounts: [{ host: '/h', inside: '/workspace' }] }

  it('names the mailbox files by their container paths and writes them into the project', () => {
    const mailbox = join(repo, ...MAILBOX_DIR)
    const info = hookInfoFor(container, { toTarget: (p) => p.replace(repo, '/workspace'), mailbox })!
    expect(info.settingsPath).toBe('/workspace/.sldev/runs/hooks/claude-hooks.json')
    expect(info.mcp).toEqual({ command: 'node', script: '/workspace/.sldev/runs/hooks/sldev-mcp.cjs', env: {} })
    expect(info.noHooks).toBeUndefined()
    const settings = JSON.parse(readFileSync(join(mailbox, 'claude-hooks.json'), 'utf8'))
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("node '/workspace/.sldev/runs/hooks/hook-relay.cjs' Stop")
    expect(settings.hooks.PreToolUse[0].matcher).toBe('*')
    expect(readFileSync(join(repo, '.sldev', 'runs', '.gitignore'), 'utf8')).toBe('*\n')
    expect(existsSync(join(mailbox, 'hook-relay.cjs')) && existsSync(join(mailbox, 'sldev-mcp.cjs'))).toBe(true)
  })

  it("says why there are no hooks when the mailbox isn't in the container", () => {
    expect(hookInfoFor(container, { toTarget: (p) => p })!.noHooks).toMatch(/mounts/)
    const off = hookInfoFor(container, { toTarget: () => { throw new Error('outside') }, mailbox: join(repo, 'x') })!
    expect(off.noHooks).toMatch(/isn't inside a folder the container shop-web-1 mounts/)
    expect(off.settingsPath).toBeUndefined()
  })

  it('a hook fired through the settings reaches the app with the report the relay read', async () => {
    const mailbox = join(repo, ...MAILBOX_DIR)
    // identity paths: the "container" is this machine, so the commands run as they are
    const info = hookInfoFor(container, { toTarget: (p) => p, mailbox })!
    const settings = JSON.parse(readFileSync(info.settingsPath!, 'utf8'))
    const transcript = join(repo, 'transcript.jsonl')
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'All done in the box.' }] } }) + '\n')
    const fire = (ev: string, payload: object): void => {
      const r = spawnSync(settings.hooks[ev][0].hooks[0].command.replace(/^node /, `"${process.execPath}" `), { shell: true, input: JSON.stringify({ session_id: 's-9', ...payload }), env: { PATH: process.env.PATH, SLDEV_MISSION_ID: 'm-box' } })
      expect(r.status).toBe(0)
    }
    fire('SessionStart', { source: 'startup' })
    fire('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '/workspace/src/a.ts', content: 'x'.repeat(100_000) } })
    // the transcript is gone from the host's view: the relay's report is what counts
    fire('Stop', { transcript_path: transcript })
    rmSync(transcript)
    await until(() => hooks.length === 3)
    expect(hooks.map((h) => h.type)).toEqual(['session-start', 'tool', 'stop'])
    expect(hooks[1].text).toBe('Write: src/a.ts')
    expect(hooks[2]).toMatchObject({ mission: 'm-box', sessionId: 's-9', text: 'All done in the box.' })
    // the big Write was cut by the relay
    expect(readFileSync(join(mailbox, 'm-box.jsonl'), 'utf8').length).toBeLessThan(20_000)
  })

  it('the mailbox MCP server gets its answers from the app', async () => {
    const mailbox = join(repo, ...MAILBOX_DIR)
    const info = hookInfoFor(container, { toTarget: (p) => p, mailbox })!
    const rpc = (id: number, method: string, params: object): string => JSON.stringify({ jsonrpc: '2.0', id, method, params })
    const input = [rpc(1, 'initialize', { protocolVersion: '2025-06-18' }), rpc(2, 'tools/list', {}), rpc(3, 'tools/call', { name: 'sldev_status', arguments: { state: 'needs_input', message: 'Which database?' } }), rpc(4, 'tools/call', { name: 'sldev_rules', arguments: {} })].join('\n') + '\n'
    const out = await run(process.execPath, [info.mcp!.script, '--mission', 'm-box'], input, 4)
    const replies = out.map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id)
    expect(replies[1].result.tools.some((t: { name: string }) => t.name === 'sldev_remember')).toBe(true)
    expect(replies[2].result.content[0].text).toBe('Status updated.')
    expect(replies[3].result.content[0].text).toBe('This project has no agent rules yet.')
    expect(mcp).toEqual([{ mission: 'm-box', type: 'status', state: 'needs_input', text: 'Which database?' }])
    // every request and answer was cleaned up
    await until(() => readdirSync(mailbox).every((f) => !/\.(req|res)\.json$/.test(f)))
  })

  it('a session the app did not start is told so', async () => {
    const info = hookInfoFor(container, { toTarget: (p) => p, mailbox: join(repo, ...MAILBOX_DIR) })!
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sldev_status', arguments: { state: 'working' } } }) + '\n'
    const [reply] = await run(process.execPath, [info.mcp!.script, '--mission', 'm-unknown'], input, 1)
    expect(JSON.parse(reply).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/not started by sldev-io/) }] })
  })
})

async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Run a stdio server, feed it `input`, and collect `n` reply lines (the server stays up, like an agent's). */
function run(cmd: string, args: string[], input: string, n: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] })
    let out = ''
    const timer = setTimeout(() => (p.kill(), reject(new Error(`timed out: ${out}`))), 10_000)
    p.stdout.on('data', (d) => {
      out += d
      const lines = out.split('\n').filter(Boolean)
      if (lines.length >= n) {
        clearTimeout(timer)
        p.kill()
        resolve(lines)
      }
    })
    p.stdin.write(input)
  })
}

