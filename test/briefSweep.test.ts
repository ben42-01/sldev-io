import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { sweepBriefFiles } from '../src/main/missionTargets'

describe('sweepBriefFiles', () => {
  let data = ''
  afterEach(() => rmSync(data, { recursive: true, force: true }))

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
