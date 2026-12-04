import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import type { WebContents } from 'electron'
import { dirSignature, DirWatchers, POLL_MS } from '../src/main/fs'

// The Explorer's watchers: fs.watch for local folders, a read every POLL_MS for folders fs.watch can't see (WSL).

const root = mkdtempSync(join(tmpdir(), 'sldev-watch-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function owner(): { wc: WebContents; sent: string[] } {
  const sent: string[] = []
  const wc = { isDestroyed: () => false, send: (_ch: string, dir: string) => sent.push(dir) } as unknown as WebContents
  return { wc, sent }
}

const until = async (f: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
  return f()
}

describe('DirWatchers', () => {
  it('polls a folder it is told fs.watch cannot see, and says when something in it changed', async () => {
    const dir = mkdtempSync(join(root, 'polled-'))
    const { wc, sent } = owner()
    const asked: string[] = []
    const w = new DirWatchers(() => wc, (d) => (asked.push(d), true))
    w.watch(dir)
    expect(asked).toEqual([dir])
    await new Promise((r) => setTimeout(r, 300))
    writeFileSync(join(dir, 'new.txt'), 'x')
    const started = Date.now()
    expect(await until(() => sent.includes(dir), POLL_MS + 1500)).toBe(true)
    expect(Date.now() - started).toBeLessThan(3000)
    // nothing changed since: no more events
    const n = sent.length
    await new Promise((r) => setTimeout(r, POLL_MS + 300))
    expect(sent.length).toBe(n)
    w.closeAll()
  })

  it('stops polling when the last watcher goes', async () => {
    const dir = mkdtempSync(join(root, 'stop-'))
    const { wc, sent } = owner()
    const w = new DirWatchers(() => wc, () => true)
    w.watch(dir)
    w.watch(dir)
    w.unwatch(dir)
    w.unwatch(dir)
    writeFileSync(join(dir, 'late.txt'), 'x')
    await new Promise((r) => setTimeout(r, POLL_MS + 500))
    expect(sent).toEqual([])
  })

  it('uses fs.watch for a local folder', async () => {
    const dir = mkdtempSync(join(root, 'local-'))
    const { wc, sent } = owner()
    const w = new DirWatchers(() => wc)
    w.watch(dir)
    writeFileSync(join(dir, 'a.txt'), 'x')
    // well before a poll would have read it
    expect(await until(() => sent.includes(dir), 1500)).toBe(true)
    w.closeAll()
  })

  it('changes its signature when a file is added or rewritten', async () => {
    const dir = mkdtempSync(join(root, 'sig-'))
    const a = await dirSignature(dir)
    writeFileSync(join(dir, 'f'), '1')
    const b = await dirSignature(dir)
    writeFileSync(join(dir, 'f'), '22')
    expect(new Set([a, b, await dirSignature(dir)]).size).toBe(3)
  })
})
