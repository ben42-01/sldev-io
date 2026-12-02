import { describe, expect, it } from 'vitest'
import { cleanError, errorLine, ErrorLog, logEntries, logTail } from '../src/shared/errorLog'

describe('cleanError', () => {
  it('drops Electron’s wrapping and shortens the home folder', () => {
    const e = new Error("Error invoking remote method 'git:prWorktree': Error: fatal: could not open /home/ann/code/x")
    expect(cleanError(e, '/home/ann')).toBe('fatal: could not open ~/code/x')
  })
  it('masks secrets and cuts long text', () => {
    expect(cleanError('token=ghp_abcdefghijklmnopqrstuvwxyz0123456789')).not.toContain('ghp_abcdef')
    expect(cleanError('x'.repeat(1000)).length).toBeLessThanOrEqual(401)
  })
  it('keeps a few lines and says something for an empty error', () => {
    expect(cleanError(new Error('a\n\nb\nc\nd\ne\nf\ng')).split('\n')).toHaveLength(6)
    expect(cleanError('')).toBe('unknown error')
  })
})

describe('ErrorLog', () => {
  it('counts a repeat instead of adding it, and keeps the last few', () => {
    const log = new ErrorLog(2)
    expect(log.add({ at: 0, source: 'ipc', where: 'git:x', message: 'boom' })).not.toBeNull()
    expect(log.add({ at: 1, source: 'ipc', where: 'git:x', message: 'boom' })).toBeNull()
    expect(log.list()[0].count).toBe(2)
    log.add({ at: 2, source: 'ipc', where: 'git:y', message: 'a' })
    log.add({ at: 3, source: 'main', where: 'unhandledRejection', message: 'b' })
    expect(log.list().map((e) => e.where)).toEqual(['git:y', 'unhandledRejection'])
  })
  it('writes one line per error, with later lines indented', () => {
    expect(errorLine({ at: 0, source: 'ipc', where: 'git:x', message: 'one\ntwo', count: 3 })).toBe('1970-01-01T00:00:00.000Z ipc git:x: one (×3)\n    two')
  })
})

describe('the log viewer', () => {
  const log = 'a 1\n    more of 1\nb 2\n\nc git:prWorktree\n  under c\n'
  it('groups indented lines under their entry, newest first', () => {
    expect(logEntries(log)).toEqual(['c git:prWorktree\n  under c', 'b 2', 'a 1\n    more of 1'])
  })
  it('filters whole entries, any case, also on their indented lines', () => {
    expect(logEntries(log, 'PRWORKTREE')).toEqual(['c git:prWorktree\n  under c'])
    expect(logEntries(log, 'more of')).toEqual(['a 1\n    more of 1'])
  })
  it('keeps the newest part of a long log, from a whole line', () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
    const t = logTail(long, 50)
    expect(t.endsWith('line 99')).toBe(true)
    expect(t.split('\n')[0]).toMatch(/^line \d+$/)
    expect(logTail('short', 50)).toBe('short')
  })
})
