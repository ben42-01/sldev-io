import type { Signal, Tone } from './status'

/**
 * The Sessions list: every open terminal (an agent, a runtime, a task, a shell), grouped by project and numbered
 * from the top, like the CLI's sidebar. Pure, so the order and the numbers are tested: the number shown on a row is
 * the one its shortcut goes to.
 */

export type SessionKind = 'agent' | 'runtime' | 'task' | 'shell' | 'remote'

export interface SessionInput {
  /** its dock panel */
  id: string
  kind: SessionKind
  /** the project or folder it works in; none for a remote shell */
  folder?: string
  /** the session that started it (a Lead's worker): listed under it, in its group */
  parent?: string
  signal: Signal
}

export type SessionRow<T extends SessionInput = SessionInput> = T & {
  /** 1 for the first row, counted across groups */
  n: number
  child: boolean
}

export interface SessionGroup<T extends SessionInput = SessionInput> {
  /** the project's folder, or REMOTE_GROUP */
  key: string
  /** its most urgent row's tone */
  tone: Tone
  rows: SessionRow<T>[]
}

export const REMOTE_GROUP = 'remote:'

const URGENCY: Tone[] = ['attention', 'error', 'working', 'review', 'done', 'neutral']
const slashes = (p: string): string => p.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')

/** The known project a folder is in (the deepest one, so a nested project wins), or the folder itself. */
export function projectOf(folder: string, projects: string[]): string {
  const f = slashes(folder)
  let best = ''
  for (const p of projects) {
    const s = slashes(p)
    if ((f === s || f.startsWith(s === '/' ? s : `${s}/`)) && s.length > slashes(best).length) best = p
  }
  return best || folder
}

/** Groups in the order their first session was opened; in each, agents (with their workers) come before the rest. */
export function groupSessions<T extends SessionInput>(list: T[], projects: string[]): SessionGroup<T>[] {
  const byId = new Map(list.map((s) => [s.id, s]))
  const parentOf = (s: T): T | undefined => (s.parent && s.parent !== s.id ? byId.get(s.parent) : undefined)
  const groups = new Map<string, T[]>()
  for (const s of list) {
    if (parentOf(s)) continue
    const key = s.kind === 'remote' || !s.folder ? REMOTE_GROUP : projectOf(s.folder, projects)
    groups.set(key, [...(groups.get(key) ?? []), s])
  }
  let n = 0
  return [...groups].map(([key, own]) => {
    const rows: SessionRow<T>[] = []
    for (const s of [...own.filter((x) => x.kind === 'agent'), ...own.filter((x) => x.kind !== 'agent')]) {
      rows.push({ ...s, n: ++n, child: false })
      for (const c of list) if (parentOf(c) === s) rows.push({ ...c, n: ++n, child: true })
    }
    return { key, rows, tone: URGENCY.find((t) => rows.some((r) => r.signal.tone === t)) ?? 'neutral' }
  })
}

/** The session `by` steps from the active one in the list's order, round the ends; the first when none is active. */
export function stepSession(ids: string[], active: string | null, by: 1 | -1): string | undefined {
  if (!ids.length) return undefined
  const at = active ? ids.indexOf(active) : -1
  if (at < 0) return by === 1 ? ids[0] : ids[ids.length - 1]
  return ids[(at + by + ids.length) % ids.length]
}
