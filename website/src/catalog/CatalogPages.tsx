import { ArrowLeft, ArrowRight, ExternalLink, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { CopyCommand } from '../cli/CopyCommand'
import { Footer } from '../components/Footer'
import { Nav } from '../components/Nav'
import {
  CATALOG_REPO,
  CATALOG_URL,
  type CatalogData,
  categories,
  type Entry,
  type Filter,
  find,
  href,
  installs,
  KIND_LABEL,
  KIND_PLURAL,
  KINDS,
  matches,
  mcpSnippets,
  NO_FILTER,
  route,
  sourceUrl,
  trust,
  usedBy
} from './catalog'
import data from './catalog.json'
import { Markdown } from './Markdown'

const entries = (data as CatalogData).entries
const INSTALL_ALL = `npx skills add ${CATALOG_REPO}`

/** The window title for the page at `pathname`. */
export function catalogTitle(pathname: string): string {
  const r = route(pathname)
  if (r.page === 'entry') {
    const e = find(entries, r.kind, r.id)
    if (e) return `${e.title}: ${KIND_LABEL[e.kind].toLowerCase()} for coding agents`
  }
  return 'Skill catalog: skills, packs and MCP servers for coding agents'
}

/** /skills and everything under it: one HTML page, routed by path (vercel.json sends /skills/* here). */
export function CatalogPages() {
  const r = route(location.pathname)
  const entry = r.page === 'entry' ? find(entries, r.kind, r.id) : undefined
  return (
    <>
      <Nav active="skills" />
      <main className="cli catalog">{r.page === 'index' ? <CatalogIndex /> : entry ? <EntryPage e={entry} /> : <Missing />}</main>
      <Footer />
    </>
  )
}

function KindChip({ e }: { e: Entry }) {
  return <span className={`cat-kind kind-${e.kind}`}>{KIND_LABEL[e.kind]}</span>
}

function TrustLine({ e }: { e: Entry }) {
  return (
    <ul className="cat-trust" aria-label="What it may do">
      {trust(e).map((t) => (
        <li key={t} className={t === 'Read-only' || t === 'No network' ? 'safe' : undefined}>
          {t}
        </li>
      ))}
    </ul>
  )
}

function Card({ e }: { e: Entry }) {
  return (
    <a className="cat-card" href={href(e)}>
      <div className="cat-card-top">
        <KindChip e={e} />
        <span className="cat-category">{e.category}</span>
      </div>
      <h3>{e.title}</h3>
      <p>{e.summary}</p>
      <TrustLine e={e} />
    </a>
  )
}

function CatalogIndex() {
  const [f, setF] = useState<Filter>(NO_FILTER)
  const cats = useMemo(() => categories(entries), [])
  const shown = entries.filter((e) => matches(e, f))
  const set = (patch: Partial<Filter>): void => setF((old) => ({ ...old, ...patch }))
  const counts = Object.fromEntries(KINDS.map((k) => [k, entries.filter((e) => e.kind === k).length]))

  return (
    <>
      <header className="hero cat-hero">
        <div className="hero-glow" aria-hidden="true" />
        <div className="container hero-inner">
          <p className="eyebrow">Skill catalog</p>
          <h1>
            Make any coding agent <span className="brand-text">better at the work.</span>
          </h1>
          <p className="lead">
            Skills, packs and MCP servers for Claude Code, Codex, Cursor, Copilot, OpenCode and Gemini CLI. Plain files, free and open source, and every
            one says what it may change before you install it.
          </p>
          <div className="install cat-install">
            <CopyCommand command={INSTALL_ALL} label="install command" />
          </div>
          <p className="cat-hero-note">
            Pick from the list it shows, or add <code>--skill &lt;name&gt;</code>. Source on{' '}
            <a className="text-link" href={CATALOG_URL}>
              GitHub
            </a>
            .
          </p>
        </div>
      </header>

      <section className="container cat-browse" aria-label="Browse the catalog">
        <div className="cat-filters">
          <label className="cat-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" placeholder="Search skills, servers, tags" value={f.q} onChange={(ev) => set({ q: ev.target.value })} aria-label="Search the catalog" />
          </label>
          <div className="cat-kinds" role="group" aria-label="Kind">
            <button type="button" aria-pressed={f.kind === 'all'} onClick={() => set({ kind: 'all' })}>
              All <span>{entries.length}</span>
            </button>
            {KINDS.filter((k) => counts[k]).map((k) => (
              <button key={k} type="button" aria-pressed={f.kind === k} onClick={() => set({ kind: k })}>
                {KIND_PLURAL[k]} <span>{counts[k]}</span>
              </button>
            ))}
          </div>
          <div className="cat-more">
            <select value={f.category} onChange={(ev) => set({ category: ev.target.value })} aria-label="Category">
              <option value="all">Every category</option>
              {cats.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <label>
              <input type="checkbox" checked={f.readOnly} onChange={(ev) => set({ readOnly: ev.target.checked })} /> Read-only
            </label>
            <label>
              <input type="checkbox" checked={f.offline} onChange={(ev) => set({ offline: ev.target.checked })} /> No network
            </label>
          </div>
        </div>

        {shown.length ? (
          <div className="cat-grid">
            {shown.map((e) => (
              <Card key={`${e.kind}:${e.id}`} e={e} />
            ))}
          </div>
        ) : (
          <div className="cat-empty">
            <p>Nothing matches that.</p>
            <button type="button" className="btn" onClick={() => setF(NO_FILTER)}>
              Clear the filters
            </button>
          </div>
        )}

        <p className="cat-contribute">
          Have a skill that makes agents better at something?{' '}
          <a className="text-link" href={`${CATALOG_URL}/blob/main/CONTRIBUTING.md`}>
            Add it to the catalog
          </a>
          . Every entry is reviewed before it's listed.
        </p>
      </section>
    </>
  )
}

function EntryPage({ e }: { e: Entry }) {
  const cmds = installs(e)
  const snippets = mcpSnippets(e)
  const parts = [...(e.skills ?? []).map((id) => find(entries, 'skill', id)), ...(e.mcp ?? []).map((id) => find(entries, 'mcp', id))].filter((x): x is Entry => !!x)
  const partOf = usedBy(entries, e)
  const [agent, setAgent] = useState(0)
  const snip = snippets[agent]

  return (
    <article className="container cat-entry">
      <a className="more-link cat-back" href="/skills">
        <ArrowLeft size={15} /> Skill catalog
      </a>
      <header className="cat-entry-head">
        <div className="cat-card-top">
          <KindChip e={e} />
          <span className="cat-category">{e.category}</span>
          <span className="cat-version">v{e.version}</span>
        </div>
        <h1>{e.title}</h1>
        <p className="lead">{e.summary}</p>
        <TrustLine e={e} />
      </header>

      <div className="cat-entry-body">
        <div className="cat-main">
          {cmds.length > 0 && (
            <section aria-labelledby="install-h">
              <h2 id="install-h">Install</h2>
              {cmds.map((c) => (
                <div key={c.label} className="cat-cmd">
                  <p className="cat-cmd-label">{c.label}</p>
                  <CopyCommand command={c.command} label={c.label} />
                </div>
              ))}
              {e.kind === 'pack' && e.mcp?.length ? <p className="cat-note">The pack's MCP servers are set up on their own pages, below.</p> : null}
            </section>
          )}

          {snip && (
            <section aria-labelledby="setup-h">
              <h2 id="setup-h">Set it up</h2>
              <div className="cat-tabs" role="tablist" aria-label="Agent">
                {snippets.map((s, i) => (
                  <button key={s.agent} type="button" role="tab" aria-selected={i === agent} onClick={() => setAgent(i)}>
                    {s.agent}
                  </button>
                ))}
              </div>
              <div className="cat-snippet" role="tabpanel">
                <p className="cat-cmd-label">{snip.lang === 'shell' ? 'Run in a terminal' : `Add to ${snip.file}`}</p>
                {snip.lang === 'shell' ? (
                  <CopyCommand command={snip.text} label={`${snip.agent} setup`} />
                ) : (
                  <pre className="md-code">
                    <code>{snip.text}</code>
                  </pre>
                )}
              </div>
              {e.server?.env.length ? (
                <p className="cat-note">
                  Replace the <code>&lt;your …&gt;</code> values with your own, and keep them out of files you commit.
                </p>
              ) : null}
            </section>
          )}

          {parts.length > 0 && (
            <section aria-labelledby="parts-h">
              <h2 id="parts-h">{e.kind === 'workflow' ? 'Steps' : "What's in it"}</h2>
              <div className="cat-grid small">
                {parts.map((p) => (
                  <Card key={`${p.kind}:${p.id}`} e={p} />
                ))}
              </div>
            </section>
          )}

          {e.doc && (
            <section aria-labelledby="doc-h" className="cat-doc">
              <h2 id="doc-h">{e.kind === 'skill' ? 'What the agent reads' : 'How it works'}</h2>
              <p className="cat-note">
                {e.kind === 'skill' ? (
                  <>
                    The skill's <code>SKILL.md</code>, as your agent gets it.
                  </>
                ) : (
                  `From the ${e.kind === 'workflow' ? 'workflow' : 'server'}’s README.`
                )}
              </p>
              <div className="md">
                <Markdown text={e.doc} />
              </div>
            </section>
          )}
        </div>

        <aside className="cat-side" aria-label="Details">
          <dl>
            <div>
              <dt>Works with</dt>
              <dd>{e.agents.includes('any') ? 'Any agent' : e.agents.join(', ')}</dd>
            </div>
            <div>
              <dt>By</dt>
              <dd>{e.author}</dd>
            </div>
            <div>
              <dt>License</dt>
              <dd>{e.license}</dd>
            </div>
            {e.tags.length > 0 && (
              <div>
                <dt>Tags</dt>
                <dd>{e.tags.join(', ')}</dd>
              </div>
            )}
          </dl>
          <a className="btn cat-source" href={sourceUrl(e)}>
            <ExternalLink size={14} /> {e.kind === 'mcp' && e.server && !e.server.ours ? 'Project page' : 'Source on GitHub'}
          </a>
          {partOf.length > 0 && (
            <div className="cat-partof">
              <p className="cat-cmd-label">Part of</p>
              {partOf.map((p) => (
                <a key={`${p.kind}:${p.id}`} className="more-link" href={href(p)}>
                  {p.title} <ArrowRight size={14} />
                </a>
              ))}
            </div>
          )}
        </aside>
      </div>
    </article>
  )
}

function Missing() {
  return (
    <div className="container cat-entry cat-missing">
      <h1>Not in the catalog</h1>
      <p className="lead">There's no entry here. It may have been renamed or removed.</p>
      <a className="btn" href="/skills">
        <ArrowLeft size={14} /> Browse the catalog
      </a>
    </div>
  )
}
