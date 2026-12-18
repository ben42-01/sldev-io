import { describe, expect, it } from 'vitest'
import { checkSuggestion, closingPrompt, normTitle, parseClosing, specFinished, suggestionBody, suggestionDraft, suggestionFooter, suggestionSource, withoutFooter, SUGGEST_MAX } from '../src/shared/suggest'
import { parseBlockedBy } from '../src/shared/tracker'

describe('suggestionDraft', () => {
  it('needs a title, keeps its first line and reads blockedBy in any form', () => {
    expect(suggestionDraft({ title: '  ' })).toBeNull()
    expect(suggestionDraft({ title: 'Fix the flaky test\nmore', body: ' why ', blockedBy: ['#12', 14, '14', 'x', 0] })).toEqual({ title: 'Fix the flaky test', body: 'why', blockedBy: [12, 14] })
    expect(suggestionDraft({ title: 'A', details: 'from details', blockedBy: 3 })).toEqual({ title: 'A', body: 'from details', blockedBy: [3] })
  })
})

describe('checkSuggestion', () => {
  const s = suggestionDraft({ title: 'Guard against an empty token' })!
  it('refuses past the cap', () => {
    expect(checkSuggestion(s, { made: SUGGEST_MAX, open: [] })).toMatch(/already made 3 suggestions/)
    expect(checkSuggestion(s, { made: SUGGEST_MAX - 1, open: [] })).toBeNull()
  })
  it('refuses a title an open issue or card already has, ignoring case and punctuation', () => {
    expect(normTitle('Guard against an EMPTY token!')).toBe(normTitle('guard  against an empty token'))
    expect(checkSuggestion(s, { made: 0, open: [{ title: 'Guard against an empty token.', ref: '#7' }] })).toMatch(/^#7 already says this/)
    expect(checkSuggestion(s, { made: 0, open: [{ title: 'Guard against an empty password' }] })).toBeNull()
  })
})

describe('footer and source', () => {
  it('says which mission suggested it, and reads that back', () => {
    const src = { agent: 'claude', title: 'Fix "login"', mission: 'm-abc' }
    const body = suggestionBody({ title: 't', body: 'Why it matters.', blockedBy: [4] }, src, { blockedByLine: true })
    expect(body).toMatch(/^Why it matters\.\n\nBlocked by: #4\n\n---\n_Suggested by claude during mission "Fix "login"" \(sldev\)/)
    expect(parseBlockedBy(body)).toEqual([4])
    expect(suggestionSource(body)).toEqual({ agent: 'claude', title: 'Fix "login"', mission: 'm-abc' })
    expect(withoutFooter(body)).toBe('Why it matters.\n\nBlocked by: #4')
  })
  it('names a factory run and its stage', () => {
    const f = suggestionFooter({ agent: 'codex', title: 'Feature', run: 'r-1', stage: 'lessons', mission: 'm-2' })
    expect(f).toContain('in factory run "Feature" (stage lessons)')
    expect(suggestionSource(`x\n\n${f}`)).toEqual({ agent: 'codex', title: 'Feature', mission: 'm-2', run: 'r-1', stage: 'lessons' })
  })
  it('leaves out the Blocked by line for cards (their order is blockedBy) and reads nothing from other bodies', () => {
    expect(suggestionBody({ title: 't', body: '', blockedBy: [4] }, { agent: 'a', title: 'm' }, { blockedByLine: false })).not.toContain('Blocked by')
    expect(suggestionSource('Filed by claude during mission "x".')).toBeNull()
  })
})

describe('parseClosing', () => {
  it('reads lessons and suggestions from the file or a fenced block, capped', () => {
    const file = JSON.stringify({ lessons: ['Run tests with npm test', { note: 'Ports in .env', paths: ['src/a.ts'] }], suggestions: [{ title: 'One' }, { title: '' }, { title: 'Two', blockedBy: ['#3'] }, { title: 'Three' }, { title: 'Four' }] })
    const c = parseClosing(file)
    expect(c.lessons).toEqual([{ note: 'Run tests with npm test' }, { note: 'Ports in .env', paths: ['src/a.ts'] }])
    expect(c.suggestions.map((s) => s.title)).toEqual(['One', 'Two', 'Three'])
    expect(c.suggestions[1].blockedBy).toEqual([3])
    expect(parseClosing('Here:\n```json\n{"suggestions":[{"title":"X"}]}\n```').suggestions[0].title).toBe('X')
    expect(parseClosing('not json')).toEqual({ lessons: [], suggestions: [] })
    expect(parseClosing('[1,2]')).toEqual({ lessons: [], suggestions: [] })
  })
})

describe('closingPrompt', () => {
  it('points agents with the tools at sldev_remember and sldev_suggest_issue', () => {
    const p = closingPrompt({ tools: true, linked: true })
    expect(p).toContain('sldev_remember')
    expect(p).toContain('sldev_suggest_issue')
    expect(p).toContain('GitHub issue labelled proposed')
    expect(p).not.toContain('as JSON')
  })
  it('gives agents without them a file, and a spec file when the work came from a spec', () => {
    const p = closingPrompt({ tools: false, file: '/r/.sldev/runs/closing-1/closing.json', spec: { path: '/r/.sldev/specs/a.md', file: '/r/.sldev/runs/closing-1/spec.md' }, stage: true, linked: false })
    expect(p).not.toContain('sldev_suggest_issue')
    expect(p).toContain('/r/.sldev/runs/closing-1/closing.json as JSON')
    expect(p).toContain('board\'s Proposed column')
    expect(p).toContain('write the whole spec as it should now read to /r/.sldev/runs/closing-1/spec.md')
    expect(p).toMatch(/change no project files/)
  })
})

describe('specFinished', () => {
  const meta = { status: 'building', issues: [3, 4], cards: [] as number[] }
  it('offers done once no issue is open and no card is outside Done', () => {
    expect(specFinished(meta, { openIssues: [4], openCards: [] })).toBe(false)
    expect(specFinished(meta, { openIssues: [], openCards: [] })).toBe(true)
    expect(specFinished({ status: 'building', issues: [], cards: [1, 2] }, { openIssues: [], openCards: [2] })).toBe(false)
    expect(specFinished({ status: 'building', issues: [], cards: [1, 2] }, { openIssues: [], openCards: [5] })).toBe(true)
  })
  it('only for a building spec that was split', () => {
    expect(specFinished({ ...meta, status: 'agreed' }, { openIssues: [], openCards: [] })).toBe(false)
    expect(specFinished({ status: 'building', issues: [], cards: [] }, { openIssues: [], openCards: [] })).toBe(false)
  })
})
