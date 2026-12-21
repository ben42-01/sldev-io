import { createServer, type Server } from 'http'
import { randomBytes } from 'crypto'
import { openSync, readSync, closeSync, fstatSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { MCP_MAILBOX_SERVER, MCP_SERVER } from './mcpServer'
import { handleMcp, type McpDeps } from './mcp'
import { Mailbox } from './mailbox'
import { join } from 'path'
import type { HookEvent, HookInfo as TargetHookInfo } from '@shared/types'
import { clipReport } from '@shared/missionPrompt'
import { interopHookCommand, shQuote, type WorkspaceTarget } from '@shared/workspaceTarget'

/**
 * Claude Code hooks → sldev. Missions launch `claude --settings <file>` where the settings register
 * hooks that run a tiny relay script (with Electron as node). The relay POSTs the hook payload to
 * this loopback server, so the app knows when an agent is working, waiting, or needs permission,
 * without touching the user's own Claude settings. The sldev CLI daemon runs the same server with
 * plain node and its own folder, so the app and the CLI never answer each other's agents.
 */

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'Stop', 'SessionEnd'] as const

const RELAY = `const http = require('http')
const event = process.argv[2]
let input = ''
const done = () => process.exit(0)
setTimeout(done, 4000)
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  const { SLDEV_HOOK_PORT: port, SLDEV_HOOK_TOKEN: token, SLDEV_MISSION_ID: mission } = process.env
  if (!port || !mission) return done()
  const body = JSON.stringify({ mission, event, input })
  const req = http.request({ host: '127.0.0.1', port, path: '/hook', method: 'POST', timeout: 2000,
    headers: { 'content-type': 'application/json', 'x-sldev-token': token, 'content-length': Buffer.byteLength(body) } },
    (res) => { res.resume(); res.on('end', done) })
  req.on('error', done)
  req.on('timeout', () => { req.destroy(); done() })
  req.end(body)
})
`

/**
 * The relay for an agent in a container (src/main/mailbox.ts reads what it writes): one JSON line per event appended
 * to `<mission>.jsonl` next to it, in the project's mailbox folder. Long strings in the payload are cut (the app only
 * shows a line of each), so a Write of a big file doesn't make a big line. On Stop it also sends the agent's last
 * text, read from the transcript here: the transcript is in the container's home, which the app usually can't see.
 */
export const MAILBOX_RELAY = `const fs = require('fs')
const path = require('path')
const event = process.argv[2]
let input = ''
const done = () => process.exit(0)
setTimeout(done, 4000)
const cut = (v, depth) => {
  if (typeof v === 'string') return v.length > 4000 ? v.slice(0, 4000) : v
  if (!v || typeof v !== 'object' || depth > 3) return v
  for (const k of Object.keys(v)) v[k] = cut(v[k], depth + 1)
  return v
}
function lastText(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, 256 * 1024)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, size - len)
    for (const line of buf.toString('utf8').split('\\n').reverse()) {
      if (!line.includes('"assistant"')) continue
      try {
        const msg = JSON.parse(line)
        const content = msg && msg.message && msg.message.content
        if (msg.type !== 'assistant' || !Array.isArray(content)) continue
        const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\\n').trim()
        if (text) return text.slice(0, 20000)
      } catch {}
    }
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd) }
  return undefined
}
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  const mission = process.env.SLDEV_MISSION_ID
  if (!mission || !/^[\\w-]+$/.test(mission)) return done()
  const line = { mission, event, input }
  try {
    const payload = cut(JSON.parse(input), 0)
    line.input = JSON.stringify(payload)
    if (event === 'Stop' && typeof payload.transcript_path === 'string') line.report = lastText(payload.transcript_path)
  } catch {}
  try { fs.appendFileSync(path.join(__dirname, mission + '.jsonl'), JSON.stringify(line) + '\\n') } catch {}
  done()
})
`

/** Where a docker project's mailbox is: one per project, in its main checkout's `.sldev/runs` (Decision 8). */
export const MAILBOX_DIR = ['.sldev', 'runs', 'hooks'] as const

export interface HookInfo {
  port: number
  token: string
  settingsPath: string
  /** how agents start the sldev MCP server: `<command> <script> --mission <id>` with ELECTRON_RUN_AS_NODE=1 */
  mcp: { command: string; script: string }
}

export interface HookServerOptions {
  /** where the relay, the Claude settings file, the MCP script and its endpoint are written (the app's userData) */
  dir: string
  /** the program agents run the relay and the MCP script with: Electron (as node) in the app, node in the CLI */
  node: string
  onHook: (e: HookEvent) => void
  mcp: McpDeps
  /**
   * A path in a hook payload (transcript_path) → where this machine reads it, for the mission that sent it: an agent
   * in a WSL distro sends the distro's paths. The CLI passes none: its agents run here.
   */
  mapPath?: (mission: string, path: string) => string
}

