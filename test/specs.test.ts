import { describe, expect, it } from 'vitest'
import { applyPart, findSection, headingAnchor, newSpecText, parseSpec, parseSpecLine, parseSplit, specLine, specParts, specPointer, specSections, specSlug, specTitle, splitAfter, splitIssueBody, withMeta } from '../src/shared/specs'

const SPEC = `---
status: review
issues: [12, 14]
owner: ben
---

# Docker workspaces

Run a project's processes in a container.

## Goal

Agents run inside the container.

## Open questions

1. Which image?

### Details

More.

## Phases

- D1
`

describe('spec front matter', () => {
  it('reads status, issues and owner, and the body after it', () => {
    const s = parseSpec(SPEC)
    expect(s.meta).toEqual({ status: 'review', issues: [12, 14], cards: [], owner: 'ben' })
    expect(s.body.startsWith('\n# Docker workspaces')).toBe(true)
  })

  it('reads a file without front matter, or with broken YAML, as a draft', () => {
    expect(parseSpec('# Hi\n').meta.status).toBe('draft')
    expect(parseSpec('---\nstatus: [oops\n---\n# Hi\n').meta.status).toBe('draft')
    expect(parseSpec('---\nstatus: shipped\n---\n').meta.status).toBe('draft')
  })

  it('changes only the keys it is given and keeps the body and unknown keys', () => {
    const t = withMeta(SPEC.replace('owner: ben', 'owner: ben\ntags: x'), { status: 'building', issues: [12, 14, 15] })
    const s = parseSpec(t)
    expect(s.meta.status).toBe('building')
    expect(s.meta.issues).toEqual([12, 14, 15])
    expect(t).toContain('issues: [12, 14, 15]')
    expect(t).toContain('tags: x')
    expect(s.body.trimStart()).toBe(parseSpec(SPEC).body.trimStart())
  })

  it('leaves a file with broken front matter untouched', () => {
    const bad = '---\nstatus: [oops\n---\n# Hi\n'
    expect(withMeta(bad, { status: 'agreed' })).toBe(bad)
  })

  it('adds front matter to a file that has none, and drops empty lists', () => {
    const t = withMeta('# Hi\n\nText\n', { status: 'agreed', issues: [] })
    expect(t).toBe('---\nstatus: agreed\n---\n\n# Hi\n\nText\n')
  })

  it('makes a new spec with the suggested headings', () => {
    const t = newSpecText('Docker workspaces', 'Containers for projects.')
    expect(parseSpec(t).meta.status).toBe('draft')
    expect(specTitle(t, 'x.md')).toBe('Docker workspaces')
    expect(specSections(t).map((s) => s.heading)).toEqual(['Docker workspaces', 'Goal', 'Model', 'Decisions', 'Phases', 'Testing', 'Risks', 'Open questions'])
  })

  it('slugs titles and falls back to the file name for a title', () => {
    expect(specSlug('Docker workspaces!')).toBe('docker-workspaces')
    expect(specSlug('???')).toBe('spec')
    expect(specTitle('no heading', '/a/b/docker-work.md')).toBe('docker work')
  })
})

describe('spec sections', () => {
  it('splits at # and ## headings, keeping ### inside its parent, with file line numbers', () => {
    const s = specSections(SPEC)
    expect(s.map((x) => [x.heading, x.line])).toEqual([
      ['Docker workspaces', 7],
      ['Goal', 11],
      ['Open questions', 15],
      ['Phases', 23]
    ])
    expect(s[2].text).toContain('### Details')
  })

  it('ignores headings in code fences and numbers repeated anchors', () => {
    const s = specSections('## A\n\n```\n## not a heading\n```\n\n## A\n')
    expect(s.map((x) => x.anchor)).toEqual(['a', 'a-1'])
  })

  it('makes GitHub anchors and finds a section by anchor or heading', () => {
    expect(headingAnchor('Open questions (2)')).toBe('open-questions-2')
    expect(headingAnchor('`sldev_wait` & friends')).toBe('sldev_wait--friends')
    expect(findSection(SPEC, '#open-questions')?.line).toBe(15)
    expect(findSection(SPEC, 'Open questions')?.line).toBe(15)
    expect(findSection(SPEC, 'nope')).toBeUndefined()
  })
})

