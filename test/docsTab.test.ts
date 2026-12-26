import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { guideGroups, guides } from '@renderer/lib/guides'
import { docs } from '@website/content/docs'
import { docLink, minutes, searchDocs, textOf } from '@website/content/docsSearch'

/** in the app, so on the website too: it only leaves sections out */
const exists = (page: string, section?: string): boolean => {
  const d = guides.find((x) => x.id === page)
  return !!d && (!section || d.sections.some((s) => s.id === section))
}
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))

describe('docs search', () => {
  it('puts the guide named after the words first', () => {
    expect(searchDocs('telegram')[0].page.id).toBe('phone')
    expect(searchDocs('recipes')[0].page.id).toBe('recipes')
  })
  it('lists a section named after the words before one that mentions them', () => {
    expect(searchDocs('set up telegram')[0].sections[0].id).toBe('telegram')
  })
  it('wants every word, whatever the case', () => {
    expect(searchDocs('TELEGRAM zzzznothing')).toEqual([])
    expect(searchDocs('  ')).toEqual([])
    expect(searchDocs('NTFY').length).toBeGreaterThan(0)
  })
  it('shows a snippet around the first word', () => {
    const s = searchDocs('BotFather')[0].sections[0]
    expect(s.snippet).toContain('BotFather')
    expect(s.snippet.length).toBeLessThan(220)
  })
  it('reads text out of nested JSX', () => {
    expect(textOf(createElement('p', null, 'a ', createElement('b', null, 'b'), 3)).replace(/\s+/g, ' ')).toBe('a b 3')
    expect(minutes(docs[0])).toBeGreaterThan(0)
  })
})

describe('guides in the app', () => {
  it("leave out how to install it, which the website keeps", () => {
    const start = guides.find((d) => d.id === 'getting-started')!
    expect(docs.find((d) => d.id === 'getting-started')!.sections[0].id).toBe('install')
    expect(start.sections[0].id).toBe('tools')
    expect(start.summary).not.toMatch(/install/i)
    expect(guideGroups[0].blurb).not.toMatch(/install/i)
    expect(searchDocs('install.sh').map((h) => h.page.id)).toContain('getting-started')
    expect(searchDocs('install.sh', guides).map((h) => h.page.id)).not.toContain('getting-started')
  })
  it('are otherwise all there', () => {
    expect(guides.map((d) => d.id)).toEqual(docs.map((d) => d.id))
    expect(guideGroups.flatMap((g) => g.pages).every((p) => guides.includes(p))).toBe(true)
  })
})

describe('docs links', () => {
  it('tells guides from the rest of the site and the web', () => {
    expect(docLink('/docs/board#pickup')).toEqual({ kind: 'doc', page: 'board', section: 'pickup' })
    expect(docLink('/docs')).toEqual({ kind: 'doc', page: '', section: undefined })
    expect(docLink('#levels')).toEqual({ kind: 'section', section: 'levels' })
    expect(docLink('/privacy')).toEqual({ kind: 'site', path: '/privacy' })
    expect(docLink('https://ntfy.sh')).toEqual({ kind: 'web', url: 'https://ntfy.sh' })
    expect(docLink('javascript:alert(1)')).toBeNull()
  })
  it('every guide link in the guides leads somewhere', () => {
    const hrefs = [...readFileSync('website/src/content/docs.tsx', 'utf8').matchAll(/href="(\/docs[^"]*)"/g)].map((m) => m[1])
    expect(hrefs.length).toBeGreaterThan(20)
    expect(hrefs.filter((h) => { const l = docLink(h); return l?.kind !== 'doc' || !exists(l.page, l.section) })).toEqual([])
  })
  it('every DocsLink and openDocs in the app leads somewhere', () => {
    const src = files('src/renderer/src').filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n')
    const targets = [
      ...[...src.matchAll(/<DocsLink page="([\w-]+)"(?: section="([\w-]+)")?/g)].map((m) => [m[1], m[2]]),
      ...[...src.matchAll(/openDocs\('([\w-]+)'(?:, '([\w-]+)')?\)/g)].map((m) => [m[1], m[2]])
    ]
    expect(targets.length).toBeGreaterThanOrEqual(6)
    expect(targets.filter(([p, s]) => !exists(p, s))).toEqual([])
  })
})
