import { spawn } from 'child_process'
import { mkdirSync, openSync } from 'fs'
import { createConnection, type Socket } from 'net'
import { join } from 'path'
import { lineReader, paneOrigin, type Command, type DaemonEvent, type NewPaneArgs, type PaneInfo, type Requests, type Response } from './protocol'
import { readySocketPath } from './paths'
import { VERSION } from './version'

/** A connection to the daemon: requests get their reply by id; events (attach) go to onEvent. */
export class Client {
  private seq = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners: Array<(e: DaemonEvent) => void> = []
  /** run inside a pane, every request says so: the daemon then only allows what that pane's agent may do */
  from = paneOrigin(process.env)

  constructor(private sock: Socket) {
    sock.on(
      'data',
      lineReader((m) => {
        if (m && typeof m === 'object' && 'event' in m) return this.listeners.forEach((l) => l(m as DaemonEvent))
        const msg = m as Response
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        if (msg.ok) p.resolve(msg.result)
        else p.reject(new Error(msg.error))
      })
    )
    const fail = (): void => {
      for (const p of this.pending.values()) p.reject(new Error('The sldev daemon closed the connection'))
      this.pending.clear()
    }
    sock.on('close', fail)
    sock.on('error', fail)
  }

  /**
   * A request and its reply. With `timeoutMs` a daemon that never answers is an error instead of a wait
   * forever: a daemon left running from an older sldev ignored commands it didn't know, and the TUI hung.
   */
  request<C extends Command>(cmd: C, args: Requests[C][0], timeoutMs?: number): Promise<Requests[C][1]> {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(new Error(`The sldev daemon didn't answer "${cmd}"; sldev stop, then try again`))
      }, timeoutMs) : undefined
      const done = <T>(fn: (v: T) => void) => (v: T): void => (clearTimeout(timer), fn(v))
      this.pending.set(id, { resolve: done(resolve as (v: unknown) => void), reject: done(reject) })
      // a new pane from a person's sldev carries its PATH: an agent installed since the daemon started is found
      const sent = cmd === 'new' && !this.from && !(args as NewPaneArgs).path ? { ...(args as NewPaneArgs), path: process.env.PATH } : args
      this.sock.write(JSON.stringify(this.from ? { id, cmd, args: sent, from: this.from } : { id, cmd, args: sent }) + '\n')
    })
  }

  onEvent(fn: (e: DaemonEvent) => void): void {
    this.listeners.push(fn)
  }

  onClose(fn: () => void): void {
    this.sock.on('close', fn)
  }

  close(): void {
    this.sock.end()
  }
}

export function tryConnect(socket: string): Promise<Client | null> {
  return new Promise((resolve) => {
    const s = createConnection(socket)
    s.once('connect', () => resolve(new Client(s)))
    s.once('error', () => resolve(null))
  })
}

/** how long a quick request (the version check, ls, stop) may take before the daemon counts as stuck */
const QUICK_MS = 3000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Polls until nothing answers on the socket any more; false if something still does after `ms`. */
async function gone(socket: string, ms: number): Promise<boolean> {
  for (let t = 0; t < ms; t += 100) {
    const c = await tryConnect(socket)
    if (!c) return true
    c.close()
    await sleep(100)
  }
  return false
}

/**
 * The daemon on the socket must be this sldev's version. One left running by an older install answers what
 * it knew (ls, attach) and stays silent on anything newer, so after an upgrade `sldev` hung on a blank
 * screen. A stale daemon with nothing running in it is stopped and replaced; one with live panes is left
 * alone (stopping it would kill agents mid-work), and the error says how to restart it.
 *
 * `legacy`: the daemon answers on the old socket in the app's folder (sldev 0.4 and older). One that speaks
 * this protocol (0.4.x) and still runs panes is kept and used until they end, so nothing is orphaned.
 */
