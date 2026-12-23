import { describe, expect, it } from 'vitest'
import { planCleanup, type CleanupMission } from '../src/shared/missionCleanup'

const wt = (name: string) => ({ path: `/w/${name}`, branch: name, base: 'main', repo: '/repo' })
const m = (id: string, extra: Partial<CleanupMission> = {}): CleanupMission => ({ id, title: id, cwd: extra.worktree?.path ?? '/repo', ...extra })
const none = (): null => null
const busyIds = (...ids: string[]) => (x: CleanupMission) => (ids.includes(x.id) ? 'is still working' : null)
const removed = (p: ReturnType<typeof planCleanup>): string[] => p.remove.flatMap((g) => g.missions.map((x) => x.id)).sort()

describe('planCleanup', () => {
  it('removes everything idle, in place or in a worktree', () => {
    const list = [m('a'), m('b', { worktree: wt('b') })]
    const p = planCleanup(list, list, none, none)
    expect(removed(p)).toEqual(['a', 'b'])
    expect(p.remove.flatMap((g) => g.worktrees.map((t) => t.path))).toEqual(['/w/b'])
    expect(p.keep).toEqual([])
  })

  it('a busy mission stays alone: others in the same main checkout go', () => {
    const list = [m('a'), m('b'), m('c', { worktree: wt('c') })]
    const p = planCleanup(list, list, busyIds('a'), none)
    expect(removed(p)).toEqual(['b', 'c'])
    expect(p.keep).toEqual([{ mission: list[0], why: 'is still working' }])
  })

  it('keeps a worktree a follow-up is busy in, though the follow-up only records its folder', () => {
    const list = [m('a', { worktree: wt('a') }), m('next', { cwd: '/w/a/packages/app' }), m('ab', { worktree: wt('ab') })]
    const p = planCleanup(list, list, busyIds('next'), none)
    expect(removed(p)).toEqual(['ab'])
    expect(p.keep.map((k) => k.why)).toEqual(['works with “next”, which is still working', 'is still working'])
  })

  it('lists a shared worktree once', () => {
    const list = [m('a', { worktree: wt('a') }), m('b', { worktree: wt('a') })]
    expect(planCleanup(list, list, none, none).remove).toEqual([{ missions: list, worktrees: [wt('a')] }])
  })

  it("takes a Lead's workers and a mission's helpers along, and keeps the Lead while a worker works", () => {
    const lead = m('lead', { worktree: wt('lead') })
    const worker = m('worker', { worktree: wt('worker'), delegate: { lead: 'lead' } })
    const helper = m('helper', { explains: { mission: 'lead' } })
    const all = [lead, worker, helper]
    const p = planCleanup([lead], all, none, none)
    expect(removed(p)).toEqual(['helper', 'lead', 'worker'])
    expect(p.remove[0].worktrees).toHaveLength(2)
    const q = planCleanup([lead], all, busyIds('worker'), none)
    expect(q.remove).toEqual([])
    expect(q.keep.map((k) => k.mission.id)).toEqual(['lead'])
  })

  it('leaves eval attempts, spec helpers and missions that are not shown alone', () => {
    const mine = m('a')
    const all = [mine, m('ev', { eval: { run: 'r', attempt: 'x' } }), m('spec', { explains: { mission: 'spec:x.md' } }), m('elsewhere', { cwd: '/other' })]
    expect(removed(planCleanup([mine], all, none, none))).toEqual(['a'])
  })

  it('keeps a worktree that a mission of another project or something else uses', () => {
    const a = m('a', { worktree: wt('a') })
    const other = m('other', { cwd: '/w/a/sub' })
    expect(planCleanup([a], [a, other], none, none).keep[0].why).toContain('is in another project')
    expect(planCleanup([a], [a], none, () => 'has a terminal still running in its worktree')).toEqual({ remove: [], keep: [{ mission: a, why: 'has a terminal still running in its worktree' }] })
  })
})
