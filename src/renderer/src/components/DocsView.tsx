import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { ArrowLeft, ArrowRight, BookOpen, ExternalLink, PlayCircle, Search, SearchX, X } from 'lucide-react'
import { tutorials, tutorialsPlaylist, type DocPage, type Tutorial } from '@website/content/docs'
import { docLink, minutes, searchDocs, shortTitle, watchUrl } from '@website/content/docsSearch'
import { guideGroups, guides } from '../lib/guides'
import type { DocsPlace } from '../state/docs'
import { siteLink } from '../state/updates'
import { Empty } from './States'

type Go = (page: string, section?: string) => void

const openWeb = (url: string): void => void window.api.shell.openExternal(url)

/** The Docs tab: a search over every guide, the guides by group on the left, one guide or the overview on the right. */
export function DocsView({ place, panel, onGo, onBack }: { place: DocsPlace; panel: DockviewPanelApi; onGo: Go; onBack?: () => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const page = guides.find((d) => d.id === place.page)
  const searching = !!query.trim()
  const hits = useMemo(() => searchDocs(query, guides), [query])

  const go: Go = (to, section) => {
    setQuery('')
    onGo(to, section)
  }

  // something else in the app asked for a guide while results were on screen
  useEffect(() => setQuery(''), [place.at])

  // A new place starts at its section, or at the top. A tab behind another one is off the page: it can't scroll and forgets
  // how far it was, so it goes to its new place, or back to where it was, once it's in front again.
  const top = useRef(0)
  const moved = useRef(false)
  const placed = useRef(0)
  const toPlace = (): void => {
    const box = scroller.current
    if (!box) return
    moved.current = !box.clientHeight
    if (moved.current) return
    const target = place.section && box.querySelector(`[data-section="${CSS.escape(place.section)}"]`)
    if (target) target.scrollIntoView({ block: 'start' })
    else box.scrollTop = 0
    top.current = box.scrollTop
    placed.current++
  }
  const latest = useRef(toPlace)
  latest.current = toPlace
  useLayoutEffect(() => {
    if (!searching) latest.current()
  }, [place.page, place.section, place.at, searching])
  useEffect(() => {
    const sub = panel.onDidVisibilityChange((e) => {
      if (!e.isVisible) return
      // read now: once it's back on the page the browser reports a scroll to 0 before the next frame
      const at = top.current
      const was = placed.current
      requestAnimationFrame(() => {
        if (moved.current) latest.current()
        else if (placed.current === was) scroller.current?.scrollTo({ top: at })
      })
    })
    return () => sub.dispose()
  }, [panel])

  // links in the guides are the website's: guides open here, everything else in the browser
  const onClick = (e: React.MouseEvent): void => {
    const href = (e.target as Element).closest('a')?.getAttribute('href')
    if (!href) return
    e.preventDefault()
    const to = docLink(href)
    if (to?.kind === 'doc') go(to.page, to.section)
    else if (to?.kind === 'section') go(place.page ?? '', to.section)
    else if (to?.kind === 'site') openWeb(siteLink(to.path))
    else if (to?.kind === 'web') openWeb(to.url)
  }

  return (
    <div
      className="docs-panel"
      data-testid="docs"
      onKeyDown={(e) => {
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).tagName === 'INPUT') return
        e.preventDefault()
        input.current?.focus()
      }}
    >
      <header className="docs-bar">
        <button type="button" className="icon-btn" title="Back" aria-label="Back" disabled={!onBack} onClick={onBack}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="btn sm ghost" onClick={() => go('')} aria-current={!page && !searching ? 'page' : undefined}>
          <BookOpen size={13} /> All guides
        </button>
        <label className="search-input docs-search">
          <Search size={13} aria-hidden />
          <input
            ref={input}
            value={query}
            placeholder="Search the guides: worktree, Telegram, agent:ready…"
            aria-label="Search the guides"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
              const first = hits[0]
              if (e.key === 'Enter' && first) go(first.page.id, first.sections[0]?.id)
            }}
          />
          {query ? (
            <button type="button" className="icon-btn" title="Clear the search" aria-label="Clear the search" onClick={() => (setQuery(''), input.current?.focus())}>
              <X size={12} />
            </button>
          ) : (
            <kbd aria-hidden>/</kbd>
          )}
        </label>
        <button type="button" className="btn sm ghost" title="Open this page of the website in your browser. It may describe a newer version." onClick={() => openWeb(siteLink(page ? `/docs/${page.id}` : '/docs'))}>
          <ExternalLink size={13} /> Website
        </button>
      </header>
      <div className="docs-main">
        <GuideList current={page} onGo={go} />
        {/* focusable, so the arrow keys scroll and "/" reaches the search */}
        <div className="docs-scroll" ref={scroller} tabIndex={-1} onClick={onClick} onScroll={(e) => e.currentTarget.clientHeight > 0 && (top.current = e.currentTarget.scrollTop)}>
          {searching ? <Results query={query} hits={hits} onGo={go} /> : page ? <Article page={page} onGo={go} /> : <Overview onGo={go} />}
        </div>
      </div>
    </div>
  )
}

