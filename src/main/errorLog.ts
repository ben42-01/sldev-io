import { app } from 'electron'
import { promises as fsp } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { cleanError, errorLine, ErrorLog, LOG_KEEP_DAYS, logTail, type ErrorSource, type LogName, type LogFiles } from '@shared/errorLog'

/**
 * The app's two local logs, errors.log and stalls.log in userData. They can't pile up: past 1 MB a log moves to
 * <name>.old.log (replacing the last one), and at startup a file nothing was written to for LOG_KEEP_DAYS is deleted.
 * So each log is at most about 2 MB and a month old. Nothing here leaves the computer.
 */
const MAX_FILE = 1024 * 1024
const LOGS: LogName[] = ['errors', 'stalls']
const log = new ErrorLog(30)
let writing: Promise<void> = Promise.resolve()

const dir = (): string => app.getPath('userData')
const file = (name: LogName, old = false): string => join(dir(), `${name}${old ? '.old' : ''}.log`)

/** Append to a log, one write at a time, moving it aside first when it is full. */
export function appendLog(name: LogName, text: string): void {
  writing = writing
    .then(async () => {
      const st = await fsp.stat(file(name)).catch(() => null)
      if (st && st.size > MAX_FILE) await fsp.rename(file(name), file(name, true)).catch(() => undefined)
      await fsp.appendFile(file(name), text)
    })
    .catch(() => undefined)
}

/** At startup: delete log files nothing was written to for LOG_KEEP_DAYS. */
export async function pruneLogs(now = Date.now()): Promise<void> {
  for (const name of LOGS)
    for (const old of [false, true]) {
      const st = await fsp.stat(file(name, old)).catch(() => null)
      if (st && now - st.mtimeMs > LOG_KEEP_DAYS * 86400000) await fsp.rm(file(name, old), { force: true }).catch(() => undefined)
    }
}

/** Both logs for the viewer: the newest part (older file first), and their size on disk. */
export async function readLogs(): Promise<LogFiles> {
  await writing
  const out = {} as LogFiles
  for (const name of LOGS) {
    const parts = await Promise.all([file(name, true), file(name)].map((f) => fsp.readFile(f, 'utf8').catch(() => '')))
    const all = parts.join('')
    out[name] = { text: logTail(all), bytes: Buffer.byteLength(all), path: file(name) }
  }
  return out
}

/** Empty both logs (the files go; this session's list in the diagnostics stays). */
export async function clearLogs(): Promise<void> {
  await writing
  for (const name of LOGS) for (const old of [false, true]) await fsp.rm(file(name, old), { force: true }).catch(() => undefined)
}

/** Note an error: kept for About → Copy diagnostics and appended to <userData>/errors.log. Local only. */
export function noteError(source: ErrorSource, where: string, err: unknown): void {
  const entry = log.add({ at: Date.now(), source, where, message: cleanError(err, homedir()) })
  if (!entry) return
  appendLog('errors', errorLine(entry) + '\n')
}

/** This session's errors, oldest first, as lines for the diagnostics. */
export const recentErrors = (): string[] => log.list().map(errorLine)

/** Errors main didn't catch, watched without changing what Node or Electron does with them. */
export function watchMainErrors(): void {
  process.on('uncaughtExceptionMonitor', (err) => noteError('main', 'uncaughtException', err))
  process.on('unhandledRejection', (reason) => noteError('main', 'unhandledRejection', reason))
  app.on('render-process-gone', (_e, _wc, d) => noteError('renderer', 'render-process-gone', `${d.reason} (exit code ${d.exitCode})`))
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') noteError('main', 'child-process-gone', `${d.type}${d.name ? ` ${d.name}` : ''}: ${d.reason} (exit code ${d.exitCode})`)
  })
}
