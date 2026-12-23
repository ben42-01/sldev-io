import type { Mission, WorktreeInfo } from './types'
import { samePath } from './workspaceTarget'

/**
 * Mission Control → Delete all: which missions can go, and which stay with the reason. Pure, so it is unit-tested;
 * the asking and removing is `clearMissionsFlow` in the renderer's lib/removals.tsx.
 */

/** The fields the plan needs (so tests don't build whole missions). */
export type CleanupMission = Pick<Mission, 'id' | 'title' | 'cwd' | 'worktree' | 'delegate' | 'explains' | 'eval'>

/** Missions that go or stay together: they share a worktree, or belong to one Lead, or are helpers of one of them. */
export interface CleanupGroup<M extends CleanupMission> {
  missions: M[]
  /** each worktree once, however many missions worked in it */
  worktrees: WorktreeInfo[]
}

export interface CleanupPlan<M extends CleanupMission> {
  remove: CleanupGroup<M>[]
  /** the shown missions that stay */
  keep: Array<{ mission: M; why: string }>
}

const inside = (dir: string, p: string): boolean => {
  const d = dir.replace(/[\\/]+$/, '')
  return samePath(d, p) || p.startsWith(d + '/') || p.startsWith(d + '\\')
}

/**
 * `shown` are the missions on the board. Follow-ups and second opinions work in their parent's worktree without
 * recording it, so a worktree belongs to everyone whose folder is inside it. A group with one busy member stays whole:
 * removing the rest would take the folder from under it.
 */
export function planCleanup<M extends CleanupMission>(
  shown: M[],
  all: M[],
  /** why a mission can't go now, or null */
  busy: (m: M) => string | null,
  /** why a worktree can't go now (something other than a mission uses it), or null */
  held: (w: WorktreeInfo) => string | null
): CleanupPlan<M> {
  // eval attempts belong to their eval run
  const pool = all.filter((m) => !m.eval)
  const ids = new Set(pool.map((m) => m.id))
  const trees: WorktreeInfo[] = []
  for (const m of pool) if (m.worktree && !trees.some((t) => samePath(t.path, m.worktree!.path))) trees.push(m.worktree)

  const parent = new Map<string, string>()
  const find = (k: string): string => {
    let at = k
    while (parent.has(at)) at = parent.get(at)!
    return at
  }
  const join = (a: string, b: string): void => {
    const [x, y] = [find(a), find(b)]
    if (x !== y) parent.set(x, y)
  }
  for (const m of pool) {
    for (const t of trees) if ((m.worktree && samePath(m.worktree.path, t.path)) || inside(t.path, m.cwd)) join(m.id, `tree:${t.path}`)
    for (const other of [m.delegate?.lead, m.explains?.mission]) if (other && ids.has(other)) join(m.id, other)
  }

  const groups = new Map<string, M[]>()
  for (const m of pool) groups.set(find(m.id), [...(groups.get(find(m.id)) ?? []), m])
  const onBoard = new Set(shown.map((m) => m.id))
  const plan: CleanupPlan<M> = { remove: [], keep: [] }
  for (const [key, missions] of groups) {
    const mine = missions.filter((m) => onBoard.has(m.id))
    if (!mine.length) continue
    const worktrees = trees.filter((t) => find(`tree:${t.path}`) === key)
    const reasons = new Map<string, string>()
    for (const m of missions) {
      // a Lead's workers and helpers go with their mission; another project's mission does not
      const why = busy(m) ?? (onBoard.has(m.id) || m.delegate || m.explains ? null : 'is in another project')
      if (why) reasons.set(m.id, why)
    }
    const blocker = missions.find((m) => reasons.has(m.id))
    const treeWhy = worktrees.map(held).find(Boolean)
    if (!blocker && !treeWhy) {
      plan.remove.push({ missions, worktrees })
      continue
    }
    for (const m of mine) {
      const why = reasons.get(m.id) ?? (blocker ? `works with “${blocker.title}”, which ${reasons.get(blocker.id)}` : treeWhy!)
      plan.keep.push({ mission: m, why })
    }
  }
  return plan
}
