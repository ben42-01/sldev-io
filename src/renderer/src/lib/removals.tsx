import type { GitWorktree, Mission, WorktreeInfo, WorktreeStatus } from '@shared/types'
import { planCleanup } from '@shared/missionCleanup'
import type { FactoryRun } from '@shared/factory'
import { confirmAction, showNotice } from '../components/Modal'
import { getMission, isLive, missions, removeMission } from '../state/missions'
import { factory, removeRun, runWorktrees } from '../state/factory'
import { automations } from '../state/automations'
import { evals } from '../state/evals'
import { toast } from '../components/Toast'
import { runningTerminalsIn } from './terminals'
import { samePath, worktreeUsers, type WorktreeUser } from './git'
import { BOARD_COLUMNS, type BoardColumn } from '@shared/board'
import { board, missionsOf, removeItem, workOf } from '../state/board'
import { markRemoval, removeWorktree } from '../state/worktreeRemovals'

/**
 * Every destructive action asks first, in the app, and says what is removed and what is kept.
 * Worktrees with uncommitted work are only removed after the user ticks "discard", and never while
 * something still runs in them.
 */

const errText = (e: unknown): string => String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')

const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`

function lossText(st: WorktreeStatus): string | null {
  const parts = [st.modified && plural(st.modified, 'modified file'), st.untracked && plural(st.untracked, 'untracked file')].filter(Boolean)
  return parts.length ? parts.join(' and ') : null
}

const code = (s: string): React.JSX.Element => <code>{s}</code>

export async function removeMissionFlow(id: string): Promise<void> {
  const m = getMission(id)
  if (!m) return
  if (!m.worktree) {
    const ok = await confirmAction({
      title: 'Remove this mission?',
      message: m.title,
      removes: ['The mission from the list, with its history'],
      keeps: [<>All files in {code(m.cwd)} (this mission worked in the folder directly)</>],
      confirmLabel: 'Remove mission',
      cancelLabel: 'Keep mission',
      danger: true
    })
    if (ok) await removeMission(id, { removeWorktree: false, deleteBranch: false })
    return
  }
  const wt = m.worktree
  const st = await window.api.git.worktreeStatus(wt).catch(() => null)
  const loss = st && lossText(st)
  const blockers: React.ReactNode[] = []
  if (isLive(m.status) && missions.get().panels[id]) blockers.push('The agent is still running here. Stop it first.')
  const others = runningTerminalsIn(wt.path).filter((t) => t !== missions.get().panels[id])
  if (others.length) blockers.push(`${plural(others.length, 'terminal')} still running in this folder. Stop or close ${others.length === 1 ? 'it' : 'them'} first.`)
  const ok = await confirmAction({
    title: 'Remove this mission?',
    message: m.title,
    removes: [<>The worktree folder {code(wt.path)}</>, 'The mission from the list'],
    keeps: [<>The branch {code(wt.branch)}{st?.unmerged ? ` with its ${plural(st.unmerged, 'commit')}` : ''}, unless you tick below</>, 'Your main checkout'],
    blockers,
    checks: [
      ...(loss ? [{ id: 'discard', label: <>Discard {loss} in the worktree (not committed anywhere)</>, required: true }] : []),
      { id: 'branch', label: <>Also delete the branch {code(wt.branch)}{st?.unmerged ? ` (${plural(st.unmerged, 'commit')} not in ${wt.base})` : ''}</> }
    ],
    confirmLabel: 'Confirm remove',
    cancelLabel: 'Keep mission',
    danger: true
  })
  if (!ok) return
  try {
    await removeMission(id, { removeWorktree: true, deleteBranch: !!ok.branch, discard: !!ok.discard })
  } catch (e) {
    await showNotice('The worktree was not removed', errText(e))
  }
}

export async function removeRunFlow(run: FactoryRun, withWorktrees: boolean): Promise<void> {
  if (!withWorktrees) {
    const ok = await confirmAction({
      title: 'Remove this run from the list?',
      message: run.intent,
      removes: ['The run from the list'],
      keeps: [<>Its worktrees and branches, e.g. {code(run.worktree.branch)}</>],
      confirmLabel: 'Remove from list',
      danger: true
    })
    if (ok) await removeRun(run.id, { worktrees: false })
    return
  }
  const trees = runWorktrees(run)
  const statuses = await Promise.all(trees.map((w) => window.api.git.worktreeStatus(w).catch(() => null)))
  const dirty = trees.map((w, i) => [w, statuses[i] && lossText(statuses[i]!)] as [WorktreeInfo, string | null]).filter(([, l]) => l)
  const busy = trees.flatMap((w) => runningTerminalsIn(w.path))
  const ok = await confirmAction({
    title: 'Remove this run and its worktrees?',
    message: run.intent,
    removes: [...trees.filter((w) => statuses[trees.indexOf(w)]?.exists !== false).map((w) => <>{code(w.path)}</>), 'The branches of parallel stages', 'The run from the list'],
    keeps: [<>The run's branch {code(run.worktree.branch)}</>],
    blockers: run.status === 'running' ? ['The run is still going. Stop it first.'] : busy.length ? [`${plural(busy.length, 'terminal')} still running in these folders.`] : [],
    checks: dirty.length ? [{ id: 'discard', required: true, label: <>Discard uncommitted work: {dirty.map(([w, l]) => `${l} in ${w.branch}`).join('; ')}</> }] : [],
    confirmLabel: 'Confirm remove',
    cancelLabel: 'Keep run',
    danger: true
  })
  if (!ok) return
  try {
    await removeRun(run.id, { worktrees: true, discard: !!ok.discard })
  } catch (e) {
    await showNotice('Some worktrees were not removed', errText(e))
  }
}

/** Why a worktree can't be removed right now, or [] when it can (the Git view disables Remove on these too). */
export function worktreeBlockers(wt: GitWorktree, users: WorktreeUser[]): string[] {
  if (wt.isMain) return ['This is the main checkout. Git keeps it; only linked worktrees can be removed.']
  const out = users.filter((u) => u.live).map((u) => u.why ?? `${u.label} is still running here.`)
  const terms = runningTerminalsIn(wt.path)
  if (terms.length) out.push(`${plural(terms.length, 'terminal')} still running in this folder. Stop or close ${terms.length === 1 ? 'it' : 'them'} first.`)
  if (wt.locked) out.push(`Git has it locked${wt.lockReason ? ` (${wt.lockReason})` : ''}. Run git worktree unlock first.`)
  return out
}

/**
 * Remove a worktree from the Git view: never the main checkout, never while something runs in it,
 * uncommitted files only with "discard" ticked (that alone adds --force), the branch only when ticked.
 * Resolves true when it was removed.
 */
export async function removeWorktreeFlow(wt: GitWorktree, info: WorktreeInfo, users: WorktreeUser[]): Promise<boolean> {
  // counting uncommitted files in a big worktree takes seconds: the card says so until the dialog opens
  markRemoval(info.path, 'checking')
  const st = await window.api.git.worktreeStatus(info).catch(() => null)
  markRemoval(info.path, null)
  const loss = st && lossText(st)
  const finished = users.filter((u) => !u.live)
  const ok = await confirmAction({
    title: 'Remove this worktree?',
    message: <>{wt.branch ? <>Branch {code(wt.branch)}</> : `Detached at ${(wt.head ?? '').slice(0, 7)}`}</>,
    removes: [<>The worktree folder {code(wt.path)}</>],
    keeps: [
      ...(wt.branch ? [<>The branch {code(wt.branch)}{st?.unmerged ? ` with its ${plural(st.unmerged, 'commit')}` : ''}, unless you tick below</>] : []),
      ...finished.map((u) => <>The {u.kind === 'run' ? 'factory run' : u.kind} “{u.label}” in its list (it worked here; its diff needs this folder)</>),
      'Your main checkout'
    ],
    blockers: worktreeBlockers(wt, users),
    checks: [
      ...(loss ? [{ id: 'discard', label: <>Discard {loss} in the worktree (not committed anywhere)</>, required: true }] : []),
      ...(wt.branch ? [{ id: 'branch', label: <>Also delete the branch {code(wt.branch)}{st?.unmerged ? ` (${plural(st.unmerged, 'commit')} not in ${info.base})` : ''}</> }] : [])
    ],
    confirmLabel: 'Confirm remove',
    cancelLabel: 'Keep worktree',
    danger: true
  })
  if (!ok) return false
  try {
    await removeWorktree(info, { deleteBranch: !!ok.branch && !!wt.branch, discard: !!ok.discard })
    return true
  } catch (e) {
    await showNotice('The worktree was not removed', errText(e))
    return false
  }
}

/** A plain delete: one sentence on what goes, optionally what stays. */
export async function confirmDelete(what: string, name: string, opts: { keeps?: React.ReactNode[]; note?: React.ReactNode } = {}): Promise<boolean> {
  const ok = await confirmAction({
    title: `Delete this ${what}?`,
    message: (
      <>
        <strong>{name}</strong>
        {opts.note && <div className="muted small">{opts.note}</div>}
      </>
    ),
    keeps: opts.keeps,
    confirmLabel: 'Confirm delete',
    cancelLabel: `Keep ${what}`,
    danger: true
  })
  return !!ok
}

/**
 * Clear a whole board column: every card in it, with the worktrees its missions or run worked in.
 * Nothing runs while it happens (live work blocks it), uncommitted files go only with "discard"
 * ticked, local branches only with their box ticked, and remote branches and pull requests stay.
 * A card whose worktree can't be removed stays on the board, so nothing is lost silently.
 */
export async function clearColumnFlow(root: string, column: BoardColumn): Promise<void> {
  const title = BOARD_COLUMNS.find((c) => c.id === column)?.title ?? column
  const cards = board.get().items.filter((i) => i.root === root && i.column === column)
  if (!cards.length) return
  const work = cards.map((i) => {
    const w = workOf(i)
    return { card: i, run: w?.run, missions: w?.run ? [] : missionsOf(i) }
  })
  // one worktree can serve a mission and its follow-ups: remove it once
  const trees = new Map<string, WorktreeInfo>()
  for (const w of work) {
    for (const t of w.run ? runWorktrees(w.run) : w.missions.flatMap((m) => (m.worktree ? [m.worktree] : []))) trees.set(t.path, t)
  }
  const list = [...trees.values()]
  const statuses = await Promise.all(list.map((t) => window.api.git.worktreeStatus(t).catch(() => null)))
  const there = list.filter((_, n) => statuses[n]?.exists !== false)
  const dirty = list.map((t, n) => [t, statuses[n] && lossText(statuses[n]!)] as const).filter(([, l]) => l)
  const blockers: React.ReactNode[] = []
  // an agent at work blocks; one idle at its prompt (finished, waiting for a reply nobody will give) is ended
  const panels = missions.get().panels
  const live = work.filter((w) => (w.run ? w.run.status === 'running' : w.missions.some((m) => (m.status === 'working' || m.status === 'starting') && panels[m.id])))
  const idle = work.flatMap((w) => w.missions).filter((m) => isLive(m.status) && panels[m.id]).length
  if (live.length) blockers.push(`Still working: ${live.map((w) => `#${w.card.key}`).join(', ')}. Stop ${live.length === 1 ? 'it' : 'them'} first, or move ${live.length === 1 ? 'it' : 'them'} out of ${title}.`)
  // a mission's own terminal closes with it; anything else running there is someone's work
  const own = Object.values(panels)
  const busy = list.flatMap((t) => runningTerminalsIn(t.path)).filter((p) => !own.includes(p))
  if (busy.length) blockers.push(`${plural(busy.length, 'terminal')} still running in these worktrees. Stop or close ${busy.length === 1 ? 'it' : 'them'} first.`)
  const branches = list.filter((t) => !work.some((w) => !!w.run && samePath(w.run.worktree.path, t.path))).map((t) => t.branch)
  const ok = await confirmAction({
    title: `Clear ${title}?`,
    message: `${plural(cards.length, 'card')} in ${title} ${cards.length === 1 ? 'is' : 'are'} deleted, with the work behind ${cards.length === 1 ? 'it' : 'them'}.`,
    removes: [
      `${plural(cards.length, 'card')}: ${cards.map((i) => `#${i.key}`).join(', ')}`,
      ...(there.length ? [`${plural(there.length, 'worktree folder')}${there.length <= 4 ? '' : ', e.g.'} ${there.slice(0, 4).map((t) => t.path).join(', ')}`] : []),
      ...(work.some((w) => w.run || w.missions.length) ? ['Their missions and factory runs from the lists'] : []),
      ...(idle ? [`${plural(idle, 'idle agent session')} waiting at ${idle === 1 ? 'its' : 'their'} prompt: ${idle === 1 ? 'it is' : 'they are'} ended`] : [])
    ],
    keeps: ['Pull requests and branches on GitHub', 'Your main checkout', ...(work.some((w) => w.run) ? ["Each factory run's own branch (it holds the PR)"] : [])],
    blockers,
    checks: [
      ...(dirty.length ? [{ id: 'discard', required: true, label: <>Discard uncommitted work: {dirty.map(([t, l]) => `${l} in ${t.branch}`).join('; ')}</> }] : []),
      ...(branches.length ? [{ id: 'branch', initial: column === 'done', label: <>Also delete the local {branches.length === 1 ? 'branch' : 'branches'} {branches.slice(0, 3).map((b, n) => <span key={b}>{n ? ', ' : ''}{code(b)}</span>)}{branches.length > 3 ? ` and ${branches.length - 3} more` : ''}</> }] : [])
    ],
    confirmLabel: `Clear ${plural(cards.length, 'card')}`,
    cancelLabel: 'Keep them',
    danger: true
  })
  if (!ok) return
  const failed: string[] = []
  const removed = new Set<string>()
  for (const w of work) {
    try {
      if (w.run) await removeRun(w.run.id, { worktrees: true, discard: !!ok.discard })
      for (const m of w.missions) {
        const wt = m.worktree && !removed.has(m.worktree.path) && there.some((t) => samePath(t.path, m.worktree!.path))
        // a worktree already gone needs no removing (git prunes it), only the mission leaves the list
        await removeMission(m.id, { removeWorktree: !!wt, deleteBranch: !!wt && !!ok.branch, discard: !!ok.discard })
        if (m.worktree) removed.add(m.worktree.path)
      }
      removeItem(w.card.id)
    } catch (e) {
      failed.push(`#${w.card.key}: ${errText(e)}`)
    }
  }
  if (failed.length) await showNotice(`${plural(failed.length, 'card')} stayed on the board`, failed.join('\n'))
}

