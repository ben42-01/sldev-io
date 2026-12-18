import { isActive, issueCard, moveItem, nextKey, type BoardColumn, type BoardItem } from './board'
import type { GhIssue } from './types'

/**
 * GitHub issues as the board's source (docs/github-tracker.md, G1). A linked board lists the open issues that carry one
 * of the `agent:` labels and merges them into its cards; the app writes back only status: a label per column and a
 * comment for "PR opened" and "couldn't start". The approval gate is the person's: the app writes the ready label only
 * as the direct result of a person's drag (or Approve) on the board, never on its own. This file is the pure part; the
 * gh calls are in src/main/github.ts, the polling in state/board.ts.
 */

export type TrackerStatus = 'proposed' | 'ready' | 'working' | 'review' | 'blocked'

export const TRACKER_STATUSES: TrackerStatus[] = ['proposed', 'ready', 'working', 'review', 'blocked']

export const DEFAULT_TRACKER_LABELS: Record<TrackerStatus, string> = {
  proposed: 'agent:proposed',
  ready: 'agent:ready',
  working: 'agent:working',
  review: 'agent:review',
  blocked: 'agent:blocked'
}

/** colour and description of each label, for creating the ones a repository doesn't have yet */
export const TRACKER_LABEL_LOOK: Record<TrackerStatus, { color: string; description: string }> = {
  proposed: { color: 'c5def5', description: 'Suggested for an agent; a person makes it ready (sldev)' },
  ready: { color: '0e8a16', description: 'Ready for an agent: sldev picks it up (set by a person)' },
  working: { color: 'fbca04', description: 'An agent is working on it (sldev)' },
  review: { color: '1d76db', description: 'The agent is done: its pull request is up for review (sldev)' },
  blocked: { color: 'd93f0b', description: 'sldev could not start it: see the comment' }
}

/** A board's link to its repository's issues; present means on. */
export interface TrackerSettings {
  /** renamed labels; the defaults for the rest */
  labels?: Partial<Record<TrackerStatus, string>>
}

/** What a tracked card knows about its issue on GitHub. Local, never in the board file. */
export interface TrackedState {
  /** the status label the issue had the last time the app read or wrote it */
  label: TrackerStatus | null
  /** a person just dragged (or approved) the card into Agent ready: the one time the app may write the ready label */
  ready?: boolean
  /** the PR and the reason already commented, so each is said once */
  commented?: { pr?: number; note?: string }
}

export const trackerLabels = (t: TrackerSettings | undefined): Record<TrackerStatus, string> => {
  const out = { ...DEFAULT_TRACKER_LABELS }
  for (const s of TRACKER_STATUSES) {
    const l = t?.labels?.[s]?.trim()
    if (l) out[s] = l
  }
  return out
}

const COLUMN: Record<TrackerStatus, BoardColumn> = { proposed: 'proposed', ready: 'ready', working: 'progress', review: 'review', blocked: 'backlog' }

export const columnOf = (s: TrackerStatus): BoardColumn => COLUMN[s]

/** The label a column shows on GitHub; Done has none (the PR's merge closes the issue). */
export function statusOf(column: BoardColumn): TrackerStatus | null {
  return TRACKER_STATUSES.find((s) => COLUMN[s] === column) ?? null
}

/** The columns only a person moves cards between: a poll may follow a label change there, never out of the work. */
const PERSON: TrackerStatus[] = ['proposed', 'ready', 'blocked']

/** An issue's status from its labels. Two at once (a person added one, the app's is still there): the app's work wins. */
export function issueStatus(labels: string[], map: Record<TrackerStatus, string>): TrackerStatus | null {
  const have = new Set(labels.map((l) => l.toLowerCase()))
  for (const s of ['working', 'review', 'blocked', 'ready', 'proposed'] as TrackerStatus[]) if (have.has(map[s].toLowerCase())) return s
  return null
}

/** `Blocked by: #12, #14` (or `Depends on:`) lines in an issue body → [12, 14]. */
export function parseBlockedBy(body: string): number[] {
  const out = new Set<number>()
  for (const line of body.split('\n')) {
    const m = /^[\s*_>-]*(?:blocked\s+by|depends\s+on)[\s*_]*:[\s*_]*(.*)$/i.exec(line.trim())
    if (!m) continue
    for (const n of m[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]))
  }
  return [...out]
}

/** A card's fields from a tracked issue: issueCard's, without the status labels (the column says those). */
export function trackedFields(x: GhIssue, map: Record<TrackerStatus, string>): ReturnType<typeof issueCard> {
  const status = new Set(Object.values(map).map((l) => l.toLowerCase()))
  const f = issueCard({ ...x, labels: (x.labels ?? []).filter((l) => !status.has(l.toLowerCase())) })
  return f
}

/** Issues the listed ones wait for that are neither listed nor on the board: their state is asked separately. */
export function offBoardRefs(items: BoardItem[], root: string, issues: GhIssue[]): number[] {
  const known = new Set([...issues.map((x) => x.number), ...items.filter((i) => i.root === root && i.issue).map((i) => i.issue!.number)])
  return [...new Set(issues.flatMap((x) => parseBlockedBy(x.body)))].filter((n) => !known.has(n))
}

