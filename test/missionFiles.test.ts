import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { lastReplyFor, sweepBriefFiles } from '../src/main/missionTargets'
import type { LogSource } from '../src/main/usage'

let data = ''
afterEach(() => {
  if (data) rmSync(data, { recursive: true, force: true })
  data = ''
})

describe('sweepBriefFiles', () => {

  it("removes a day-old brief of an unknown mission and keeps a known mission's and a fresh one", async () => {
    data = mkdtempSync(join(tmpdir(), 'sldev-briefs-'))
    const dir = join(data, 'briefs')
    mkdirSync(dir)
    const now = Date.now()
    const old = (now - 2 * 24 * 60 * 60_000) / 1000
    for (const id of ['m-gone', 'm-kept']) {
      writeFileSync(join(dir, `${id}.md`), 'brief')
      utimesSync(join(dir, `${id}.md`), old, old)
    }
    writeFileSync(join(dir, 'm-new.md'), 'brief') // being launched: not in the store yet
    writeFileSync(join(dir, 'notes.txt'), 'not a brief')
    utimesSync(join(dir, 'notes.txt'), old, old)

    expect(await sweepBriefFiles(data, (id) => id === 'm-kept', now)).toBe(1)
    expect(existsSync(join(dir, 'm-gone.md'))).toBe(false)
    expect(existsSync(join(dir, 'm-kept.md'))).toBe(true)
    expect(existsSync(join(dir, 'm-new.md'))).toBe(true)
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true)
  })

  it('does nothing without a briefs folder', async () => {
    data = mkdtempSync(join(tmpdir(), 'sldev-briefs-'))
    expect(await sweepBriefFiles(data, () => false)).toBe(0)
  })
})

describe('lastReplyFor', () => {
  const line = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
  const transcript = [line('first'), JSON.stringify({ type: 'user', message: { content: 'ok' } }), line('the late reply'), ''].join('\n')

  it("reads a container's own transcript through its log source, only the tail", async () => {
    const reads: Array<[number, number]> = []
    const source: LogSource = {
      key: 'docker:dev',
      async read(_path, offset, max) {
        reads.push([offset, max])
        const all = Buffer.from(transcript)
        return { size: all.length, bytes: all.subarray(Math.min(offset, all.length), Math.min(all.length, offset + max)) }
      },
      async list() {
        return []
      }
    }
    expect(await lastReplyFor('/home/dev/.claude/projects/x/s.jsonl', '/work/shop', () => source)).toBe('the late reply')
    expect(reads[1]).toEqual([0, 256 * 1024])
  })

  it('reads a local transcript from disk, and answers nothing when the container can\'t be read', async () => {
    data = mkdtempSync(join(tmpdir(), 'sldev-reply-'))
    const file = join(data, 's.jsonl')
    writeFileSync(file, transcript)
    expect(await lastReplyFor(file, data, () => null)).toBe('the late reply')
    const broken: LogSource = { key: 'docker:dev', read: () => Promise.reject(new Error('stopped')), list: async () => [] }
    expect(await lastReplyFor('/home/dev/s.jsonl', '/work', () => broken)).toBeUndefined()
  })
})
