import { describe, expect, it } from 'vitest'
import { defaultBoardSettings, nextPickups, type BoardItem } from '@shared/board'
import { DEFAULT_TRACKER_LABELS as L, issueStatus, mergeIssues, offBoardRefs, parseBlockedBy, personMoved, statusOf, trackerLabels, trackerWrites } from '@shared/tracker'
import type { GhIssue } from '@shared/types'

let n = 0
const item = (patch: Partial<BoardItem> = {}): BoardItem => {
  n++
  return { id: `i${n}`, root: '/p', key: n, title: `Item ${n}`, body: '', column: 'ready', labels: [], priority: 'normal', createdAt: n, updatedAt: n, order: n, ...patch }
}
const issue = (number: number, labels: string[], body = ''): GhIssue => ({ number, title: `Issue ${number}`, body, url: `https://github.com/a/b/issues/${number}`, labels })
const tracked = (number: number, column: BoardItem['column'], label: BoardItem['tracked'] extends infer T ? T extends { label: infer S } ? S : never : never, patch: Partial<BoardItem> = {}): BoardItem =>
  item({ column, issue: { number, url: `https://github.com/a/b/issues/${number}` }, tracked: { label }, title: `Issue ${number}`, body: `https://github.com/a/b/issues/${number}`, ...patch })

describe('labels', () => {
  it('reads the status from the labels; the app’s work wins over a person’s second label', () => {
    expect(issueStatus(['bug', 'agent:ready'], L)).toBe('ready')
    expect(issueStatus(['Agent:Ready', 'agent:working'], L)).toBe('working')
    expect(issueStatus(['bug'], L)).toBeNull()
  })
  it('renamed labels replace the defaults, blanks keep them', () => {
    const m = trackerLabels({ labels: { ready: 'go', review: ' ' } })
    expect(m.ready).toBe('go')
    expect(m.review).toBe('agent:review')
  })
  it('Done has no label', () => {
    expect(statusOf('progress')).toBe('working')
    expect(statusOf('backlog')).toBe('blocked')
    expect(statusOf('done')).toBeNull()
  })
})

describe('parseBlockedBy', () => {
  it('reads Blocked by and Depends on lines, in any case and markdown', () => {
    expect(parseBlockedBy('Do it.\n\nBlocked by: #12, #14\n**Depends on:** #3')).toEqual([12, 14, 3])
    expect(parseBlockedBy('blocked by #9')).toEqual([])
    expect(parseBlockedBy('See #4 first')).toEqual([])
  })
})

