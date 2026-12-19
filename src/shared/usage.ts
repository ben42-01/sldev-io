import { costOf, priceFor } from './prices'
import type { Mission, MissionStatus } from './types'

/** Usage dashboard math: everything here comes from mission status history and local agent logs. */

export interface Segment {
  status: MissionStatus
  from: number
  to: number
}

const LIVE: MissionStatus[] = ['starting', 'working', 'waiting', 'needs-input']

/** The mission's life as status spans; a live mission's last span runs until `now`. */
export function segments(m: Mission, now: number): Segment[] {
  const h = m.history?.length ? m.history : [{ status: m.status, at: m.createdAt }]
  const out: Segment[] = []
  for (let i = 0; i < h.length; i++) {
    const { status, at } = h[i]
    if (!LIVE.includes(status)) continue
    const to = h[i + 1]?.at ?? (LIVE.includes(m.status) ? now : m.updatedAt)
    if (to > at) out.push({ status, from: at, to })
  }
  return out
}

export function clipSegments(segs: Segment[], start: number, end: number): Segment[] {
  return segs.filter((s) => s.to > start && s.from < end).map((s) => ({ ...s, from: Math.max(s.from, start), to: Math.min(s.to, end) }))
}

/** Total time missions spent in a status within [start, end]. */
export function timeIn(missions: Mission[], status: MissionStatus, start: number, end: number, now: number): number {
  let t = 0
  for (const m of missions) for (const s of clipSegments(segments(m, now), start, end)) if (s.status === status) t += s.to - s.from
  return t
}

/** How long each "needs you" lasted until someone answered (closed spans only). */
export function responseTimes(missions: Mission[], start: number, end: number, now: number): number[] {
  return missions.flatMap((m) =>
    segments(m, now)
      .filter((s, i, all) => s.status === 'needs-input' && s.from >= start && s.from < end && (i < all.length - 1 || !LIVE.includes(m.status)))
      .map((s) => s.to - s.from)
  )
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Did the mission do anything inside [start, end]? */
export const activeIn = (m: Mission, start: number, end: number, now: number): boolean => clipSegments(segments(m, now), start, end).length > 0

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** USD at API list prices (src/shared/prices.ts) for the tokens whose model has a price */
  cost: number
  /** tokens from models without a known price, left out of `cost` */
  unpriced: number
}

/**
 * What a mission's usage request answers: its tokens, null when no log with tokens was found, or `unavailable` when
 * the logs are out of sldev's reach (a container project whose agent home can't be read): say so, never a number.
 */
export const USAGE_UNAVAILABLE = 'unavailable'
export type MissionUsage = TokenUsage | null | typeof USAGE_UNAVAILABLE
export const USAGE_UNAVAILABLE_NOTE = 'Usage is not available for this project'
/** The tokens of an answer, null for none or unavailable. */
export const tokensOf = (u: MissionUsage | undefined): TokenUsage | null => (u && u !== USAGE_UNAVAILABLE ? u : null)

export const tokenTotal = (u: TokenUsage): number => u.input + u.output + u.cacheRead + u.cacheWrite

export function addTokens(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
    unpriced: a.unpriced + b.unpriced
  }
}

export const NO_TOKENS: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 }

/** Tokens of one model, priced. */
export function priced(t: Pick<TokenUsage, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>, model: string | undefined): TokenUsage {
  const price = priceFor(model)
  return { ...t, cost: price ? costOf(t, price) : 0, unpriced: price ? 0 : t.input + t.output + t.cacheRead + t.cacheWrite }
}

/** A log parser that takes one line at a time, so a growing log is only ever read once. */
export interface LineReader<T> {
  line: (line: string) => void
  result: () => T
}

/**
 * Claude Code transcript (JSONL): each assistant message carries `usage`. A message can span several
 * lines with the same id, so the last line per id counts.
 */
export function claudeTranscriptReader(): LineReader<TokenUsage | null> {
  const byId = new Map<string, TokenUsage>()
  return {
    line: (line) => {
      if (!line.includes('"usage"')) return
      try {
        const d = JSON.parse(line) as { type?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } }
        const u = d.type === 'assistant' ? d.message?.usage : undefined
        if (!u) return
        // each message is priced with its own model: /model can switch mid-session
        byId.set(
          d.message?.id ?? String(byId.size),
          priced({ input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }, d.message?.model)
        )
      } catch {
        // a partly written line
      }
    },
    result: () => (byId.size ? [...byId.values()].reduce(addTokens, NO_TOKENS) : null)
  }
}

export interface CodexSession {
  cwd?: string
  startedAt?: number
  usage: TokenUsage | null
}

/**
 * Codex session log (JSONL): a session_meta line with the cwd and start time, turn_context lines with
 * the model, then token_count events whose `total_token_usage` is the running total.
 */
export function codexSessionReader(): LineReader<CodexSession> {
  const out: CodexSession = { usage: null }
  let model: string | undefined
  return {
    line: (line) => {
      // most lines are messages and tool output: skip them without parsing
      if (!line.includes('"session_meta"') && !line.includes('"model"') && !line.includes('"token_count"')) return
      try {
        const d = JSON.parse(line) as { type?: string; timestamp?: string; payload?: Record<string, unknown> }
        const p = d.payload ?? {}
        if (d.type === 'session_meta') {
          out.cwd = typeof p.cwd === 'string' ? p.cwd : out.cwd
          const t = Date.parse(String(p.timestamp ?? d.timestamp ?? ''))
          if (!Number.isNaN(t)) out.startedAt = t
        }
        if (typeof p.model === 'string') model = p.model
        const total = p.type === 'token_count' ? ((p.info as Record<string, unknown> | undefined)?.total_token_usage as Record<string, number> | undefined) : undefined
        if (total) {
          const cached = total.cached_input_tokens ?? 0
          out.usage = priced({ input: Math.max(0, (total.input_tokens ?? 0) - cached), output: (total.output_tokens ?? 0) + (total.reasoning_output_tokens ?? 0), cacheRead: cached, cacheWrite: 0 }, model)
        }
      } catch {
        // a partly written line
      }
    },
    result: () => ({ ...out })
  }
}

function readAll<T>(reader: LineReader<T>, jsonl: string): T {
  for (const line of jsonl.split('\n')) if (line.trim()) reader.line(line)
  return reader.result()
}

export const claudeTranscriptUsage = (jsonl: string): TokenUsage | null => readAll(claudeTranscriptReader(), jsonl)
export const codexSessionUsage = (jsonl: string): CodexSession => readAll(codexSessionReader(), jsonl)

/** Evenly spaced time ticks at a readable step (minutes, hours or days). */
export function timeTicks(start: number, end: number, max = 6): number[] {
  const steps = [5, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080].map((m) => m * 60000)
  const step = steps.find((s) => (end - start) / s <= max) ?? steps[steps.length - 1]
  const out: number[] = []
  const tz = new Date(start).getTimezoneOffset() * 60000
  for (let t = Math.ceil((start - tz) / step) * step + tz; t <= end; t += step) out.push(t)
  return out
}