/** Why a mission can't be deleted with the others right now, or null. Idle at its prompt doesn't count: its session is ended. */
function missionBusy(m: Mission): string | null {
  if ((m.status === 'working' || m.status === 'starting') && missions.get().panels[m.id]) return 'is still working'
  const run = m.factory && factory.get().runs.find((r) => r.id === m.factory!.run)
  if (run && (run.status === 'running' || run.status === 'paused')) return `belongs to a factory run that is ${run.status}`
  const loop = m.repeat && automations.get().list.find((a) => a.id === m.repeat!.loop)
  if (loop?.repeat && loop.repeat.state !== 'finished') return 'belongs to a repeat that has not finished'
  return null
}

/** Why a worktree can't go although no mission is busy in it: a run, an eval or someone's terminal. */
function worktreeHeld(w: WorktreeInfo): string | null {
  const runs = factory.get().runs.map((r) => ({ id: r.id, intent: r.intent, status: r.status, worktrees: runWorktrees(r) }))
  const user = worktreeUsers(w.path, false, { missions: [], runs, evals: evals.get().runs }).find((u) => u.live)
  if (user) return `has a worktree in use by a ${user.kind === 'run' ? 'factory run' : user.kind}`
  const own = Object.values(missions.get().panels)
  return runningTerminalsIn(w.path).some((t) => !own.includes(t)) ? 'has a terminal still running in its worktree' : null
}

