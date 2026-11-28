// Writes src/catalog/catalog.json: the skill catalog's catalog.json from GitHub, with each skill's SKILL.md and
// each workflow's README added, for /skills. Runs before every build (npm run build) and by hand (npm run catalog).
// With --soft (the build), a fetch that fails keeps the committed copy, so the site still builds offline.
import { writeFileSync } from 'node:fs'
import { CATALOG_REPO, type CatalogData, type Entry } from '../src/catalog/catalog.ts'

const RAW = `https://raw.githubusercontent.com/${CATALOG_REPO}/main`
const out = new URL('../src/catalog/catalog.json', import.meta.url)
const soft = process.argv.includes('--soft')

async function get(path: string): Promise<string> {
  const res = await fetch(`${RAW}/${path}`, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return res.text()
}

const body = (md: string): string => md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()

try {
  const raw = JSON.parse(await get('catalog.json')) as { version: number; entries: Entry[] }
  if (raw.version !== 1 || !Array.isArray(raw.entries)) throw new Error(`catalog.json version ${raw.version} is not one this site reads`)
  const entries = await Promise.all(
    raw.entries.map(async (e): Promise<Entry> => {
      if (e.kind === 'skill') return { ...e, doc: body(await get(`${e.path}/SKILL.md`)) }
      if (e.kind === 'workflow') return { ...e, doc: body(await get(`${e.path}/README.md`).catch(() => '')) || undefined }
      // a server published from the catalog repo: its homepage is its folder there
      const dir = e.server?.ours ? /\/tree\/main\/(.+)$/.exec(e.server.homepage)?.[1] : undefined
      if (dir) return { ...e, doc: body(await get(`${dir}/README.md`).catch(() => '')).replace(/^# .*\n+/, '') || undefined }
      return e
    })
  )
  const data: CatalogData = { source: CATALOG_REPO, entries }
  writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`)
  console.log(`catalog.json: ${entries.length} entries from ${CATALOG_REPO}`)
} catch (e) {
  const msg = `couldn't fetch the skill catalog (${(e as Error).message})`
  if (!soft) throw new Error(msg)
  console.warn(`${msg}; building with the committed src/catalog/catalog.json`)
}