/**
 * Merges the open tracked issues into the board. New issues become cards in their label's column; a card's title, body,
 * labels and order follow its issue. A label a person changed between Proposed, Agent ready and Blocked moves the card,
 * unless its work is still going; a label the app itself wrote changes nothing. A tracked card whose issue is gone from
 * the list (closed by hand, its label removed) leaves the board, unless work started on it. `openRefs` are the issues
 * waited for that aren't on the board and are still open.
 */
export function mergeIssues(items: BoardItem[], root: string, issues: GhIssue[], map: Record<TrackerStatus, string>, openRefs: number[], now: number): { items: BoardItem[]; changed: boolean } {
  let changed = false
  let out = [...items]
  const listed = new Set<number>()
  for (const x of issues) {
    const status = issueStatus(x.labels ?? [], map)
    if (!status) continue
    listed.add(x.number)
    const fields = trackedFields(x, map)
    const at = out.findIndex((i) => i.root === root && i.issue?.number === x.number)
    if (at < 0) {
      const card: BoardItem = { id: `b-gh${x.number}-${now.toString(36)}`, root, key: nextKey(out, root), ...fields, column: columnOf(status), createdAt: now, updatedAt: now, order: now, tracked: { label: status } }
      out.push(card)
      changed = true
      continue
    }
    let c = out[at]
    const edited = c.title !== fields.title || c.body !== fields.body || c.labels.join() !== fields.labels.join() || c.priority !== fields.priority
    if (edited) c = { ...c, ...fields, updatedAt: now }
    if (status !== c.tracked?.label) {
      const target = columnOf(status)
      if (PERSON.includes(status) && target !== c.column && !isActive(c)) c = moveItem(c, target, now)
      c = { ...c, tracked: { ...c.tracked, label: status, ready: undefined } }
    }
    if (c !== out[at]) {
      out[at] = c
      changed = true
    }
  }
  // the order: issue numbers → card numbers, once every listed issue has its card
  const keyOf = new Map(out.filter((i) => i.root === root && i.issue).map((i) => [i.issue!.number, i.key]))
  out = out.map((c) => {
    if (c.root !== root || !c.issue || !listed.has(c.issue.number)) return c
    const x = issues.find((y) => y.number === c.issue!.number)!
    const refs = parseBlockedBy(x.body).filter((n) => n !== x.number)
    const blockedBy = refs.flatMap((n) => (keyOf.has(n) ? [keyOf.get(n)!] : []))
    const waitsOn = refs.filter((n) => !keyOf.has(n) && openRefs.includes(n))
    if (blockedBy.join() === (c.blockedBy ?? []).join() && waitsOn.join() === (c.waitsOn ?? []).join()) return c
    changed = true
    return { ...c, blockedBy: blockedBy.length ? blockedBy : undefined, waitsOn: waitsOn.length ? waitsOn : undefined }
  })
  const gone = out.filter((c) => c.root === root && c.tracked && c.issue && !listed.has(c.issue.number) && !c.started && (c.column === 'proposed' || c.column === 'ready' || c.column === 'backlog'))
  if (gone.length) {
    const ids = new Set(gone.map((c) => c.id))
    out = out.filter((c) => !ids.has(c.id))
    changed = true
  }
  return { items: out, changed }
}

/** One status write: the label to add, the other status labels to take off, and a comment to post with it. */
export interface TrackerWrite {
  id: string
  issue: number
  status?: TrackerStatus
  add?: string
  remove?: string[]
  comment?: string
  /** what `commented` becomes once it is posted */
  commented?: TrackedState['commented']
}

/**
 * What the app should write so each tracked issue says where its card is: the column's label when it differs from the
 * one GitHub has, and one comment each for the PR and for a card that couldn't start. The ready label only when a person
 * put the card there just now (`tracked.ready`); Done writes nothing.
 */
export function trackerWrites(items: BoardItem[], root: string, map: Record<TrackerStatus, string>): TrackerWrite[] {
  const out: TrackerWrite[] = []
  for (const c of items) {
    if (c.root !== root || !c.tracked || !c.issue) continue
    const want = statusOf(c.column)
    const w: TrackerWrite = { id: c.id, issue: c.issue.number }
    if (want && want !== c.tracked.label && (want !== 'ready' || c.tracked.ready)) {
      w.status = want
      w.add = map[want]
      w.remove = TRACKER_STATUSES.filter((s) => s !== want).map((s) => map[s])
    }
    const said = c.tracked.commented ?? {}
    if (c.column === 'review' && c.pr && c.pr.state !== 'CLOSED' && said.pr !== c.pr.number) {
      w.comment = `The agent's work is in pull request #${c.pr.number}; merging it closes this issue. (sldev)`
      w.commented = { ...said, pr: c.pr.number }
    } else if (w.status === 'blocked' && c.note && said.note !== c.note) {
      w.comment = `sldev couldn't start this: ${c.note}`
      w.commented = { ...said, note: c.note }
    }
    if (w.status || w.comment) out.push(w)
  }
  return out
}

/** A person moved the card to `column` on the board: mark the one write of the ready label that this allows. */
export function personMoved(i: BoardItem, column: BoardColumn): BoardItem {
  if (!i.tracked) return i
  return { ...i, tracked: { ...i.tracked, ready: column === 'ready' ? true : undefined } }
}
