import { existsSync, promises as fsp } from 'fs'
import { join, relative, resolve, sep } from 'path'
import { SPECS_DIR, newSpecText, parseSpec, specSlug, specTitle, type SpecInfo } from '@shared/specs'

/**
 * Specs on disk: Markdown files in `<root>/.sldev/specs/` (docs/github-tracker.md, G2). They're the project's own,
 * committed files, so every path is checked to be inside that folder, and writes go through a rename so a teammate's
 * git pull (or the context index) never reads half a file. The parsing is in src/shared/specs.ts. No electron here.
 */

export const specsDir = (root: string): string => join(root, ...SPECS_DIR.split('/'))

function inside(root: string, p: string): string {
  const abs = resolve(p)
  if (!abs.startsWith(resolve(specsDir(root)) + sep) || !/\.md$/i.test(abs)) throw new Error('Only Markdown files in .sldev/specs are specs')
  return abs
}

const relOf = (root: string, p: string): string => relative(root, p).split(sep).join('/')

export async function listSpecs(root: string): Promise<SpecInfo[]> {
  const dir = specsDir(root)
  const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter((f) => /\.md$/i.test(f) && !f.startsWith('.'))
  const out = await Promise.all(
    files.map(async (f): Promise<SpecInfo | null> => {
      const p = join(dir, f)
      const [stat, text] = await Promise.all([fsp.stat(p).catch(() => null), fsp.readFile(p, 'utf8').catch(() => null)])
      if (!stat?.isFile() || text === null) return null
      return { path: p, rel: relOf(root, p), title: specTitle(text, f), mtime: stat.mtimeMs, ...parseSpec(text).meta }
    })
  )
  return out.filter((s): s is SpecInfo => !!s).sort((a, b) => b.mtime - a.mtime)
}

export const readSpec = (root: string, p: string): Promise<string> => fsp.readFile(inside(root, p), 'utf8')

export async function writeSpec(root: string, p: string, text: string): Promise<void> {
  const abs = inside(root, p)
  await fsp.mkdir(specsDir(root), { recursive: true })
  const tmp = `${abs}.${process.pid}.tmp`
  await fsp.writeFile(tmp, text)
  await fsp.rename(tmp, abs)
}

/** A new spec file named after its title (never over an existing one); `text` replaces the suggested headings. */
export async function createSpec(root: string, title: string, text?: string): Promise<string> {
  const dir = specsDir(root)
  await fsp.mkdir(dir, { recursive: true })
  const slug = specSlug(title)
  let p = join(dir, `${slug}.md`)
  for (let i = 2; existsSync(p); i++) p = join(dir, `${slug}-${i}.md`)
  await writeSpec(root, p, text ?? newSpecText(title))
  return p
}