describe('taking an agent version in part by part', () => {
  const mine = '---\nstatus: draft\n---\n\n# T\n\nIntro\n\n## Goal\n\nOld goal\n\n## Risks\n\nSome\n'
  const theirs = '---\nstatus: review\n---\n\n# T\n\nIntro\n\n## Goal\n\nNew goal\n\n## Model\n\nHow\n'

  it('lists changed, added and removed sections, never the front matter', () => {
    expect(specParts(mine, theirs).map((p) => [p.heading, p.kind])).toEqual([
      ['Goal', 'changed'],
      ['Model', 'added'],
      ['Risks', 'removed']
    ])
  })

  it('applies one part to the current text and keeps what the person typed elsewhere', () => {
    const parts = specParts(mine, theirs)
    const typed = mine.replace('Some', 'Some, and more typed meanwhile')
    let t = applyPart(typed, parts[0], theirs).text
    expect(t).toContain('New goal')
    expect(t).toContain('more typed meanwhile')
    expect(t.startsWith('---\nstatus: draft\n---')).toBe(true)
    t = applyPart(t, parts[1], theirs).text
    expect(specSections(t).map((s) => s.heading)).toEqual(['T', 'Goal', 'Model', 'Risks'])
    t = applyPart(t, parts[2], theirs).text
    expect(specSections(t).map((s) => s.heading)).toEqual(['T', 'Goal', 'Model'])
  })

  it('does not apply a part whose section the person renamed meanwhile', () => {
    const [goal] = specParts(mine, theirs)
    const r = applyPart(mine.replace('## Goal', '## Aim'), goal, theirs)
    expect(r.applied).toBe(false)
  })
})

describe('split into issues', () => {
  it('reads items with their section from a JSON file or a fenced block', () => {
    const json = JSON.stringify([
      { title: 'Add the image setting', details: 'd', labels: ['feature'], section: '## Phases' },
      { title: 'Run agents in the container', after: ['Add the image setting'] },
      { details: 'no title' }
    ])
    expect(parseSplit(json).map((i) => [i.title, i.section ?? null])).toEqual([
      ['Add the image setting', 'Phases'],
      ['Run agents in the container', null]
    ])
    expect(parseSplit(`Here:\n\`\`\`json\n${json}\n\`\`\``)).toHaveLength(2)
    expect(parseSplit('nothing')).toEqual([])
  })

  it('orders by earlier items only, by title or position', () => {
    const items = parseSplit(JSON.stringify([{ title: 'A' }, { title: 'B', after: ['a'] }, { title: 'C', after: [1, 2, 'C', 'later'] }, { title: 'later' }]))
    const created = [21, 22, undefined, 24]
    expect(splitAfter(items, 1, created)).toEqual([21])
    expect(splitAfter(items, 2, created)).toEqual([21, 22])
  })

  it('writes the issue body with its order and spec line, which reads back', () => {
    const body = splitIssueBody({ title: 'X', details: 'Do it.', labels: [], priority: 'normal', section: 'Open questions' }, '.sldev/specs/docker.md', [21, 22])
    expect(body).toBe('Do it.\n\nBlocked by: #21, #22\n\nSpec: .sldev/specs/docker.md#open-questions')
    expect(parseSpecLine(body)).toEqual({ rel: '.sldev/specs/docker.md', anchor: 'open-questions' })
    expect(parseSpecLine(specLine('.sldev/specs/docker.md'))).toEqual({ rel: '.sldev/specs/docker.md' })
    expect(parseSpecLine('Spec: ../etc/passwd.md')).toBeNull()
    expect(parseSpecLine('Spec: .sldev/specs/../../x.md')).toBeNull()
  })

  it('points a brief at the section by path and line, never pasting it', () => {
    const section = findSection(SPEC, 'open-questions')
    const line = specPointer({ path: '/repo/.sldev/specs/docker.md', section })
    expect(line).toContain('"Open questions" of /repo/.sldev/specs/docker.md (line 15)')
    expect(line).not.toContain('Which image')
  })
})
