import { describe, expect, it } from 'vitest'
import { briefTip, suggestedChecks, toggleLine } from '@shared/briefTips'

const tip = (brief: string, o: Partial<Parameters<typeof briefTip>[0]> = {}): string | undefined => briefTip({ brief, criteria: '', kind: 'build', readOnly: false, ...o })?.id

describe('briefTip', () => {
  it('asks for a way to check the work, until there is one', () => {
    expect(tip('Add pagination to src/users.ts')).toBe('check')
    expect(tip('Add pagination to src/users.ts', { criteria: 'npm test passes' })).toBeUndefined()
    expect(tip('Add pagination to src/users.ts and cover it with tests')).toBeUndefined()
  })
  it('asks where to start when a short brief names nothing', () => {
    expect(tip('Make the login page faster', { criteria: 'npm test passes' })).toBe('where')
    expect(tip('Find out why checkout is slow', { readOnly: true, kind: 'research' })).toBe('where')
  })
  it('notices several jobs in one', () => {
    expect(tip('- a one\n- b two\n- c three\n- d four\n- e five')).toBe('split')
  })
  it('says nothing too early, or for kinds that take any brief', () => {
    expect(tip('Fix it')).toBeUndefined()
    expect(tip('Add pagination to the users list', { kind: 'freeform' })).toBeUndefined()
  })
})

describe('suggestedChecks', () => {
  it("offers the root's own checks, not a subfolder's or other scripts", () => {
    const d = (name: string, cwd = '/p'): { name: string; command: string; cwd: string } => ({ name, command: `npm run ${name}`, cwd })
    expect(suggestedChecks([d('dev'), d('lint', '/p/web'), d('typecheck'), d('test')], '/p')).toEqual(['npm run test passes', 'npm run typecheck passes'])
  })
})

describe('toggleLine', () => {
  it('adds a line and takes the same one out', () => {
    expect(toggleLine('', 'x passes')).toBe('x passes')
    expect(toggleLine('a\n', 'x passes')).toBe('a\nx passes')
    expect(toggleLine('a\nx passes', 'x passes')).toBe('a')
  })
})
