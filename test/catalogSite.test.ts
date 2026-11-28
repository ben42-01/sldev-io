import { describe, expect, it } from 'vitest'
import { type CatalogData, type Entry, find, href, installs, matches, mcpSnippets, NO_FILTER, route, trust } from '../website/src/catalog/catalog'
import data from '../website/src/catalog/catalog.json'

// the skill catalog's pages on the sldev site (/skills). Their data is website/src/catalog/catalog.json, fetched from
// github.com/ben42-01/sldev-skill-catalog before each build (npm run catalog in website/); the logic is pure.

const base: Entry = {
  id: 'prove-it',
  kind: 'skill',
  title: 'Prove it',
  summary: 'Shows the evidence',
  category: 'quality',
  tags: ['testing'],
  agents: ['any'],
  needs: [],
  network: false,
  writes: [],
  author: 'sldev',
  license: 'Apache-2.0',
  version: '1.0.0',
  path: 'skills/prove-it',
  hash: '0'
}
const server = (s: Partial<NonNullable<Entry['server']>>): Entry => ({
  ...base,
  id: 'github',
  kind: 'mcp',
  path: 'mcp/github.yml',
  network: true,
  server: { transport: 'stdio', command: 'docker', args: ['run', '-i', '--rm', '-e', 'TOKEN', 'img'], env: ['TOKEN'], homepage: 'https://x', ours: false, ...s }
})

describe('website /skills', () => {
  it('has a catalog with entries the pages can route to', () => {
    const entries = (data as CatalogData).entries
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      const r = route(href(e))
      expect(r).toEqual({ page: 'entry', kind: e.kind, id: e.id })
      expect(find(entries, e.kind, e.id)).toBe(e)
      if (e.kind === 'skill') expect(e.doc).toBeTruthy()
    }
  })

  it('routes the index, every kind, and nothing else', () => {
    expect(route('/skills')).toEqual({ page: 'index' })
    expect(route('/skills/')).toEqual({ page: 'index' })
    expect(route('/skills/prove-it/')).toEqual({ page: 'entry', kind: 'skill', id: 'prove-it' })
    expect(route('/skills/packs/ship-it')).toEqual({ page: 'entry', kind: 'pack', id: 'ship-it' })
    expect(route('/skills/mcp/github')).toEqual({ page: 'entry', kind: 'mcp', id: 'github' })
    expect(route('/skills/things/x')).toEqual({ page: 'missing' })
    expect(route('/skills/a/b/c')).toEqual({ page: 'missing' })
  })

  it('filters by words, kind, read-only and network', () => {
    expect(matches(base, { ...NO_FILTER, q: 'TESTING prove' })).toBe(true)
    expect(matches(base, { ...NO_FILTER, q: 'deploy' })).toBe(false)
    expect(matches(base, { ...NO_FILTER, kind: 'pack' })).toBe(false)
    expect(matches(base, { ...NO_FILTER, readOnly: true, offline: true })).toBe(true)
    // a server's tools may change things, whatever its writes field says
    expect(matches(server({}), { ...NO_FILTER, readOnly: true })).toBe(false)
  })

  it('installs one skill, or all of a pack in one command', () => {
    expect(installs(base)[0].command).toBe('npx skills add ben42-01/sldev-skill-catalog --skill prove-it')
    expect(installs({ ...base, kind: 'pack', skills: ['a', 'b'] })[0].command).toBe('npx skills add ben42-01/sldev-skill-catalog --skill a b')
    expect(installs(server({}))).toEqual([])
  })

  it('writes MCP config for each agent with env names, never values', () => {
    const s = mcpSnippets(server({}))
    expect(s.find((x) => x.agent === 'Claude Code')?.text).toBe("claude mcp add github -e TOKEN='<your TOKEN>' -- docker run -i --rm -e TOKEN img")
    expect(s.find((x) => x.agent === 'Codex')?.text).toBe('[mcp_servers.github]\ncommand = "docker"\nargs = ["run", "-i", "--rm", "-e", "TOKEN", "img"]\nenv = { TOKEN = "<your TOKEN>" }')
    expect(JSON.parse(s.find((x) => x.agent === 'Cursor')?.text ?? '')).toEqual({ mcpServers: { github: { command: 'docker', args: ['run', '-i', '--rm', '-e', 'TOKEN', 'img'], env: { TOKEN: '<your TOKEN>' } } } })
    const http = mcpSnippets(server({ transport: 'http', url: 'https://mcp.example.com/mcp', command: undefined, args: undefined, env: [] }))
    expect(http.find((x) => x.agent === 'Claude Code')?.text).toBe('claude mcp add --transport http github https://mcp.example.com/mcp')
    expect(JSON.parse(http.find((x) => x.agent === 'Gemini CLI')?.text ?? '')).toEqual({ mcpServers: { github: { httpUrl: 'https://mcp.example.com/mcp' } } })
  })

  it("never calls a server read-only, and says where it runs", () => {
    expect(trust(base)).toEqual(['Read-only', 'No network'])
    expect(trust(server({}))).toEqual(['Runs locally with docker', 'Needs TOKEN'])
    expect(trust(server({ transport: 'http', url: 'https://mcp.linear.app/mcp', env: [] }))).toEqual(['Hosted at mcp.linear.app'])
  })
})
