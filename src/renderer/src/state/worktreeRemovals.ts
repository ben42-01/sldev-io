import type { WorktreeInfo } from '@shared/types'
import { createStore } from './store'

/**
 * Worktrees being removed, by path, so their card in the Git view says so: removing a big worktree takes a while, and
 * a card that looked untouched until it vanished made people click again. `checking` is the look for uncommitted work
 * before the confirm dialog; `removed` keeps the card marked until the next list no longer has it, so it doesn't
 * flash back to normal in between. No imports of other stores: missions, runs and evals remove through here too.
 */
export type RemovalPhase = 'checking' | 'removing' | 'removed'

export const worktreeRemovals = createStore<{ busy: Record<string, RemovalPhase> }>({ busy: {} })

export function markRemoval(path: string, phase: RemovalPhase | null): void {
  worktreeRemovals.set((s) => {
    const busy = { ...s.busy }
    if (phase) busy[path] = phase
    else delete busy[path]
    return { busy }
  })
}

/** `git worktree remove` (and the branch, if asked), with the card marked meanwhile; throws like the call itself. */
export async function removeWorktree(info: WorktreeInfo, opts: { deleteBranch: boolean; discard: boolean }): Promise<void> {
  markRemoval(info.path, 'removing')
  try {
    await window.api.git.removeWorktree(info, opts)
    markRemoval(info.path, 'removed')
  } catch (e) {
    markRemoval(info.path, null)
    throw e
  }
}

/** Once the list is read again: forget the marks of worktrees no longer in it (a later one may reuse the path). */
export function forgetRemoved(listed: string[]): void {
  const have = new Set(listed)
  const { busy } = worktreeRemovals.get()
  const stale = Object.keys(busy).filter((p) => busy[p] === 'removed' && !have.has(p))
  if (stale.length) for (const p of stale) markRemoval(p, null)
}
