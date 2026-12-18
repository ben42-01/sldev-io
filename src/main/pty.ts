import type { PtyCreateOptions, PtyInfo } from '@shared/types'
import { patchFork, ptyLaunch, ptySpawn, targetFor, type ChildProcess, type ForkFn, type IPty } from './exec'

export { defaultShell, setShellOverride } from './exec'

/**
 * On Windows, a node-pty kill() forks a helper (conpty_console_list_agent) to list the console's
 * processes, without windowsHide: from the CLI daemon or the app, which have no console, each kill
 * flashed a console window. Forks then default to hidden. Patched on the module object, which node-pty
 * reads at call time; an explicit windowsHide still wins.
 */
export function hideForkedWindows(cp: { fork: ForkFn }): void {
  const fork = cp.fork as (...a: unknown[]) => ChildProcess
  if ((fork as { hidden?: boolean }).hidden) return
  const hidden = ((modulePath: unknown, args?: unknown, options?: unknown) => {
    if (Array.isArray(args) || args === undefined) return fork(modulePath, args ?? [], { windowsHide: true, ...(options as object) })
    return fork(modulePath, { windowsHide: true, ...(args as object) })
  }) as ForkFn
  ;(hidden as { hidden?: boolean }).hidden = true
  cp.fork = hidden
}

if (process.platform === 'win32')
  patchFork((fork) => {
    const cp = { fork }
    hideForkedWindows(cp)
    return cp.fork
  })

// Output is coalesced and sent to the sink (a window, or the CLI's screen buffers) in frames instead of per chunk.
const FLUSH_MS = 8
const MAX_FRAME = 256 * 1024
// Flow control: pause the pty when the sink falls this far behind (unacked bytes), resume when it catches up.
const HIGH_WATER = 1024 * 1024
const LOW_WATER = 256 * 1024

/** Where a pty's output goes. The sink acks each chunk (PtyManager.ack) once it has consumed it, or the pty stays paused. */
export interface PtySink {
  data: (id: string, data: string) => void
  exit: (id: string, exitCode: number) => void
  /** the receiver went away (a closed window); nothing more is sent */
  closed: () => boolean
}

interface Session {
  proc: IPty
  owner: PtySink
  buffer: string
  timer: NodeJS.Timeout | null
  unacked: number
  paused: boolean
}

export class PtyManager {
  private sessions = new Map<string, Session>()

  has(id: string): boolean {
    return this.sessions.has(id)
  }

  create(owner: PtySink, id: string, opts: PtyCreateOptions): PtyInfo {
    this.kill(id)
    const env = { ...(process.env as Record<string, string>), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'sldev-io', ...opts.env }
    const launch = ptyLaunch(targetFor(opts.cwd, 'run'), opts, env)
    const proc = ptySpawn(launch.file, launch.args, {
      name: 'xterm-256color',
      cols: clampInt(opts.cols, 80),
      rows: clampInt(opts.rows, 24),
      cwd: launch.cwd,
      env: launch.env ?? env
    })
    const s: Session = { proc, owner, buffer: '', timer: null, unacked: 0, paused: false }
    this.sessions.set(id, s)

    proc.onData((chunk) => {
      if (this.sessions.get(id) !== s) return
      s.buffer += chunk
      s.unacked += chunk.length
      if (!s.paused && s.unacked > HIGH_WATER) {
        s.paused = true
        proc.pause()
      }
      if (s.buffer.length >= MAX_FRAME) this.flush(id, s)
      else if (!s.timer) s.timer = setTimeout(() => this.flush(id, s), FLUSH_MS)
    })
    proc.onExit(({ exitCode }) => {
      // A pty replaced via create()/kill() under the same id must not report into the new session.
      if (this.sessions.get(id) !== s) return
      this.flush(id, s)
      this.sessions.delete(id)
      if (!owner.closed()) owner.exit(id, exitCode)
    })
    return { pid: proc.pid, shell: launch.file, cwd: launch.cwd }
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.proc.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id)
    if (!s) return
    try {
      s.proc.resize(clampInt(cols, s.proc.cols), clampInt(rows, s.proc.rows))
    } catch {
      // resizing a pty that is exiting throws; safe to ignore
    }
  }

  ack(id: string, bytes: number): void {
    const s = this.sessions.get(id)
    if (!s) return
    s.unacked = Math.max(0, s.unacked - bytes)
    if (s.paused && s.unacked < LOW_WATER) {
      s.paused = false
      s.proc.resume()
    }
  }

  kill(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    if (s.timer) clearTimeout(s.timer)
    try {
      // a paused ConPTY can't drain its output, and closing it then blocks the main thread on Windows
      if (s.paused) s.proc.resume()
      s.proc.kill()
    } catch {
      // already gone
    }
  }

  killOwnedBy(owner: PtySink): void {
    for (const [id, s] of this.sessions) if (s.owner === owner) this.kill(id)
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }

  private flush(id: string, s: Session): void {
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
    if (!s.buffer) return
    const data = s.buffer
    s.buffer = ''
    if (!s.owner.closed()) s.owner.data(id, data)
  }
}

function clampInt(n: number, fallback: number): number {
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 2000) : fallback
}
