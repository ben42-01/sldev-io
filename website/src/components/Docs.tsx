import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, PlayCircle, Search } from 'lucide-react'
import { site } from '../lib/site'
import { docGroups, docs, tutorials, tutorialsPlaylist, type DocPage, type Tutorial } from '../content/docs'
import { minutes, searchDocs, shortTitle, watchUrl } from '../content/docsSearch'

const NEW_DAYS = 45

/** A link to a tutorial on YouTube: opened there, nothing embedded here. */
function VideoLink({ t }: { t: Tutorial }) {
  return (
    <a className="docs-video" href={watchUrl(t)} target="_blank" rel="noreferrer">
      <PlayCircle size={16} aria-hidden="true" />
      <span>
        <small>Tutorial {String(t.n).padStart(2, '0')}</small>
        {t.title}
      </span>
    </a>
  )
}

function isNew(page: DocPage): boolean {
  return !!page.added && Date.now() - Date.parse(page.added) < NEW_DAYS * 86_400_000
}

/** /docs: a search over every guide, then the guides by group. */
export function DocsIndex() {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const hits = useMemo(() => searchDocs(query), [query])

  // "/" jumps to the search box, as on most docs sites
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault()
        input.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <section className="section page-first">
      <div className="container">
        <label className="docs-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            placeholder="Search the guides: worktree, Telegram, agent:ready…"
            aria-label="Search the guides"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          />
          <kbd aria-hidden="true">/</kbd>
        </label>

        {query.trim() ? (
          <div className="docs-results" aria-live="polite">
            <p className="docs-results-count">
              {hits.length ? `${hits.length} guide${hits.length === 1 ? '' : 's'}` : 'Nothing matches. Try fewer or other words.'}
            </p>
            {hits.map((h) => (
              <article key={h.page.id} className="docs-result">
                <a className="docs-result-title" href={`/docs/${h.page.id}`}>
                  {h.page.title}
                </a>
                {h.sections.length > 0 && (
                  <ul>
                    {h.sections.map((s) => (
                      <li key={s.id}>
                        <a href={`/docs/${h.page.id}#${s.id}`}>{s.title}</a>
                        {s.snippet && <span>{s.snippet}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        ) : (
          <div className="docs-groups">
            {docGroups.map((g) => (
              <section key={g.id} className="docs-group" aria-labelledby={`group-${g.id}`}>
                <header>
                  <h2 id={`group-${g.id}`}>{g.title}</h2>
                  <p>{g.blurb}</p>
                </header>
                <div className="docs-index">
                  {g.pages.map((d) => (
                    <a key={d.id} className={`docs-card${d.id === 'getting-started' ? ' first' : ''}`} href={`/docs/${d.id}`}>
                      <h3>
                        {d.title}
                        {isNew(d) && <span className="docs-new">New</span>}
                      </h3>
                      <p>{d.summary}</p>
                      <span className="docs-card-meta">
                        {d.sections.length} sections · {minutes(d)} min read <ArrowRight size={14} />
                      </span>
                    </a>
                  ))}
                </div>
              </section>
            ))}
            <section className="docs-group" aria-labelledby="group-videos">
              <header>
                <h2 id="group-videos">Video tutorials</h2>
                <p>
                  Narrated walkthroughs, a few minutes each, on YouTube. <a href={tutorialsPlaylist}>The whole playlist</a>
                </p>
              </header>
              <div className="docs-videos">
                {tutorials.map((t) => (
                  <VideoLink key={t.id} t={t} />
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </section>
  )
}

/** The section in view, for the sidebar: the last heading above the top third of the window. */
function useActiveSection(ids: string[]): string {
  const [active, setActive] = useState(ids[0] ?? '')
  useEffect(() => {
    let frame = 0
    const update = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const line = window.innerHeight / 3
        let current = ids[0] ?? ''
        for (const id of ids) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top <= line) current = id
        }
        // at the very bottom the last short sections can never reach the line
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = ids[ids.length - 1] ?? current
        setActive(current)
      })
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [ids])
  return active
}

/** One guide: every guide by group in the sidebar, this one opened to its sections, and the next guide at the end. */
export function DocArticle({ page }: { page: DocPage }) {
  const ids = useMemo(() => page.sections.map((s) => s.id), [page])
  const active = useActiveSection(ids)
  const at = docs.findIndex((d) => d.id === page.id)
  const prev = docs[at - 1]
  const next = docs[at + 1]
  const group = docGroups.find((g) => g.pages.includes(page))

  return (
    <section className="docs">
      <div className="container docs-inner">
        <nav className="docs-nav" aria-label="Guides">
          <a className="docs-back" href="/docs">
            All docs
          </a>
          {docGroups.map((g) => (
            <div key={g.id} className="docs-nav-group">
              <p>{g.title}</p>
              <ul>
                {g.pages.map((d) => (
                  <li key={d.id}>
                    <a href={`/docs/${d.id}`} aria-current={d.id === page.id ? 'page' : undefined}>
                      {shortTitle(d)}
                    </a>
                    {d.id === page.id && <Toc page={page} active={active} />}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <article className="docs-body">
          <p className="eyebrow">
            <a href="/docs">Docs</a>
            {group && <> · {group.title}</>}
          </p>
          <h1>{page.title}</h1>
          <p className="docs-summary">{page.summary}</p>
          <p className="docs-meta">{minutes(page)} min read</p>
          {page.videos && (
            <div className="docs-watch">
              <span>Watch</span>
              {page.videos.map((t) => (
                <VideoLink key={t.id} t={t} />
              ))}
            </div>
          )}
          {/* phones: the contents fold away under the title instead of pushing the guide down */}
          <details className="docs-toc-mobile">
            <summary>On this page</summary>
            <Toc page={page} active={active} />
          </details>
          {page.sections.map((s) => (
            <section key={s.id} id={s.id}>
              <h2>
                <a href={`#${s.id}`}>
                  {s.title}
                  <span className="docs-anchor" aria-hidden="true">
                    #
                  </span>
                </a>
              </h2>
              {s.body}
            </section>
          ))}
          <nav className="docs-pager" aria-label="More guides">
            {prev ? (
              <a href={`/docs/${prev.id}`} className="prev">
                <span>
                  <ArrowLeft size={13} /> Previous
                </span>
                {prev.title}
              </a>
            ) : (
              <span />
            )}
            {next && (
              <a href={`/docs/${next.id}`} className="next">
                <span>
                  Next <ArrowRight size={13} />
                </span>
                {next.title}
              </a>
            )}
          </nav>
          <p className="docs-edit">
            Something wrong or missing?{' '}
            <a href={`${site.sourceUrl}/blob/master/website/src/content/docs.tsx`}>Edit the guides on GitHub</a> or{' '}
            <a href={`${site.sourceUrl}/issues/new`}>open an issue</a>.
          </p>
        </article>
      </div>
    </section>
  )
}

function Toc({ page, active }: { page: DocPage; active: string }) {
  return (
    <ol className="docs-toc">
      {page.sections.map((s) => (
        <li key={s.id}>
          <a href={`#${s.id}`} aria-current={s.id === active ? 'location' : undefined}>
            {s.title}
          </a>
        </li>
      ))}
    </ol>
  )
}
