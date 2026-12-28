import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'fs'
import { createServer } from 'net'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { connect } from '../src/client'
import { startDaemon } from '../src/daemon'
import { readySocketPath, socketPath } from '../src/paths'
import { removeTemp } from './fakePath'

/**
 * A data folder too long for a Unix socket gets its socket in the shared temp folder, under a name anyone can work
 * out. sldev once trusted whatever answered there, so another user's fake daemon would have been sent the prompts.
 */
describe.skipIf(process.platform === 'win32')('the socket of a long data folder', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sldev-socket-'))
  const dir = join(tmp, 'x'.repeat(100))
  const folder = dirname(socketPath(dir))
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(folder, { recursive: true, force: true })
  })
  afterAll(() => removeTemp(tmp))

  it('sits in a folder only this user can open, and the daemon answers there', async () => {
    const daemon = await startDaemon({ dataDir: dir, notify: () => {} })
    try {
      expect(daemon.socket).toBe(socketPath(dir))
      expect(statSync(folder).mode & 0o777).toBe(0o700)
      const c = await connect({ dataDir: dir, script: '', start: false })
      expect(await c.request('ls', {})).toEqual([])
      c.close()
    } finally {
      await daemon.close()
    }
  })

  it('is refused in a folder others can open, and a planted daemon there hears nothing', async () => {
    mkdirSync(folder)
    chmodSync(folder, 0o777)
    let connections = 0
    const fake = createServer(() => connections++)
    await new Promise<void>((r) => fake.listen(socketPath(dir), () => r()))
    try {
      await expect(connect({ dataDir: dir, script: '', start: false })).rejects.toThrow("isn't a private folder")
      await expect(startDaemon({ dataDir: dir, notify: () => {} })).rejects.toThrow("isn't a private folder")
      expect(connections).toBe(0)
    } finally {
      await new Promise<void>((r) => fake.close(() => r()))
    }
  })

  it("is refused in another user's folder", () => {
    mkdirSync(folder, { mode: 0o700 })
    vi.spyOn(process, 'getuid').mockReturnValue(statSync(folder).uid + 1)
    expect(() => readySocketPath(dir)).toThrow("isn't a private folder")
  })

  it('is refused through a link', () => {
    const elsewhere = join(tmp, 'elsewhere')
    mkdirSync(elsewhere, { mode: 0o700 })
    symlinkSync(elsewhere, folder)
    expect(() => readySocketPath(dir)).toThrow("isn't a private folder")
  })
})
