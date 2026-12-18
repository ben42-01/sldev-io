import { promises as fsp, watch, type FSWatcher } from 'fs'
import { basename, join } from 'path'
import type { WebContents } from 'electron'
import type { DirEntry } from '@shared/types'

const HIDDEN = new Set(['.git', '.DS_Store'])

export async function readDir(dir: string): Promise<DirEntry[]> {
  const dirents = await fsp.readdir(dir, { withFileTypes: true })
  const entries = await Promise.all(
    dirents
      // a docker project's worktrees (.sldev/worktrees) are whole copies of the repository: not part of the tree
      .filter((d) => !HIDDEN.has(d.name) && !(d.name === 'worktrees' && basename(dir) === '.sldev'))
      .map(async (d): Promise<DirEntry> => {
        const path = join(dir, d.name)
        let isDir = d.isDirectory()
        if (d.isSymbolicLink()) {
          isDir = await fsp.stat(path).then((s) => s.isDirectory(), () => false)
        }
        return { name: d.name, path, isDir, isSymlink: d.isSymbolicLink() }
      })
  )
  return entries.sort((a, b) =>
    a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  )
}

/** Which of these paths are existing files (for clickable paths in terminal output). */
export async function existingFiles(paths: string[]): Promise<string[]> {
  const res = await Promise.all(paths.slice(0, 200).map((p) => fsp.stat(p).then((s) => (s.isFile() ? p : null), () => null)))
  return res.filter((p): p is string => !!p)
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.next', '.venv', 'venv', '__pycache__', '.cache'])

/** Relative file list for quick open when the folder isn't a git repo. */
export async function walkFiles(root: string, limit = 20000): Promise<string[]> {
  const out: string[] = []
  const queue = ['']
  while (queue.length && out.length < limit) {
    const rel = queue.shift()!
    const entries = await fsp.readdir(join(root, rel), { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) queue.push(r)
      } else out.push(r)
    }
  }
  return out
}

/** How often a folder `fs.watch` can't see (a WSL distro's, over the 9P share) is read again while it's watched. */
export const POLL_MS = 2000

/** Past this many entries a polled folder is signed by names and types alone (each lstat is a 9P round trip). */
export const STAT_CAP = 500

/**
 * Names and types of a folder's entries, plus each file's size and mtime while there are at most STAT_CAP: it changes
 * when something in the folder does. Subfolders aren't stat'ed: their mtime changes with what's inside them, which
 * their own watcher reports, and the tree only shows them by name.
 */
export async function dirSignature(dir: string, cap = STAT_CAP): Promise<string> {
  const dirents = await fsp.readdir(dir, { withFileTypes: true })
  const stat = dirents.length <= cap
  const parts = await Promise.all(
    dirents.map(async (d) => {
      const type = d.isDirectory() ? 'd' : d.isSymbolicLink() ? 'l' : 'f'
      if (!stat || type === 'd') return `${d.name}\0${type}`
      const s = await fsp.lstat(join(dir, d.name)).catch(() => null)
      return `${d.name}\0${type}\0${s ? `${s.size}:${s.mtimeMs}` : '?'}`
    })
  )
  return parts.sort().join('\n')
}

interface Watched {
  refs: number
  timer: NodeJS.Timeout | null
  close: () => void
}

/**
 * Ref-counted, debounced, non-recursive directory watchers (one per expanded folder in the tree). `polled(dir)` says
 * which folders `fs.watch` can't see (a WSL project's): those are read every POLL_MS instead, and a change sends the
 * same `fs:changed`.
 */
export class DirWatchers {
  private watchers = new Map<string, Watched>()

  constructor(
    private owner: () => WebContents | null,
    private polled: (dir: string) => boolean = () => false
  ) {}

  private changed(dir: string): void {
    const wc = this.owner()
    if (wc && !wc.isDestroyed()) wc.send('fs:changed', dir)
  }

  watch(dir: string): void {
    const existing = this.watchers.get(dir)
    if (existing) {
      existing.refs++
      return
    }
    if (this.polled(dir)) {
      this.poll(dir)
      return
    }
    try {
      const entry: Watched = { refs: 1, timer: null, close: () => undefined }
      const w: FSWatcher = watch(dir, { persistent: false }, () => {
        if (entry.timer) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => this.changed(dir), 150)
      })
      entry.close = () => w.close()
      w.on('error', () => this.unwatch(dir, true))
      this.watchers.set(dir, entry)
    } catch {
      // unreadable dir or watcher limit reached: tree still works, just without live refresh
    }
  }

  private poll(dir: string): void {
    let last: string | null = null
    let busy = false
    const read = async (): Promise<void> => {
      if (busy) return
      busy = true
      const sig = await dirSignature(dir).catch(() => '')
      busy = false
      if (!this.watchers.has(dir)) return
      if (last !== null && sig !== last) this.changed(dir)
      last = sig
    }
    const interval = setInterval(() => void read(), POLL_MS)
    interval.unref?.()
    this.watchers.set(dir, { refs: 1, timer: null, close: () => clearInterval(interval) })
    void read()
  }

  unwatch(dir: string, force = false): void {
    const e = this.watchers.get(dir)
    if (!e) return
    if (--e.refs > 0 && !force) return
    if (e.timer) clearTimeout(e.timer)
    e.close()
    this.watchers.delete(dir)
  }

  closeAll(): void {
    for (const dir of [...this.watchers.keys()]) this.unwatch(dir, true)
  }
}
