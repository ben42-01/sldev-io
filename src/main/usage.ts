import { homedir } from 'os'
import { promises as fsp } from 'fs'
import { join, posix } from 'path'
import { StringDecoder } from 'string_decoder'
import { claudeTranscriptReader, codexSessionReader, USAGE_UNAVAILABLE, type LineReader, type MissionUsage, type TokenUsage } from '@shared/usage'

/**
 * Token usage from the logs agents already keep on this machine. Nothing is sent anywhere.
 * Claude Code: the transcript its hooks point at. Codex: its session logs (CODEX_HOME, default ~/.codex).
 * A container project's logs are in the container: read through `docker exec` (a LogSource from missionTargets.ts),
 * still only the appended bytes.
 */

export interface UsageRequest {
  id: string
  agent: string
  cwd: string
  from: number
  to: number
  transcriptPath?: string
}

/**
 * Where a log's bytes come from: this machine's files, or a container's through `docker exec`. Paths are the
 * source's own. `read` gives the log's size now and at most `max` bytes from `offset`, and throws when the log can't
 * be reached; `list` the `.jsonl` files in those folders with their sizes (a missing folder has none).
 */
export interface LogSource {
  /** '' for this machine; tails are kept per source and path */
  key: string
  read(path: string, offset: number, max: number): Promise<{ size: number; bytes: Buffer }>
  list(dirs: string[]): Promise<Array<{ path: string; size: number }>>
}

export const localLogs: LogSource = {
  key: '',
  async read(path, offset, max) {
    const fh = await fsp.open(path, 'r')
    try {
      const { size } = await fh.stat()
      const buf = Buffer.alloc(Math.min(max, Math.max(0, size - offset)))
      const { bytesRead } = buf.length ? await fh.read(buf, 0, buf.length, offset) : { bytesRead: 0 }
      return { size, bytes: buf.subarray(0, bytesRead) }
    } finally {
      await fh.close()
    }
  },
  async list(dirs) {
    const out: Array<{ path: string; size: number }> = []
    for (const dir of dirs) for (const f of await fsp.readdir(dir).catch(() => [] as string[])) if (f.endsWith('.jsonl')) out.push({ path: join(dir, f), size: -1 })
    return out
  }
}

interface Tail {
  reader: LineReader<unknown>
  offset: number
  decoder: StringDecoder
  /** an unfinished last line, completed by the next read */
  partial: string
}

const tails = new Map<string, Tail>()
/** one read per log at a time, so two panels polling together never feed a line twice */
const reading = new Map<string, Promise<unknown>>()
const CHUNK = 4 * 1024 * 1024

/**
 * A log's parsed result, reading only what was appended since the last call. Agent logs grow to
 * hundreds of MB and are polled while missions run; parsing them whole on every poll froze the app.
 * Throws when the log can't be read. `size`: what a listing said, so a log that didn't grow isn't read again.
 */
function tailed<T>(src: LogSource, path: string, make: () => LineReader<T>, size = -1): Promise<T> {
  const key = `${src.key}\n${path}`
  const next = (reading.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => readTail(src, key, path, make, size))
  reading.set(key, next)
  void next.finally(() => reading.get(key) === next && reading.delete(key)).catch(() => undefined)
  return next
}

async function readTail<T>(src: LogSource, key: string, path: string, make: () => LineReader<T>, listed: number): Promise<T> {
  const fresh = (): Tail => {
    const t = { reader: make(), offset: 0, decoder: new StringDecoder('utf8'), partial: '' }
    tails.set(key, t)
    return t
  }
  let t = tails.get(key) ?? fresh()
  if (listed >= 0 && listed === t.offset && t.offset > 0) return t.reader.result() as T
  for (;;) {
    const { size, bytes } = await src.read(path, t.offset, CHUNK)
    // a log that shrank was rewritten: start over
    if (size < t.offset) {
      t = fresh()
      continue
    }
    if (!bytes.length) break
    t.offset += bytes.length
    const lines = (t.partial + t.decoder.write(bytes)).split('\n')
    t.partial = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) t.reader.line(line)
    if (t.offset >= size) break
    // let IPC and pty output through between chunks
    await new Promise((r) => setImmediate(r))
  }
  return t.reader.result() as T
}

