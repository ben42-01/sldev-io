// The skill catalog's data and the pure logic behind /skills: routes, filters, install commands and MCP config
// snippets. The entries come from github.com/ben42-01/sldev-skill-catalog's catalog.json (scripts/catalog.ts).

export const CATALOG_REPO = 'ben42-01/sldev-skill-catalog'
export const CATALOG_URL = `https://github.com/${CATALOG_REPO}`

export type Kind = 'skill' | 'workflow' | 'pack' | 'mcp'

export interface Server {
  transport: string
  command?: string
  args?: string[]
  url?: string
  env: string[]
  homepage: string
  ours: boolean
}

export interface Entry {
  id: string
  kind: Kind
  title: string
  summary: string
  category: string
  tags: string[]
  agents: string[]
  needs: string[]
  network: boolean
  writes: string[]
  author: string
  license: string
  version: string
  path: string
  hash: string
  skills?: string[]
  mcp?: string[]
  server?: Server
  /** SKILL.md without its front matter, a workflow's README, or the README of a server this catalog publishes */
  doc?: string
}

export interface CatalogData {
  source: string
  entries: Entry[]
}

export const KIND_LABEL: Record<Kind, string> = { skill: 'Skill', workflow: 'Workflow', pack: 'Pack', mcp: 'MCP server' }
export const KIND_PLURAL: Record<Kind, string> = { skill: 'Skills', workflow: 'Workflows', pack: 'Packs', mcp: 'MCP servers' }
export const KINDS: Kind[] = ['skill', 'workflow', 'pack', 'mcp']

const SEGMENT: Record<Exclude<Kind, 'skill'>, string> = { workflow: 'workflows', pack: 'packs', mcp: 'mcp' }

export function href(e: Pick<Entry, 'kind' | 'id'>): string {
  return e.kind === 'skill' ? `/skills/${e.id}` : `/skills/${SEGMENT[e.kind]}/${e.id}`
}

export type Route = { page: 'index' } | { page: 'entry'; kind: Kind; id: string } | { page: 'missing' }

/** /skills, /skills/<skill>, /skills/{workflows,packs,mcp}/<id>; a trailing slash is fine. */
export function route(pathname: string): Route {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean)
  if (parts[0] !== 'skills') return { page: 'missing' }
  if (parts.length === 1) return { page: 'index' }
  if (parts.length === 2) return { page: 'entry', kind: 'skill', id: decodeURIComponent(parts[1]) }
  const kind = (Object.entries(SEGMENT).find(([, s]) => s === parts[1])?.[0] ?? null) as Kind | null
  if (parts.length === 3 && kind) return { page: 'entry', kind, id: decodeURIComponent(parts[2]) }
  return { page: 'missing' }
}

export const find = (entries: Entry[], kind: Kind, id: string): Entry | undefined => entries.find((e) => e.kind === kind && e.id === id)

export interface Filter {
  q: string
  kind: Kind | 'all'
  category: string | 'all'
  readOnly: boolean
  offline: boolean
}

export const NO_FILTER: Filter = { q: '', kind: 'all', category: 'all', readOnly: false, offline: false }

export function matches(e: Entry, f: Filter): boolean {
  if (f.kind !== 'all' && e.kind !== f.kind) return false
  if (f.category !== 'all' && e.category !== f.category) return false
  // an MCP server's tools can change things wherever it reaches (issues, tickets), so it's never "read-only" here
  if (f.readOnly && (e.kind === 'mcp' || e.writes.length)) return false
  if (f.offline && e.network) return false
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean)
  const hay = [e.id, e.title, e.summary, e.category, ...e.tags].join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}

export const categories = (entries: Entry[]): string[] => [...new Set(entries.map((e) => e.category))].sort()

export interface Install {
  label: string
  command: string
}

/** The commands that install a skill, a workflow's skills or a pack's skills. MCP servers get config instead. */
export function installs(e: Entry): Install[] {
  const ids = e.kind === 'skill' ? [e.id] : (e.skills ?? [])
  if (!ids.length) return []
  return [
    { label: 'Any agent, with npx', command: `npx skills add ${CATALOG_REPO} --skill ${ids.join(' ')}` },
    { label: 'Claude Code only, for every project', command: `npx skills add ${CATALOG_REPO} --skill ${ids.join(' ')} -a claude-code -g` }
  ]
}

