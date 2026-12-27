import { existsSync, globSync, readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import { catalogSeo, headTags, pageSeo, sitemap } from '../website/src/content/seo'

// each page's title, description and link-preview tags are written into its HTML at build (website/vite.config.ts)
const pages = globSync('website/{index.html,!(node_modules|dist)/**/index.html}').map((f) => f.replaceAll('\\', '/'))
const all = [...Object.values(pageSeo), ...catalogSeo]

describe('site SEO', () => {
  it('covers every HTML page, and only those', () => {
    const names = pages.map((f) => f.replace(/^website\//, '').replace(/\/?index\.html$/, ''))
    expect(Object.keys(pageSeo).sort()).toEqual(names.sort())
  })

  it.each(pages)('%s takes its tags from seo.ts', (file) => {
    const html = readFileSync(file, 'utf8')
    expect(html).toContain('<!--seo-->')
    expect(html).not.toMatch(/<title>|og:|name="description"/)
  })

  it('gives each page its own title and address, and an image that exists', () => {
    expect(new Set(all.map((p) => p.path)).size).toBe(all.length)
    expect(new Set(all.map((p) => p.title)).size).toBe(all.length)
    for (const p of all) {
      expect(p.description, p.path).toBeTruthy()
      expect(existsSync(`website/public/og/${p.image}.png`), p.image).toBe(true)
    }
  })

  it('escapes text in tags and lists every page in the sitemap', () => {
    expect(headTags({ path: '/x', title: 'a "b" <c> & d', description: 'e', image: 'home' })).toContain('content="a &quot;b&quot; &lt;c&gt; &amp; d"')
    expect(sitemap().match(/<loc>/g)).toHaveLength(all.length)
  })
})
