import { describe, expect, it } from 'vitest'
import { groupSessions, projectOf, REMOTE_GROUP, stepSession, type SessionInput } from '@shared/sessions'
import { missionSignal, processSignal } from '@shared/status'

const s = (id: string, kind: SessionInput['kind'], folder?: string, extra: Partial<SessionInput> = {}): SessionInput => ({ id, kind, folder, signal: processSignal(undefined), ...extra })

describe('projectOf', () => {
  it('finds the deepest known project, and never one that only shares a prefix', () => {
    expect(projectOf('/w/app/web/src', ['/w/app', '/w/app/web'])).toBe('/w/app/web')
    expect(projectOf('/w/app-two', ['/w/app'])).toBe('/w/app-two')
    expect(projectOf('C:\\w\\app\\src', ['C:\\w\\app'])).toBe('C:\\w\\app')
  })
})

describe('groupSessions', () => {
  it('numbers rows from the top, agents before shells, workers under their lead', () => {
    const groups = groupSessions(
      [
        s('sh', 'shell', '/a/src'),
        s('other', 'shell', '/b'),
        s('lead', 'agent', '/a', { signal: missionSignal('working') }),
        s('worker', 'agent', '/a', { parent: 'lead', signal: missionSignal('needs-input') }),
        s('ssh', 'remote')
      ],
      ['/a', '/b']
    )
    expect(groups.map((g) => [g.key, g.rows.map((r) => `${r.n}${r.child ? '>' : ' '}${r.id}`)])).toEqual([
      ['/a', ['1 lead', '2>worker', '3 sh']],
      ['/b', ['4 other']],
      [REMOTE_GROUP, ['5 ssh']]
    ])
    expect(groups[0].tone).toBe('attention')
  })

  it('keeps a worker whose lead is closed', () => {
    expect(groupSessions([s('w', 'agent', '/a', { parent: 'gone' })], ['/a'])[0].rows).toHaveLength(1)
  })
})

describe('stepSession', () => {
  it('goes round, and starts at an end when no session is active', () => {
    expect(stepSession(['a', 'b'], 'b', 1)).toBe('a')
    expect(stepSession(['a', 'b'], 'a', -1)).toBe('b')
    expect(stepSession(['a', 'b'], 'settings', 1)).toBe('a')
    expect(stepSession([], null, 1)).toBeUndefined()
  })
})
