import { maskSecrets } from './phone'

/**
 * Errors worth a note for a bug report: failed IPC calls, uncaught errors in main and the window, a crashed
 * renderer. Kept local (<userData>/errors.log) and in About → Copy diagnostics, so each line is cleaned for
 * pasting into a public issue: the home folder becomes ~, secret-looking values are masked, and it is cut short.
 */

export type ErrorSource = 'ipc' | 'main' | 'window' | 'renderer'

export interface ErrorEntry {
  at: number
  source: ErrorSource
  /** the IPC channel, or what kind of error (`unhandledRejection`) */
  where: string
  message: string
  /** the same error again right after: counted, not repeated */
  count: number
}

const MAX_MESSAGE = 400

/** One error as text fit for a bug report: no home path, no secrets, no Electron wrapping, at most a few lines. */
export function cleanError(err: unknown, home = ''): string {
  let text = err instanceof Error ? err.message || err.name : typeof err === 'string' ? err : safeString(err)
  text = text.replace(/^(Error: )?Error invoking remote method '[^']+': (Error: )?/, '')
  if (home && home.length > 1) text = text.split(home).join('~')
  const lines = text.split('\n').map((l) => maskSecrets(l.trimEnd())).filter(Boolean).slice(0, 6)
  const out = lines.join('\n')
  return out.length > MAX_MESSAGE ? `${out.slice(0, MAX_MESSAGE)}…` : out || 'unknown error'
}

function safeString(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

export class ErrorLog {
  private entries: ErrorEntry[] = []

  constructor(private readonly max = 30) {}

  /** Adds an error; returns the entry when it is new (to be written to the file), null when it only counted a repeat. */
  add(e: Omit<ErrorEntry, 'count'>): ErrorEntry | null {
    const last = this.entries[this.entries.length - 1]
    if (last && last.source === e.source && last.where === e.where && last.message === e.message) {
      last.count++
      return null
    }
    const entry = { ...e, count: 1 }
    this.entries.push(entry)
    if (this.entries.length > this.max) this.entries.shift()
    return entry
  }

  list(): ErrorEntry[] {
    return this.entries.map((e) => ({ ...e }))
  }
}

/** `2026-12-02T10:00:01.234Z ipc git:prWorktree: Couldn't …` (×3), later lines indented. */
export function errorLine(e: ErrorEntry): string {
  const [first, ...rest] = e.message.split('\n')
  return [`${new Date(e.at).toISOString()} ${e.source} ${e.where}: ${first}${e.count > 1 ? ` (×${e.count})` : ''}`, ...rest.map((l) => `    ${l}`)].join('\n')
}

export type LogName = 'errors' | 'stalls'

export type LogFiles = Record<LogName, { text: string; bytes: number; path: string }>

/** a log file nothing was written to for this long is deleted at startup */
export const LOG_KEEP_DAYS = 30

/** The last `max` characters of a log, starting at a whole line, so the viewer shows the newest and stays quick. */
export function logTail(text: string, max = 200 * 1024): string {
  if (text.length <= max) return text
  const cut = text.slice(-max)
  const nl = cut.indexOf('\n')
  return nl >= 0 ? cut.slice(nl + 1) : cut
}

/**
 * A log's entries, newest first: an entry is a line that starts at the margin plus the indented lines under it
 * (an error's later lines, the calls listed under a freeze). `filter` keeps the entries that contain it, any case.
 */
export function logEntries(text: string, filter = ''): string[] {
  const entries: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    if (/^\s/.test(line) && entries.length) entries[entries.length - 1] += `\n${line}`
    else entries.push(line)
  }
  const f = filter.trim().toLowerCase()
  return (f ? entries.filter((e) => e.toLowerCase().includes(f)) : entries).reverse()
}
