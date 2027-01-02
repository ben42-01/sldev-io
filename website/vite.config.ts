import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { GET as download } from './api/download'
import { catalogSeo, headTags, pageSeo, sitemap } from './src/content/seo'

/** Serves /download/<platform> in dev the way the vercel.json rewrite does in production. */
function downloadRedirect(): Plugin {
  return {
    name: 'download-redirect',
    configureServer(server) {
      server.middlewares.use('/download/', (req, res, next) => {
        const os = encodeURIComponent((req.url ?? '').replace(/^\//, '').split('?')[0])
        // /download itself is the download page
        if (!os || os === 'index.html') return next()
        void download(new Request(`http://localhost/api/download?os=${os}`)).then((r) => {
          res.statusCode = r.status
          res.setHeader('Location', r.headers.get('Location') ?? '/')
          res.end()
        })
      })
    }
  }
}

// /docs/<id> pages are found on disk, so a new guide only needs its docs/<id>/index.html (test/docsPages.test.ts checks there is one)
const docPages = readdirSync(new URL('./docs/', import.meta.url), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(new URL(`./docs/${e.name}/index.html`, import.meta.url)))
  .map((e) => `docs/${e.name}`)

// extra HTML pages next to index.html (each has <name>/index.html)
const pages = ['app', 'features', 'download', 'changelog', 'compare', 'docs', ...docPages, 'cli', 'cli/commands', 'skills', 'privacy']

/** /privacy → /privacy/ in dev and preview, like the vercel.json rewrites (Vite would serve the home page). */
function pageRoutes(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    const [path, query] = (req.url ?? '').split('?')
    if (pages.includes(path.slice(1))) req.url = `${path}/${query ? `?${query}` : ''}`
    // every /skills/<...> path is the catalog's one page, which routes itself
    else if (/^\/skills\/[^.]+$/.test(path)) req.url = `/skills/${query ? `?${query}` : ''}`
    next()
  }
  return {
    name: 'page-routes',
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite)
  }
}

/** Fills each page's <!--seo--> with its tags, and writes sitemap.xml and one HTML file per catalog entry. */
function seo(): Plugin {
  let outDir = ''
  return {
    name: 'seo',
    configResolved: (config) => {
      outDir = join(config.root, config.build.outDir)
    },
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => {
        const name = ctx.path.replace(/^\//, '').replace(/\/?index\.html$/, '')
        const page = pageSeo[name]
        if (!page) throw new Error(`No entry for /${name} in src/content/seo.ts`)
        return html.replace('<!--seo-->', () => headTags(page))
      }
    },
    writeBundle: () => {
      writeFileSync(join(outDir, 'sitemap.xml'), sitemap())
      const skills = readFileSync(join(outDir, 'skills/index.html'), 'utf8')
      const tags = headTags(pageSeo.skills)
      if (!skills.includes(tags)) throw new Error('The tags of /skills changed on the way to dist/, so its entries would get the wrong ones')
      for (const entry of catalogSeo) {
        // Vercel looks for a file before the rewrite that sends /skills/* to the catalog's page
        const dir = join(outDir, entry.path)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'index.html'), skills.replace(tags, () => headTags(entry)))
      }
    }
  }
}

/**
 * Vercel Web Analytics: page views without cookies, said in /privacy. Vercel serves the script itself once Web Analytics is
 * on for the project (until then it's a 404 that does nothing). Production builds only.
 */
function pageViews(): Plugin {
  return {
    name: 'page-views',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'script', children: 'window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)}', injectTo: 'head' },
      { tag: 'script', attrs: { defer: true, src: '/_vercel/insights/script.js' }, injectTo: 'head' }
    ]
  }
}

const page = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  plugins: [react(), downloadRedirect(), pageRoutes(), seo(), pageViews()],
  build: {
    rollupOptions: {
      input: {
        main: page('./index.html'),
        ...Object.fromEntries(pages.map((p) => [p, page(`./${p}/index.html`)]))
      }
    }
  }
})