/** What was read of a log so far, when it can't be read now (a container stopped since): numbers that held then. */
function lastRead<T>(src: LogSource, path: string): T | undefined {
  const t = tails.get(`${src.key}\n${path}`)
  return t && t.offset > 0 ? (t.reader.result() as T) : undefined
}

const codexHome = (): string => process.env.CODEX_HOME || join(homedir(), '.codex')

/**
 * Where a mission's Codex keeps its sessions and the folder its sessions name as their cwd: this machine's
 * CODEX_HOME and the mission's folder, for a mission in a WSL distro the distro's (a host path to read, and the
 * folder as the distro sees it), for one in a container the container's (read through `logs`). Null when that isn't
 * known: no number then, never another mission's. `unavailable`: the logs are out of reach (say so).
 */
export type CodexWhere = (cwd: string) => Promise<{ home: string; cwd: string; logs?: LogSource } | null | typeof USAGE_UNAVAILABLE>

export const localCodex: CodexWhere = async (cwd) => ({ home: codexHome(), cwd })

/**
 * Where a mission's Claude transcript is read: this machine (a local or WSL mission's, or a container's under a folder
 * it mounts from here, `~/.claude` mounted from the host included), or the container's own files. Null: here.
 */
export type ClaudeWhere = (cwd: string, transcriptPath: string) => LogSource | null

/** Session folders for the days a mission ran: <home>/sessions/YYYY/MM/DD */
function codexDirs(home: string, from: number, to: number, path: typeof posix.join = join): string[] {
  const dirs: string[] = []
  for (let t = from - 86400000; t <= to + 86400000; t += 86400000) {
    const d = new Date(t)
    dirs.push(path(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')))
  }
  return [...new Set(dirs)]
}

/** The Codex session that started in this mission's folder closest after the mission did. */
export async function codexUsage(r: UsageRequest, where: CodexWhere = localCodex): Promise<MissionUsage> {
  const w = await where(r.cwd).catch(() => null)
  if (!w || w === USAGE_UNAVAILABLE) return w
  const src = w.logs ?? localLogs
  let files: Array<{ path: string; size: number }>
  try {
    files = await src.list(codexDirs(w.home, r.from, r.to, w.logs ? posix.join : join))
  } catch {
    return USAGE_UNAVAILABLE
  }
  let best: { gap: number; usage: TokenUsage | null } | null = null
  for (const f of new Map(files.map((x) => [x.path, x])).values()) {
    const s = await tailed(src, f.path, codexSessionReader, f.size).catch(() => null)
    if (!s || s.cwd !== w.cwd || s.startedAt === undefined) continue
    const gap = s.startedAt - r.from
    if (gap < -60000 || s.startedAt > r.to + 60000) continue
    if (!best || Math.abs(gap) < Math.abs(best.gap)) best = { gap, usage: s.usage }
  }
  return best?.usage ?? null
}

/** A Claude transcript's tokens; a container's that can't be read now keeps what was read before, else `unavailable`. */
async function claudeUsage(path: string, src: LogSource | null): Promise<MissionUsage> {
  if (!src) return tailed(localLogs, path, claudeTranscriptReader).catch(() => null)
  try {
    return await tailed(src, path, claudeTranscriptReader)
  } catch {
    const last = lastRead<TokenUsage | null>(src, path)
    return last === undefined ? USAGE_UNAVAILABLE : last
  }
}

export interface UsageWhere {
  codex?: CodexWhere
  claude?: ClaudeWhere
}

export async function missionTokens(reqs: UsageRequest[], where: UsageWhere = {}): Promise<Record<string, MissionUsage>> {
  const out: Record<string, MissionUsage> = {}
  for (const r of reqs.slice(0, 500)) {
    if (r.agent === 'claude' && r.transcriptPath) out[r.id] = await claudeUsage(r.transcriptPath, where.claude?.(r.cwd, r.transcriptPath) ?? null)
    else if (r.agent === 'codex') out[r.id] = await codexUsage(r, where.codex)
    else out[r.id] = null
  }
  return out
}
