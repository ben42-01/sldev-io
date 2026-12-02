import { describe, expect, it } from 'vitest'
import { fuzzyMatches, fuzzyScore, itemScore, pushRecent, withRecentFirst } from '../src/renderer/src/lib/fuzzy'

describe('fuzzyMatches', () => {
  it('marks the query as one run when the text contains it', () => {
    expect(fuzzyMatches('term', 'Split terminal right')).toEqual([6, 7, 8, 9])
    expect(fuzzyMatches('TERM', 'Split terminal right')).toEqual([6, 7, 8, 9])
  })
  it('falls back to the scattered letters fuzzyScore matched', () => {
    expect(fuzzyMatches('ntm', 'New terminal')).toEqual([0, 4, 7])
    expect(fuzzyScore('ntm', 'New terminal')).toBeGreaterThan(0)
  })
  it('ignores spaces in the query, so each word is marked', () => {
    expect(fuzzyMatches('new term', 'New terminal')).toEqual([0, 1, 2, 4, 5, 6, 7])
  })
  it('is null when fuzzyScore does not match either', () => {
    expect(fuzzyMatches('xyz', 'New terminal')).toBeNull()
    expect(fuzzyScore('xyz', 'New terminal')).toBe(-1)
  })
})

describe('recent picks', () => {
  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  it('moves recent items to the top, most recent first, and keeps the rest in order', () => {
    expect(withRecentFirst(items, ['c', 'a']).map((i) => i.id)).toEqual(['c', 'a', 'b', 'd'])
  })
  it('ignores recents that are not in the list', () => {
    expect(withRecentFirst(items, ['gone']).map((i) => i.id)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('pushRecent puts the pick first, without duplicates, capped', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b'])
  })
})

describe('itemScore', () => {
  const rank = (q: string, items: { category?: string; label: string }[]): string[] =>
    items.map((it) => ({ it, s: itemScore(q, it) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.it.label)
  it('puts the command named by the words typed first, even when another one is shorter', () => {
    const items = [{ category: 'Git', label: 'Review a pull request…' }, { category: 'Git', label: 'Pull (fast-forward only)' }]
    expect(rank('git pull', items)[0]).toBe('Pull (fast-forward only)')
    expect(rank('pull', items)[0]).toBe('Pull (fast-forward only)')
    expect(rank('review', items)).toEqual(['Review a pull request…'])
  })
  it('is -1 when the letters are not there', () => {
    expect(itemScore('zzz', { label: 'Pull' })).toBe(-1)
  })
})