/**
 * Delete every mission on the board at once, with their worktrees. Whatever is still at work stays, and so does a
 * mission with uncommitted files unless "discard" is ticked: one of those must not stand in the way of the rest.
 */
export async function clearMissionsFlow(shown: Mission[], where: string): Promise<void> {
  const plan = planCleanup(shown, missions.get().list, missionBusy, worktreeHeld)
  const onBoard = new Set(shown.map((m) => m.id))
  const count = (ms: Mission[]): number => ms.filter((m) => onBoard.has(m.id)).length
  const going = plan.remove.flatMap((g) => g.missions)
  const trees = plan.remove.flatMap((g) => g.worktrees)
  // one call for all of them; a worktree whose status can't be read is left to git, which refuses when it isn't clean
  const status = trees.length ? await window.api.git.worktreeStatuses(trees).catch((): Record<string, WorktreeStatus> => ({})) : {}
  const there = trees.filter((t) => status[t.path]?.exists !== false)
  const loss = new Map(trees.flatMap((t) => {
    const l = status[t.path] && lossText(status[t.path])
    return l ? [[t.path, l] as const] : []
  }))
  const isDirty = (g: { worktrees: WorktreeInfo[] }): boolean => g.worktrees.some((t) => loss.has(t.path))
  const dirtyCount = count(plan.remove.filter(isDirty).flatMap((g) => g.missions))
  const unmerged = there.reduce((n, t) => n + (status[t.path]?.unmerged ? 1 : 0), 0)
  const idle = going.filter((m) => isLive(m.status) && missions.get().panels[m.id]).length
  const cards = board.get().items.filter((i) => i.column !== 'done' && i.started?.type === 'mission' && going.some((m) => m.id === i.started!.id))
  const n = count(going)
  const some = <T,>(list: T[], show: (x: T) => React.ReactNode, max = 4): React.ReactNode => (
    <>{list.slice(0, max).map((x, k) => <span key={k}>{k ? ', ' : ''}{show(x)}</span>)}{list.length > max ? ` and ${list.length - max} more` : ''}</>
  )
  const ok = await confirmAction({
    title: 'Delete all missions?',
    message: `${plural(n, 'mission')} in ${where} ${n === 1 ? 'is' : 'are'} deleted. This can't be undone.`,
    removes: n
      ? [
          `${plural(n, 'mission')} from the list, with ${n === 1 ? 'its' : 'their'} history and reports`,
          ...(there.length ? [<>{plural(there.length, 'worktree folder')}: {some(there, (t) => code(t.path))}</>] : []),
          ...(idle ? [`${plural(idle, 'agent session')} waiting for you: ${idle === 1 ? 'it is' : 'they are'} ended`] : [])
        ]
      : [],
    keeps: [
      ...(plan.keep.length ? [<>{plural(plan.keep.length, 'mission')}: {some(plan.keep, (k) => `“${k.mission.title}” ${k.why}`)}</>] : []),
      ...(there.length ? ['The branches with their commits, unless you tick below'] : []),
      ...(cards.length ? [`${plural(cards.length, 'board card')} (${cards.map((i) => `#${i.key}`).join(', ')}), no longer following ${cards.length === 1 ? 'its' : 'their'} mission`] : []),
      'Your main checkout, pull requests, factory runs and missions saved for later'
    ],
    blockers: n ? [] : ['None of these missions can be deleted right now. Stop what is still running first.'],
    checks: [
      ...(loss.size
        ? [{
            id: 'discard',
            // with nothing else to delete, confirming without it would do nothing
            required: dirtyCount === n,
            label: <>Discard uncommitted work: {some(there.filter((t) => loss.has(t.path)), (t) => `${loss.get(t.path)} in ${t.branch}`)}{dirtyCount === n ? '' : `. Unticked, ${dirtyCount === 1 ? 'that mission stays' : `those ${dirtyCount} missions stay`}`}</>
          }]
        : []),
      ...(there.length ? [{ id: 'branch', label: <>Also delete the local {there.length === 1 ? 'branch' : 'branches'} {some(there, (t) => code(t.branch), 3)}{unmerged ? ` (${unmerged} with commits not in ${unmerged === 1 ? 'its' : 'their'} base)` : ''}</> }] : [])
    ],
    confirmLabel: 'Delete missions',
    cancelLabel: 'Keep them',
    danger: true
  })
  if (!ok) return
  const failed: string[] = []
  let deleted = 0
  for (const g of plan.remove) {
    if (isDirty(g) && !ok.discard) continue
    // the dialog may have been open a while, and the removals before this one take time: look again
    const now = planCleanup(g.missions, missions.get().list, missionBusy, worktreeHeld)
    if (now.keep.length) {
      failed.push(...now.keep.filter((k) => onBoard.has(k.mission.id)).map((k) => `“${k.mission.title}” ${k.why}`))
      continue
    }
    try {
      for (const t of g.worktrees) {
        const exists = status[t.path]?.exists !== false
        // --force only where the dialog named what is lost
        await removeWorktree(t, { deleteBranch: exists && !!ok.branch, discard: !!ok.discard && loss.has(t.path) })
      }
      for (const m of g.missions) await removeMission(m.id, { removeWorktree: false, deleteBranch: false })
      deleted += count(g.missions)
    } catch (e) {
      failed.push(`“${g.missions.find((m) => onBoard.has(m.id))!.title}”: ${errText(e)}`)
    }
  }
  if (deleted) toast(`Deleted ${plural(deleted, 'mission')}`)
  if (failed.length) await showNotice('Some missions were not deleted', <ul>{failed.map((f, k) => <li key={k}>{f}</li>)}</ul>)
}

export { errText, showNotice }