async function checkVersion(c: Client, socket: string, legacy = false): Promise<{ ok: true } | { ok: false; was: string } | { keep: string; pid?: number }> {
  const info = await c.request('ping', {}, QUICK_MS).catch(() => null)
  if (!legacy && info?.version === VERSION) return { ok: true }
  const was = info?.version ? `sldev ${info.version}` : 'an older sldev'
  const panes: PaneInfo[] = await c.request('ls', {}, QUICK_MS).catch(() => [])
  const live = panes.filter((p) => p.pid !== undefined)
  const count = `${live.length} pane${live.length === 1 ? '' : 's'}`
  if (live.length && legacy && info?.version && LEGACY_COMPATIBLE.test(info.version)) {
    return { keep: `sldev: using the background daemon from ${was} in its old folder while it runs ${count}; sldev ${VERSION} moves to its own folder once they're done`, pid: info.pid }
  }
  if (live.length) {
    c.close()
    throw new Error(
      `the background daemon is from ${was} and still runs ${count} (${live.map((p) => `${p.id} ${p.title}`).join(', ')}). ` +
        `This is sldev ${VERSION}. Let them finish, then run "sldev stop" (it ends them) and "sldev" again.`
    )
  }
  await c.request('stop', {}, QUICK_MS).catch(() => undefined)
  c.close()
  if (!(await gone(socket, 3000)) && info?.pid) {
    try {
      process.kill(info.pid, 'SIGTERM')
    } catch {
      // already gone
    }
    await gone(socket, 2000)
  }
  return { ok: false, was }
}

/** Old-folder daemons this client can keep talking to: the protocol hasn't changed since 0.4 (ping came then). */
const LEGACY_COMPATIBLE = /^0\.4\./

export interface ConnectOptions {
  /** the CLI's data folder; the socket and daemon.log are in it */
  dataDir: string
  /** where an older sldev ran its daemon (legacyRuntimeDir); looked at only when nothing answers in dataDir */
  legacyDir?: string
  script: string
  start?: boolean
  check?: boolean
  onRestart?: (was: string) => void
  /** a daemon in the old folder is kept because it still runs panes: what to tell the user, and its pid */
  onLegacy?: (note: string, pid?: number) => void
}

/**
 * Connects to the daemon, starting it in the background first when it isn't running (`sldev serve`,
 * detached, logging to <data>/daemon.log). `script` is this CLI's entry file. A daemon of another
 * version is replaced first (see checkVersion); `check: false` skips that, for `sldev stop`.
 */
export async function connect(o: ConnectOptions): Promise<Client> {
  const dir = o.dataDir
  const socket = readySocketPath(dir)
  const c = await tryConnect(socket)
  if (c) {
    // sldev stop must reach a daemon of any version
    if (o.check === false) return c
    const v = await checkVersion(c, socket)
    if ('ok' in v && v.ok) return c
    if ('was' in v) o.onRestart?.(v.was)
  } else if (o.legacyDir) {
    const old = readySocketPath(o.legacyDir)
    const lc = await tryConnect(old)
    if (lc) {
      if (o.check === false) return lc
      const v = await checkVersion(lc, old, true)
      if ('keep' in v) {
        o.onLegacy?.(v.keep, v.pid)
        return lc
      }
      if ('was' in v) o.onRestart?.(v.was)
    }
  }
  if (o.start === false) throw new Error('sldev is not running')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const log = openSync(join(dir, 'daemon.log'), 'a')
  // windowsHide: a detached process on Windows otherwise gets a console window of its own
  spawn(process.execPath, [o.script, 'serve'], { detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...daemonEnv(process.env), SLDEV_DATA_DIR: o.dataDir } }).unref()
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100))
    const c2 = await tryConnect(socket)
    if (c2) return c2
  }
  throw new Error(`The sldev daemon didn't start; see ${join(dir, 'daemon.log')}`)
}

/**
 * The env a daemon starts with: without the variables of the pane or app mission it was started from, or its
 * shell tabs would pass for that pane (and report to that mission's hooks).
 */
export function daemonEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  for (const k of ['SLDEV_MISSION_ID', 'SLDEV_CLI_DAEMON', 'SLDEV_HOOK_PORT', 'SLDEV_HOOK_TOKEN']) delete out[k]
  return out
}
