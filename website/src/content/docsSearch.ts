import { isValidElement, type ReactNode } from 'react'
import { docs, type DocPage, type Tutorial } from './docs'

/** What the website's /docs and the app's Docs tab both need from the guides: their text, reading time and search. */

export const watchUrl = (t: Tutorial): string => `https://www.youtube.com/watch?v=${t.id}`

/** The plain text of a guide's JSX, for search and reading time. */
export function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

/** `textOf` as a reader would see it: one space between words, none before punctuation. */
const plain = (node: ReactNode): string =>
  textOf(node)
    .replace(/\s+/g, ' ')
    .replace(/ ([.,:;)])/g, '$1')
    .trim()

export function minutes(page: DocPage): number {
  const words = page.sections.map((s) => textOf(s.body)).join(' ').split(/\s+/).length
  return Math.max(1, Math.round(words / 220))
}

/** A guide's name in a narrow list, the part before its colon: "Phone", not the whole subtitle. */
export const shortTitle = (page: DocPage): string => page.title.split(':')[0]

export interface DocHit {
  page: DocPage
  /** sections that hold every word, the best first */
  sections: { id: string; title: string; snippet: string }[]
}

interface Indexed {
  page: DocPage
  sections: { id: string; title: string; text: string }[]
}

const indexes = new WeakMap<DocPage[], Indexed[]>()
/** Built on the first search, then kept: the guides don't change while the page is open. */
function docsIndex(pages: DocPage[]): Indexed[] {
  const built = indexes.get(pages) ?? pages.map((page) => ({ page, sections: page.sections.map((s) => ({ id: s.id, title: s.title, text: plain(s.body) })) }))
  indexes.set(pages, built)
  return built
}

function snippet(text: string, at: number): string {
  const start = Math.max(0, text.lastIndexOf(' ', Math.max(0, at - 50)) + 1)
  const end = text.indexOf(' ', Math.min(text.length, at + 90))
  return `${start > 0 ? '…' : ''}${text.slice(start, end < 0 ? undefined : end).trim()}${end < 0 ? '' : '…'}`
}

/**
 * Guides that hold every word of the query. A guide named after it comes first, then one with a section named after it,
 * then the rest in reading order.
 */
export function searchDocs(query: string, pages: DocPage[] = docs, maxSections = 4): DocHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const every = (text: string): boolean => words.every((w) => text.toLowerCase().includes(w))
  return docsIndex(pages)
    .filter(({ page, sections }) => every(`${page.title} ${page.summary} ${sections.map((s) => `${s.title} ${s.text}`).join(' ')}`))
    .map(({ page, sections }) => {
      const named = sections.filter((s) => every(s.title))
      const rest = sections.filter((s) => !named.includes(s) && every(`${s.title} ${s.text}`))
      return {
        rank: every(page.title) ? 2 : named.length ? 1 : 0,
        page,
        sections: [...named, ...rest].slice(0, maxSections).map((s) => {
          const at = s.text.toLowerCase().indexOf(words[0])
          return { id: s.id, title: s.title, snippet: at < 0 ? '' : snippet(s.text, at) }
        })
      }
    })
    .sort((a, b) => b.rank - a.rank)
    .map(({ page, sections }) => ({ page, sections }))
}

export type DocLink = { kind: 'doc'; page: string; section?: string } | { kind: 'section'; section: string } | { kind: 'site'; path: string } | { kind: 'web'; url: string }

/** Where a link in a guide leads, for the app, which has the guides but not the rest of the website. */
export function docLink(href: string): DocLink | null {
  if (href.startsWith('#')) return { kind: 'section', section: href.slice(1) }
  if (/^https?:\/\//.test(href)) return { kind: 'web', url: href }
  const m = /^\/docs(?:\/([\w-]+))?\/?(?:#([\w-]+))?$/.exec(href)
  if (m) return { kind: 'doc', page: m[1] ?? '', section: m[2] }
  return href.startsWith('/') ? { kind: 'site', path: href } : null
}