describe('mergeIssues', () => {
  it('a new issue becomes a card in its label’s column, without the status label', () => {
    const r = mergeIssues([], '/p', [issue(5, ['agent:ready', 'bug'])], L, [], 100)
    expect(r.changed).toBe(true)
    expect(r.items[0]).toMatchObject({ column: 'ready', labels: ['bug'], issue: { number: 5 }, tracked: { label: 'ready' } })
  })
  it('a person’s label change moves the card between Proposed, Agent ready and Blocked', () => {
    const c = tracked(5, 'proposed', 'proposed')
    const r = mergeIssues([c], '/p', [issue(5, ['agent:ready'])], L, [], 100)
    expect(r.items[0]).toMatchObject({ column: 'ready', tracked: { label: 'ready' } })
  })
  it('never moves a card whose work is going, and never follows the app’s own labels into the work columns', () => {
    const busy = tracked(5, 'progress', 'working', { started: { type: 'mission', id: 'm', at: 1 }, state: 'working' })
    expect(mergeIssues([busy], '/p', [issue(5, ['agent:ready'])], L, [], 100).items[0].column).toBe('progress')
    const ready = tracked(6, 'ready', 'ready')
    expect(mergeIssues([ready], '/p', [issue(6, ['agent:working'])], L, [], 100).items[0].column).toBe('ready')
  })
  it('a label it already knew changes nothing (its own write not yet echoed is not a person’s move)', () => {
    const c = tracked(5, 'progress', 'ready', { started: { type: 'run', id: 'r', at: 1 }, state: 'finished' })
    const same = tracked(7, 'backlog', 'ready')
    // the app moved #7 to Backlog and its write is pending: GitHub still says ready, as last seen, so it stays
    const r = mergeIssues([c, same], '/p', [issue(5, ['agent:ready']), issue(7, ['agent:ready'])], L, [], 100)
    expect(r.items.map((i) => i.column)).toEqual(['progress', 'backlog'])
  })
  it('follows the issue’s edits', () => {
    const c = tracked(5, 'ready', 'ready')
    const r = mergeIssues([c], '/p', [{ ...issue(5, ['agent:ready', 'P1']), title: 'Renamed' }], L, [], 100)
    expect(r.items[0]).toMatchObject({ title: 'Renamed', priority: 'high', updatedAt: 100 })
  })
  it('Blocked by lines become card numbers, or waits on open issues off the board', () => {
    const a = tracked(5, 'ready', 'ready', { key: 1 })
    const r = mergeIssues([a], '/p', [issue(5, ['agent:ready']), issue(6, ['agent:ready'], 'Blocked by: #5, #40, #41')], L, [40], 100)
    const b = r.items.find((i) => i.issue?.number === 6)!
    expect(b.blockedBy).toEqual([1])
    expect(b.waitsOn).toEqual([40])
    // so pick-up starts only #5
    expect(nextPickups(r.items, { ...defaultBoardSettings('/p'), pickup: true, parallel: 4 }).map((i) => i.issue?.number)).toEqual([5])
  })
  it('an issue gone from the list leaves the board, unless work started on it', () => {
    const idle = tracked(5, 'ready', 'ready')
    const worked = tracked(6, 'review', 'review', { started: { type: 'run', id: 'r', at: 1 }, state: 'finished' })
    const local = item({ column: 'ready' })
    const imported = item({ column: 'ready', issue: { number: 8, url: 'u' } })
    const r = mergeIssues([idle, worked, local, imported], '/p', [], L, [], 100)
    expect(r.items.map((i) => i.id)).toEqual([worked.id, local.id, imported.id])
  })
  it('only touches its own project', () => {
    const other = tracked(5, 'ready', 'ready', { root: '/q' })
    const r = mergeIssues([other], '/p', [issue(5, ['agent:proposed'])], L, [], 100)
    expect(r.items).toHaveLength(2)
    expect(r.items[0]).toBe(other)
  })
})

describe('offBoardRefs', () => {
  it('lists blockers that are neither listed nor on the board', () => {
    const on = tracked(3, 'done', null)
    expect(offBoardRefs([on], '/p', [issue(5, ['agent:ready'], 'Blocked by: #3, #4, #5'), issue(4, ['agent:ready'])], )).toEqual([])
    expect(offBoardRefs([], '/p', [issue(5, ['agent:ready'], 'Blocked by: #9')])).toEqual([9])
  })
})

describe('trackerWrites', () => {
  it('writes the column’s label and takes the other status labels off', () => {
    const w = trackerWrites([tracked(5, 'progress', 'ready')], '/p', L)
    expect(w).toEqual([{ id: expect.any(String), issue: 5, status: 'working', add: 'agent:working', remove: ['agent:proposed', 'agent:ready', 'agent:review', 'agent:blocked'] }])
  })
  it('never writes the ready label on its own; only right after a person’s move', () => {
    const c = tracked(5, 'ready', 'proposed')
    expect(trackerWrites([c], '/p', L)).toEqual([])
    expect(trackerWrites([personMoved(c, 'ready')], '/p', L)[0]).toMatchObject({ status: 'ready', add: 'agent:ready' })
    // a move anywhere else takes that permission away
    expect(personMoved(personMoved(c, 'ready'), 'backlog').tracked?.ready).toBeUndefined()
  })
  it('nothing for Done, nothing once GitHub agrees, nothing for untracked cards', () => {
    expect(trackerWrites([tracked(5, 'done', 'review'), tracked(6, 'review', 'review'), item({ column: 'progress', issue: { number: 7, url: 'u' } })], '/p', L)).toEqual([])
  })
  it('comments the PR once, and the reason a card couldn’t start once', () => {
    const rev = tracked(5, 'review', 'review', { pr: { number: 21, state: 'OPEN' } })
    expect(trackerWrites([rev], '/p', L)[0]).toMatchObject({ comment: expect.stringContaining('#21'), commented: { pr: 21 } })
    expect(trackerWrites([{ ...rev, tracked: { label: 'review', commented: { pr: 21 } } }], '/p', L)).toEqual([])
    const blocked = tracked(6, 'backlog', 'working', { note: 'fetch failed' })
    expect(trackerWrites([blocked], '/p', L)[0]).toMatchObject({ status: 'blocked', comment: expect.stringContaining('fetch failed') })
  })
})