let info: HookInfo | null = null
let server: Server | null = null
/** where the files were written and what runs them, for the per-target hook info */
let written: { dir: string; node: string; relay: string; script: string; wslSettings: Map<string, string> } | null = null
let mailbox: Mailbox | null = null
let mailboxTimer: NodeJS.Timeout | null = null
/** files written into mailbox folders, so they're written again only when they change (or went away) */
const mailboxFiles = new Map<string, string>()

/** Claude's settings for a WSL distro's missions: one file per distro, since each names the app's executable as that distro mounts it. */
export const wslHooksFile = (distro: string): string => `claude-hooks-wsl-${distro.toLowerCase()}.json`

export async function startHookServer(o: HookServerOptions): Promise<HookInfo> {
  const token = randomBytes(16).toString('hex')
  const srv = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/mcp' && req.headers['x-sldev-token'] === token) return void serveMcp(req, res)
    if (req.method !== 'POST' || req.url !== '/hook' || req.headers['x-sldev-token'] !== token) {
      res.writeHead(403).end()
      return
    }
    let body = ''
    req.on('data', (d) => {
      body += d
      if (body.length > 2_000_000) req.destroy()
    })
    req.on('end', () => {
      res.writeHead(204).end()
      try {
        const { mission, event, input } = JSON.parse(body)
        deliver(String(mission), String(event), input)
      } catch {
        // malformed relay payload
      }
    })
  })
  const deliver = (mission: string, event: string, input: unknown, report?: string): void => {
    const payload = safeJson(input)
    if (o.mapPath && typeof payload.transcript_path === 'string' && payload.transcript_path) {
      try {
        payload.transcript_path = o.mapPath(mission, payload.transcript_path)
      } catch {
        // a path the mission's target can't name stays as it came
      }
    }
    const evt = summarize(mission, event, payload, report)
    if (evt) o.onHook(evt)
  }
  mailbox = new Mailbox({
    onHook: deliver,
    onMcp: (r) => handleMcp(r, o.mcp),
    known: (id) => o.mcp.missions().some((m) => m.id === id)
  })
  const serveMcp = (req: import('http').IncomingMessage, res: import('http').ServerResponse): void => {
    let body = ''
    req.on('data', (d) => {
      body += d
      if (body.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      Promise.resolve()
        .then(() => handleMcp(JSON.parse(body), o.mcp))
        .catch(() => ({ error: 'Bad request' }))
        .then((r) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r)))
    })
  }

  const port = await new Promise<number>((resolve) => srv.listen(0, '127.0.0.1', () => resolve((srv.address() as { port: number }).port)))
  srv.unref()
  server = srv

  const dir = o.dir
  const relay = join(dir, 'hook-relay.cjs').replace(/\\/g, '/')
  writeFileSync(relay, RELAY)
  const exec = o.node.replace(/\\/g, '/')
  // `VAR=1 program` is POSIX shell syntax; on Windows Claude Code may run hooks through cmd.exe or
  // PowerShell, so a wrapper script sets the variable and the hook command is just a quoted path.
  let relayCommand = `ELECTRON_RUN_AS_NODE=1 "${exec}" "${relay}"`
  if (process.platform === 'win32') {
    const wrapper = join(dir, 'hook-relay.cmd')
    writeFileSync(wrapper, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${o.node}" "${relay.replace(/\//g, '\\')}" %1\r\n`)
    relayCommand = `"${wrapper.replace(/\\/g, '/')}"`
  }
  const hooks: Record<string, unknown> = {}
  for (const e of EVENTS) {
    const command = `${relayCommand} ${e}`
    hooks[e] = [{ ...(e === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command, timeout: 10 }] }]
  }
  const settingsPath = join(dir, 'claude-hooks.json')
  writeFileSync(settingsPath, JSON.stringify({ hooks }, null, 2))
  // before W3 every distro shared one file, which assumed drives under /mnt/
  rmSync(join(dir, 'claude-hooks-wsl.json'), { force: true })
  const script = join(dir, 'sldev-mcp.cjs').replace(/\\/g, '/')
  writeFileSync(script, MCP_SERVER)
  // the server reads where to call from here, so the token never appears in a command line
  writeFileSync(join(dir, 'mcp-endpoint.json'), JSON.stringify({ port, token }), { mode: 0o600 })
  info = { port, token, settingsPath, mcp: { command: exec, script } }
  written = { dir, node: o.node, relay, script, wslSettings: new Map() }
  return info
}

export function hookInfo(): HookInfo | null {
  return info
}

/** How a target sees the app's files and whether it can run the app's executable. */
export interface TargetAccess {
  /** a host path as the target sees it (`C:\…` → `/mnt/c/…` in WSL) */
  toTarget: (hostPath: string) => string
  /** the target can start Windows programs (WSL interop); undefined counts as yes */
  interop?: boolean
  /** said when it can't: why, and how to fix it */
  interopOff?: string
  /** docker: the project's mailbox folder on this computer (`<main checkout>/.sldev/runs/hooks`), inside a folder the container mounts */
  mailbox?: string
}

/**
 * The hook info for a mission whose folder is in `target`. Local: exactly hookInfo(). WSL: Claude's settings file for
 * the distro (written once, next to claude-hooks.json) whose hook command runs the app's executable on Windows
 * through interop, and the MCP server started the same way; without interop, neither (`noHooks` says why). Docker:
 * the mailbox relay, the mailbox MCP script and Claude's settings in the project's mailbox folder, named by their
 * container paths. This is the one place that knows how a non-local agent reaches the app.
 */
export function hookInfoFor(target: WorkspaceTarget, access: TargetAccess): TargetHookInfo | null {
  if (!info || !written) return null
  switch (target.kind) {
    case 'local':
      return info
    case 'docker': {
      const noHooks = (why: string): TargetHookInfo => ({ port: info!.port, token: info!.token, noHooks: why })
      if (!access.mailbox) return noHooks(`The project's folder isn't one the container ${target.container} mounts, so agents there can't report back.`)
      let inside: string
      try {
        inside = access.toTarget(access.mailbox)
      } catch {
        return noHooks(`${access.mailbox} isn't inside a folder the container ${target.container} mounts, so agents there can't report back.`)
      }
      try {
        writeMailbox(access.mailbox, inside)
      } catch (e) {
        return noHooks(`Could not write the hook files into ${access.mailbox}: ${(e as Error).message}`)
      }
      watchMailbox(access.mailbox)
      // plain node in the container (Claude Code needs it anyway); no ELECTRON_RUN_AS_NODE, there's no Electron there
      return { port: info.port, token: info.token, settingsPath: `${inside}/claude-hooks.json`, mcp: { command: 'node', script: `${inside}/sldev-mcp.cjs`, env: {} } }
    }
    case 'wsl': {
      if (access.interop === false) return { port: info.port, token: info.token, noHooks: access.interopOff ?? 'WSL interop is off in this distro.' }
      const file = join(written.dir, wslHooksFile(target.distro))
      let exe: string, settingsPath: string
      try {
        exe = access.toTarget(written.node)
        settingsPath = access.toTarget(file)
      } catch {
        // the executable or the app's data on a drive the distro can't name (a portable copy on a network share):
        // the mission is followed from its terminal instead of failing to start
        return { port: info.port, token: info.token, noHooks: `The app's files (${written.node}, ${written.dir}) have no path inside this WSL distro, so agents there can't run them to report back. Install sldev-io on a local drive (C:, D:…) to get hooks and the sldev tools.` }
      }
      const hooks: Record<string, unknown> = {}
      for (const e of EVENTS) {
        const command = interopHookCommand(exe, written.relay, e)
        hooks[e] = [{ ...(e === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command, timeout: 10 }] }]
      }
      // written again only when it changes: the distro's drive root can arrive after a first read failed
      const text = JSON.stringify({ hooks }, null, 2)
      if (written.wslSettings.get(file) !== text) {
        writeFileSync(file, text)
        written.wslSettings.set(file, text)
      }
      return {
        port: info.port,
        token: info.token,
        settingsPath,
        // the script is read by the Windows executable, so it keeps its Windows path; WSLENV carries the variable back
        mcp: { command: exe, script: written.script, env: { ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' } }
      }
    }
  }
}

/**
 * Write a docker project's mailbox files: the relay, the MCP script and Claude's settings naming them by their paths
 * in the container (`inside`). The folder is git-ignored the way factory run folders are.
 */
function writeMailbox(dir: string, inside: string): void {
  mkdirSync(dir, { recursive: true })
  const runs = join(dir, '..')
  const hooks: Record<string, unknown> = {}
  for (const e of EVENTS) {
    const command = `node ${shQuote(`${inside}/hook-relay.cjs`)} ${e}`
    hooks[e] = [{ ...(e === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command, timeout: 10 }] }]
  }
  const files: [string, string][] = [
    [join(runs, '.gitignore'), '*\n'],
    [join(dir, 'hook-relay.cjs'), MAILBOX_RELAY],
    [join(dir, 'sldev-mcp.cjs'), MCP_MAILBOX_SERVER],
    [join(dir, 'claude-hooks.json'), JSON.stringify({ hooks }, null, 2)]
  ]
  for (const [file, text] of files) {
    if (mailboxFiles.get(file) === text && existsSync(file)) continue
    // a .gitignore someone wrote stays theirs
    if (file.endsWith('.gitignore') && existsSync(file)) continue
    writeFileSync(file, text)
    mailboxFiles.set(file, text)
  }
}

/** Follow a mailbox folder (polled every 250 ms once there is one); the CLI never has one, so it never polls. */
export function watchMailbox(dir: string): void {
  if (!mailbox) return
  mailbox.watch(dir)
  if (mailboxTimer) return
  mailboxTimer = setInterval(() => void mailbox?.poll(), 250)
  mailboxTimer.unref()
}

export function stopHookServer(): void {
  server?.close()
  server = null
  info = null
  written = null
  if (mailboxTimer) clearInterval(mailboxTimer)
  mailboxTimer = null
  mailbox = null
}

function safeJson(s: unknown): Record<string, unknown> {
  try {
    return typeof s === 'string' ? JSON.parse(s) : {}
  } catch {
    return {}
  }
}

const clip = (s: unknown, n = 240): string | undefined => (typeof s === 'string' && s ? (s.length > n ? s.slice(0, n - 1) + '…' : s) : undefined)

/** Transcripts Claude's hooks named this session: the only ones the renderer may ask to read (with those saved on missions). */
export const knownTranscripts = new Set<string>()

function summarize(mission: string, event: string, p: Record<string, unknown>, report?: string): HookEvent | null {
  if (typeof p.transcript_path === 'string' && p.transcript_path.endsWith('.jsonl')) knownTranscripts.add(p.transcript_path)
  const base = { mission, sessionId: typeof p.session_id === 'string' ? p.session_id : undefined, transcriptPath: typeof p.transcript_path === 'string' ? p.transcript_path : undefined }
  switch (event) {
    case 'SessionStart':
      return { ...base, type: 'session-start' }
    case 'UserPromptSubmit':
      return { ...base, type: 'prompt', text: clip(p.prompt) }
    case 'PreToolUse':
      return { ...base, type: 'tool', text: toolSummary(String(p.tool_name ?? 'tool'), (p.tool_input ?? {}) as Record<string, unknown>) }
    case 'Notification':
      return { ...base, type: 'notification', text: clip(p.message) ?? 'Claude needs your attention' }
    case 'Stop':
      // a mailbox relay read the transcript where it is; this machine reads it only when it can (a local or WSL agent)
      return { ...base, type: 'stop', text: (report ? clipReport(report) : undefined) ?? lastAssistantText(p.transcript_path) }
    case 'SessionEnd':
      return { ...base, type: 'session-end', text: clip(p.reason) }
  }
  return null
}

function toolSummary(tool: string, input: Record<string, unknown>): string {
  const pick = (k: string): string | undefined => (typeof input[k] === 'string' ? (input[k] as string) : undefined)
  const file = pick('file_path') ?? pick('notebook_path') ?? pick('path')
  // Claude's Bash and Task calls carry a one-line description, which reads better than the raw command
  const detail = file ? file.split(/[\\/]/).slice(-2).join('/') : pick('description') ?? pick('command') ?? pick('pattern') ?? pick('url') ?? pick('query')
  return clip(detail ? `${tool}: ${detail}` : tool, 160)!
}

/** Bytes read from a transcript's end for its last reply. */
export const REPLY_TAIL = 256 * 1024

/** Read the tail of the session transcript (JSONL) and return the last assistant text block. */
export function lastAssistantText(path: unknown): string | undefined {
  if (typeof path !== 'string' || !path) return undefined
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const size = fstatSync(fd).size
    const len = Math.min(size, REPLY_TAIL)
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    return lastAssistantIn(buf.toString('utf8'))
  } catch {
    // transcript unreadable
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  return undefined
}

/** The last assistant text block in the tail of a transcript (its first line may be cut). */
export function lastAssistantIn(tail: string): string | undefined {
  for (const line of tail.split('\n').reverse()) {
    if (!line.includes('"assistant"')) continue
    try {
      const msg = JSON.parse(line)
      const content = msg?.message?.content
      if (msg.type !== 'assistant' || !Array.isArray(content)) continue
      const text = content.filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n').trim()
      if (text) return clipReport(text)
    } catch {
      // partial first line of the tail
    }
  }
  return undefined
}