function GuideList({ current, onGo }: { current?: DocPage; onGo: Go }): React.JSX.Element {
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    // braces: scrollIntoView returns a promise, which React would take for a cleanup
    void nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [current])
  return (
    <nav className="docs-nav" aria-label="Guides" ref={nav}>
      {guideGroups.map((g) => (
        <div key={g.id}>
          <div className="section-label">{g.title}</div>
          {g.pages.map((d) => (
            <button key={d.id} type="button" className="docs-nav-item" title={d.title} aria-current={d === current ? 'page' : undefined} onClick={() => onGo(d.id)}>
              {shortTitle(d)}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )
}

function Overview({ onGo }: { onGo: Go }): React.JSX.Element {
  return (
    <div className="docs-page docs-overview">
      <h1>Guides</h1>
      <p className="docs-lead">How to get more out of sldev-io, step by step. They come with the app, so they match this version and work offline.</p>
      {guideGroups.map((g) => (
        <section key={g.id}>
          <h2>{g.title}</h2>
          <p>{g.blurb}</p>
          <div className="docs-cards">
            {g.pages.map((d) => (
              <button key={d.id} type="button" className="docs-card" onClick={() => onGo(d.id)}>
                <b>{d.title}</b>
                <span>{d.summary}</span>
                <small>
                  {d.sections.length} sections · {minutes(d)} min read
                </small>
              </button>
            ))}
          </div>
        </section>
      ))}
      <section>
        <h2>Video tutorials</h2>
        <p>
          Narrated walkthroughs, a few minutes each. They open on YouTube, in your browser. <a href={tutorialsPlaylist}>The whole playlist</a>
        </p>
        <Videos list={tutorials} />
      </section>
    </div>
  )
}

function Videos({ list }: { list: Tutorial[] }): React.JSX.Element {
  return (
    <div className="docs-videos">
      {list.map((t) => (
        <a key={t.id} href={watchUrl(t)}>
          <PlayCircle size={13} aria-hidden /> {t.title}
        </a>
      ))}
    </div>
  )
}

function Article({ page, onGo }: { page: DocPage; onGo: Go }): React.JSX.Element {
  const at = guides.indexOf(page)
  const prev = guides[at - 1]
  const next = guides[at + 1]
  return (
    <article className="docs-page" data-doc={page.id}>
      <div className="docs-meta">
        {guideGroups.find((g) => g.pages.includes(page))?.title} · {minutes(page)} min read
      </div>
      <h1>{page.title}</h1>
      <p className="docs-lead">{page.summary}</p>
      {page.videos && <Videos list={page.videos} />}
      <nav className="docs-toc" aria-label="On this page">
        {page.sections.map((s) => (
          <a key={s.id} href={`#${s.id}`}>
            {s.title}
          </a>
        ))}
      </nav>
      {page.sections.map((s) => (
        <section key={s.id} data-section={s.id}>
          <h2>{s.title}</h2>
          {s.body}
        </section>
      ))}
      <nav className="docs-pager" aria-label="More guides">
        {prev && (
          <button type="button" className="btn" onClick={() => onGo(prev.id)}>
            <ArrowLeft size={13} /> {shortTitle(prev)}
          </button>
        )}
        <span className="grow" />
        {next && (
          <button type="button" className="btn" onClick={() => onGo(next.id)}>
            {shortTitle(next)} <ArrowRight size={13} />
          </button>
        )}
      </nav>
      <p className="docs-edit">
        Something wrong or missing? <a href={`${__SOURCE_URL__}/blob/master/website/src/content/docs.tsx`}>Edit the guides on GitHub</a> or{' '}
        <a href={`${__SOURCE_URL__}/issues/new`}>open an issue</a>.
      </p>
    </article>
  )
}

function Results({ query, hits, onGo }: { query: string; hits: ReturnType<typeof searchDocs>; onGo: Go }): React.JSX.Element {
  if (!hits.length) return <Empty icon={<SearchX size={18} />} title={`Nothing in the guides matches "${query.trim()}"`} hint="Try fewer or other words." />
  return (
    <div className="docs-page docs-results" aria-live="polite">
      <div className="docs-meta">
        {hits.length} guide{hits.length === 1 ? '' : 's'}
      </div>
      {hits.map((h) => (
        <section key={h.page.id}>
          <button type="button" className="docs-hit-title" onClick={() => onGo(h.page.id)}>
            {h.page.title}
          </button>
          {h.sections.map((s) => (
            <button key={s.id} type="button" className="docs-hit" onClick={() => onGo(h.page.id, s.id)}>
              <b>{s.title}</b>
              {s.snippet && <span>{s.snippet}</span>}
            </button>
          ))}
        </section>
      ))}
    </div>
  )
}
