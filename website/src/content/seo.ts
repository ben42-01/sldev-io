// What search engines and link previews (X, LinkedIn, Slack, WhatsApp, …) read about each page. The site renders in
// the browser and preview bots don't run JavaScript, so vite.config.ts writes these tags into each page's HTML at build.
import catalog from '../catalog/catalog.json'
import { type CatalogData, href, KIND_LABEL } from '../catalog/catalog'
import { docs } from './docs'
import { legalPages } from './legal'
import { site } from '../lib/site'

/** The card images in public/og/, drawn by scripts/og.ts (npm run og). */
export type OgImage = 'home' | 'app' | 'cli' | 'skills' | 'docs'

export interface PageSeo {
  /** the page's one address: no trailing slash, except the home page's */
  path: string
  title: string
  description: string
  image: OgImage
}

const branded = (title: string): string => `${title} · ${site.brand}`

/** Every page with its own HTML file, by folder ('' is the home page). */
export const pageSeo: Record<string, PageSeo> = Object.fromEntries(
  (
    [
      {
        path: '/',
        title: 'sldev: tools for leading coding agents, free and open source',
        description:
          'Run Claude Code, Codex, Cursor Agent, Copilot, OpenCode and Gemini side by side on your machine: the sldev-io desktop app, the sldev CLI and agent skills. Free and open source.',
        image: 'home'
      },
      {
        path: '/app',
        title: 'sldev-io: run your coding agents as one team',
        description:
          'The free, open-source desktop app for Claude Code, Codex, Cursor Agent, Copilot, OpenCode and Gemini. A Lead agent delegates in parallel, agents pick up stories from a board, and you review and ship. Not an IDE.',
        image: 'app'
      },
      {
        path: '/features',
        title: branded('Features'),
        description:
          'Everything around the agent: a Lead that delegates to roles, a board agents work from, evals that measure them on your code, review, usage-limit handoff and project memory.',
        image: 'app'
      },
      {
        path: '/download',
        title: branded('Download sldev-io for Linux, Windows and macOS'),
        description: 'Get sldev-io, the free and open-source desktop app for running coding agents side by side. No account, no telemetry.',
        image: 'app'
      },
      {
        path: '/compare',
        title: branded('sldev-io compared'),
        description: "Where sldev-io fits next to your editor, your terminal and cloud agents, and what each kind of tool does out of the box.",
        image: 'app'
      },
      { path: '/changelog', title: branded('Changelog'), description: 'Every release of sldev-io and what changed in it.', image: 'app' },
      {
        path: '/cli',
        title: 'sldev CLI: every coding agent, side by side in your terminal',
        description:
          'A free, open-source CLI that runs Claude Code, Codex, Cursor Agent, GitHub Copilot, OpenCode and Gemini CLI in tabs, tells you which one needs you, and keeps them running when you close the terminal.',
        image: 'cli'
      },
      {
        path: '/cli/commands',
        title: branded('sldev CLI commands'),
        description: "Every sldev command and option, generated from the CLI's own help: attach, panes, repeat loops and repo commands.",
        image: 'cli'
      },
      {
        path: '/skills',
        title: branded('Skill catalog: skills, packs and MCP servers for coding agents'),
        description:
          'Free, open-source skills, packs and MCP servers for Claude Code, Codex, Cursor, GitHub Copilot, OpenCode and Gemini CLI. Plain files you install with one command, each saying what it may change.',
        image: 'skills'
      },
      {
        path: '/docs',
        title: branded('sldev-io docs and guides'),
        description: 'Step-by-step guides for sldev-io: missions, the Software Factory, the board, Lead missions, evals, reviews, specs and more.',
        image: 'docs'
      },
      ...docs.map((d) => ({ path: `/docs/${d.id}`, title: branded(d.title), description: d.summary, image: 'docs' as const })),
      ...Object.values(legalPages).map((l) => ({ path: `/${l.id}`, title: branded(l.title), description: l.summary, image: 'home' as const }))
    ] satisfies PageSeo[]
  ).map((p) => [p.path.slice(1), p])
)

/** The catalog's entries: they share /skills' page in the browser, but each gets its own HTML for its tags. */
export const catalogSeo: PageSeo[] = (catalog as CatalogData).entries.map((e) => ({
  path: href(e),
  title: branded(`${e.title}: ${KIND_LABEL[e.kind] === 'MCP server' ? 'MCP server' : KIND_LABEL[e.kind].toLowerCase()} for coding agents`),
  description: e.summary,
  image: 'skills'
}))

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** What Google shows as a software result: the app is free, for these systems. */
const appData = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: site.name,
  applicationCategory: 'DeveloperApplication',
  operatingSystem: site.platforms.join(', '),
  softwareVersion: site.version,
  url: `${site.url}/app`,
  downloadUrl: site.downloadUrl,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
}

export function headTags(p: PageSeo): string {
  const url = escape(site.url + p.path)
  const title = escape(p.title)
  const description = escape(p.description)
  const image = `${site.url}/og/${p.image}.png`
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${site.brand}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${title}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    ...(p.path === '/app' ? [`<script type="application/ld+json">${JSON.stringify(appData).replace(/</g, '\\u003c')}</script>`] : [])
  ].join('\n    ')
}

export function sitemap(): string {
  const urls = [...Object.values(pageSeo), ...catalogSeo].map((p) => `  <url><loc>${escape(site.url + p.path)}</loc></url>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}
