// Review fixes for WSL W4: the waiting toast only while a start waits (not for a warm-up at startup), a folder only
// the hint asked about refreshes when its distro comes up, and a caller joining a longer read waits only its own limit.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { pathResolver, setTargetResolver } from '../src/main/exec'
import { distroEnv, distroEnvReady, knownVersions, resetWslCaches } from '../src/main/wsl'

const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')

describe('the waiting toast and the hint (renderer)', () => {
  const api = window.api as unknown as Record<string, unknown>
  const folder = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
  const here = '/home/ann/local'

  const load = async () => {
    vi.resetModules()
    const toast = vi.fn()
    const clearToast = vi.fn()
    vi.doMock('../src/renderer/src/components/Toast', () => ({ toast, clearToast }))
    const target = vi.fn(async (f: string) => (f.includes('Ubuntu') ? { kind: 'wsl', distro: 'Ubuntu', version: 2 } : { kind: 'local' }))
    api.project = { target, targetPaths: vi.fn() }
    const project = await import('../src/renderer/src/state/project')
    return { project, toast, clearToast, target }
  }
  afterEach(() => vi.doUnmock('../src/renderer/src/components/Toast'))

  it('a distro starting while nothing was started only changes the Launch text, no toast', async () => {
    const { project, toast } = await load()
    await project.targetKeyFor(folder)
    project.onDistroState('Ubuntu', 'starting')
    expect(project.distroStarting(folder)).toBe('Ubuntu')
    expect(toast).not.toHaveBeenCalled()
  })

  it('a start waiting on the distro toasts, and takes the toast down when it ends', async () => {
    const { project, toast, clearToast } = await load()
    let done: () => void = () => undefined
    const wait = project.whileShown('wsl:ubuntu', () => new Promise<void>((r) => (done = r)))
    project.onDistroState('Ubuntu', 'starting')
    expect(toast).toHaveBeenCalledWith('Waiting for Ubuntu to start…', 65_000)
    done()
    await wait
    expect(clearToast).toHaveBeenCalledWith('Waiting for Ubuntu to start…')
  })

  it('a start that begins while the distro is already starting toasts at once; a local start never does', async () => {
    const { project, toast } = await load()
    project.onDistroState('Ubuntu', 'starting')
    expect(await project.whileShown('local', async () => 1)).toBe(1)
    expect(toast).not.toHaveBeenCalled()
    await project.whileShown('wsl:ubuntu', async () => undefined)
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('a failed start still takes the toast down and passes the error on', async () => {
    const { project, clearToast } = await load()
    project.onDistroState('Ubuntu', 'starting')
    await expect(project.whileShown('wsl:ubuntu', async () => Promise.reject(new Error('refused')))).rejects.toThrow('refused')
    expect(clearToast).toHaveBeenCalledWith('Waiting for Ubuntu to start…')
  })

  it('ready refreshes a folder only the hint asked about (no targetKeyFor first)', async () => {
    const { project, target } = await load()
    await project.projectTarget(folder)
    await project.projectTarget(here)
    expect(project.knownTargetKey(folder)).toBe('wsl:ubuntu')
    project.onDistroState('Ubuntu', 'ready')
    await project.projectTarget(folder)
    await project.projectTarget(here)
    expect(target.mock.calls.map((c) => c[0])).toEqual([folder, here, folder])
  })
})

describe('a caller joining a longer read (main)', () => {
  let root: string
  const cold = (): string => join(root, 'cold')
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    process.env[k] = v
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-w4fix-'))
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), 'export PATH=/usr/bin:/bin\n')
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  afterEach(() => {
    rmSync(cold(), { force: true })
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    setTargetResolver(null)
    resetWslCaches()
  })

  it('waits only its own limit, then counts as not read; the longer read goes on', async () => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_COLD', cold())
    set('SLDEV_WSL_PATH_TIMEOUT_MS', '300')
    set('SLDEV_WSL_COLD_START_MS', '5000')
    setTargetResolver(pathResolver(knownVersions))
    writeFileSync(cold(), '')
    // a long read in flight (another caller with plenty of time), then the plain 300 ms read joins it
    const long = distroEnv('Ubuntu', 5000)
    const t = Date.now()
    expect(await distroEnv('Ubuntu')).toBeNull()
    expect(Date.now() - t).toBeLessThan(2000)
    rmSync(cold(), { force: true })
    expect((await long)?.path).toBe('/usr/bin:/bin')
    expect((await distroEnvReady('Ubuntu')).path).toBe('/usr/bin:/bin')
  }, 15000)
})