export interface Snippet {
  agent: string
  /** where it goes */
  file: string
  lang: 'shell' | 'json' | 'toml'
  text: string
}

const placeholder = (name: string): string => `<your ${name}>`

/** How to add an MCP entry to each agent. Env vars are names with a placeholder: no value is ever filled in. */
export function mcpSnippets(e: Entry): Snippet[] {
  const s = e.server
  if (!s) return []
  const name = e.id
  const http = s.transport === 'http'
  const env = Object.fromEntries(s.env.map((v) => [v, placeholder(v)]))
  const hasEnv = s.env.length > 0
  const argv = [s.command ?? '', ...(s.args ?? [])]
  const quote = (a: string): string => (/^[\w@./:=-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)
  const json = (v: unknown): string => JSON.stringify(v, null, 2)
  const toml = (v: string): string => JSON.stringify(v)

  const claude = http
    ? `claude mcp add --transport http ${name} ${s.url}`
    : `claude mcp add ${name}${s.env.map((v) => ` -e ${v}=${quote(placeholder(v))}`).join('')} -- ${argv.map(quote).join(' ')}`

  const standard = { mcpServers: { [name]: http ? { url: s.url } : { command: s.command, args: s.args ?? [], ...(hasEnv ? { env } : {}) } } }
  const gemini = { mcpServers: { [name]: http ? { httpUrl: s.url } : { command: s.command, args: s.args ?? [], ...(hasEnv ? { env } : {}) } } }
  const opencode = {
    $schema: 'https://opencode.ai/config.json',
    mcp: { [name]: http ? { type: 'remote', url: s.url, enabled: true } : { type: 'local', command: argv, enabled: true, ...(hasEnv ? { environment: env } : {}) } }
  }
  const codex = [
    `[mcp_servers.${name}]`,
    ...(http
      ? [`url = ${toml(s.url ?? '')}`]
      : [`command = ${toml(s.command ?? '')}`, `args = [${(s.args ?? []).map(toml).join(', ')}]`, ...(hasEnv ? [`env = { ${s.env.map((v) => `${v} = ${toml(placeholder(v))}`).join(', ')} }`] : [])])
  ].join('\n')

  return [
    { agent: 'Claude Code', file: 'terminal', lang: 'shell', text: claude },
    { agent: 'Codex', file: '~/.codex/config.toml', lang: 'toml', text: codex },
    { agent: 'Cursor', file: '.cursor/mcp.json', lang: 'json', text: json(standard) },
    { agent: 'Gemini CLI', file: '.gemini/settings.json', lang: 'json', text: json(gemini) },
    { agent: 'OpenCode', file: 'opencode.json', lang: 'json', text: json(opencode) },
    { agent: 'GitHub Copilot (VS Code)', file: '.vscode/mcp.json', lang: 'json', text: json({ servers: { [name]: http ? { type: 'http', url: s.url } : { type: 'stdio', command: s.command, args: s.args ?? [], ...(hasEnv ? { env } : {}) } } }) }
  ]
}

/** What an entry may do, in words for its card. */
export function trust(e: Entry): string[] {
  const out: string[] = []
  if (e.server) {
    // the catalog says nothing about what a server's tools may change, so neither does its card
    out.push(e.server.transport === 'http' ? `Hosted at ${hostOf(e.server.url)}` : `Runs locally with ${e.server.command}`)
    if (e.server.env.length) out.push(`Needs ${e.server.env.join(', ')}`)
    return out
  }
  out.push(e.writes.length ? `Writes ${e.writes.join(', ')}` : 'Read-only')
  out.push(e.network ? 'Uses the network' : 'No network')
  if (e.needs.length) out.push(`Needs ${e.needs.join(', ')}`)
  return out
}

function hostOf(url = ''): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Where an entry's files are on GitHub. */
export const sourceUrl = (e: Entry): string => (e.kind === 'mcp' && e.server && !e.server.ours ? e.server.homepage : `${CATALOG_URL}/${e.kind === 'skill' || e.kind === 'workflow' ? 'tree' : 'blob'}/main/${e.path}`)

/** Entries that use this one: the packs and workflows a skill or server is part of. */
export const usedBy = (entries: Entry[], e: Entry): Entry[] =>
  entries.filter((o) => (e.kind === 'skill' && o.skills?.includes(e.id)) || (e.kind === 'mcp' && o.mcp?.includes(e.id)))
