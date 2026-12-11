// WSL W4: a cold distro. The ready read (src/main/wsl.ts distroEnvReady) waits out a PATH read that times out, up to
// the cold-start limit, shares one wait between callers, fails at once on anything else and keeps nothing from a
// failure; hook info, installed agents and prompt paths for a WSL folder go through it (never the /mnt/ guess), the
// project hint says the distro may still be starting, a mission pty can't start an agent on an unread PATH, and the
// renderer asks again after a refusal. Through the fake wsl.exe's cold switch (FAKE_WSL_COLD), with the limits
// shortened by SLDEV_WSL_PATH_TIMEOUT_MS / SLDEV_WSL_COLD_START_MS.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WorkspaceTarget } from '@shared/workspaceTarget'
import { hookInfo, startHookServer, stopHookServer } from '../src/main/hooks'
import { pathResolver, ptyLaunch, setTargetResolver } from '../src/main/exec'
import { installedAgents, missionHookInfo, targetPaths } from '../src/main/missionTargets'
import { coldStartMessage, distroEnv, distroEnvReady, knownVersions, onDistroState, projectTarget, resetWslCaches, type DistroState } from '../src/main/wsl'

const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }

let root: string
let data: string
const saved: Record<string, string | undefined> = {}
const set = (k: string, v: string | undefined): void => {
  if (!(k in saved)) saved[k] = process.env[k]
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'sldev-w4-'))
  // not under the test root, where a folder name would count as a distro
  data = mkdtempSync(join(tmpdir(), 'sldev-w4-data-'))
  // the app's executable on C:, so the drive root shows in the hook command and the MCP command
  await startHookServer({ dir: data, node: 'C:\\Program Files\\sldev-io\\sldev-io.exe', onHook: () => {}, mcp: { missions: () => [], send: () => {} }, mapPath: (_m, p) => p })
})
afterAll(() => {
  stopHookServer()
  rmSync(root, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
})

describe('a cold distro', () => {
  const cold = (): string => join(root, 'cold')
  const log = (): string => join(root, 'wsl.log')
  const bin = (): string => join(root, 'Ubuntu', 'opt', 'bin')
  const states: [string, DistroState][] = []
  const shop = (): string => join(root, 'Ubuntu', 'home', 'ann', 'shop')

  const on = (driveRoot?: string): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_LOG', log())
    set('FAKE_WSL_COLD', cold())
    set('FAKE_WSL_DRIVE_ROOT', driveRoot)
    set('SLDEV_WSL_PATH_TIMEOUT_MS', '400')
    set('SLDEV_WSL_COLD_START_MS', '2500')
    setTargetResolver(pathResolver(knownVersions))
    mkdirSync(bin(), { recursive: true })
    mkdirSync(shop(), { recursive: true })
    // the distro's own agent; a "Windows" claude would be under the drive root
    writeFileSync(join(bin(), 'claude'), '#!/bin/sh\necho distro claude\n', { mode: 0o755 })
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), `export PATH=${bin()}:/usr/bin:/bin\n`)
  }
  const freeze = (): void => writeFileSync(cold(), '')
  const warm = (): void => rmSync(cold(), { force: true })
  const reads = (): number => (existsSync(log()) ? readFileSync(log(), 'utf8').split('\n').filter((l) => l.includes('-lic')).length : 0)
  const warmIn = (ms: number): Promise<void> => new Promise((r) => setTimeout(() => r(warm()), ms))

  beforeAll(() => {
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    onDistroState((d, s) => states.push([d, s]))
  })
  afterAll(() => onDistroState(undefined))
  afterEach(() => {
    warm()
    rmSync(log(), { force: true })
    states.length = 0
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    setTargetResolver(null)
    resetWslCaches()
  })

  it('a read that times out is read again until the distro answers; callers share the wait', async () => {
    on()
    freeze()
    const started = Date.now()
    const a = distroEnvReady('Ubuntu')
    const b = distroEnvReady('ubuntu')
    void warmIn(900)
    const env = await a
    expect(await b).toEqual(env)
    expect(env.path.split(':')[0]).toBe(bin())
    expect(Date.now() - started).toBeGreaterThanOrEqual(800)
    // the first read timed out, the second answered once warm: two reads, not two per caller
    expect(reads()).toBe(2)
    expect(states).toEqual([
      ['Ubuntu', 'starting'],
      ['Ubuntu', 'ready']
    ])
    // kept once read
    expect(await distroEnvReady('Ubuntu')).toEqual(env)
    expect(reads()).toBe(2)
  })

  it("one that never answers rejects after the limit, naming the distro; a later success is picked up", async () => {
    on()
    freeze()
    const started = Date.now()
    await expect(distroEnvReady('Ubuntu')).rejects.toThrow(coldStartMessage('Ubuntu', 2500))
    expect(coldStartMessage('Ubuntu', 2500)).toMatch(/^Ubuntu didn't answer within 3 s .*wsl --shutdown.*Try again/)
    const took = Date.now() - started
    expect(took).toBeGreaterThanOrEqual(2400)
    expect(took).toBeLessThan(5000)
    expect(states).toEqual([
      ['Ubuntu', 'starting'],
      ['Ubuntu', 'failed']
    ])
    // nothing kept from the failure
    warm()
    expect((await distroEnvReady('Ubuntu')).path.startsWith(bin())).toBe(true)
    expect(states.at(-1)).toEqual(['Ubuntu', 'ready'])
  })

  it('a caller that joins a wait late gets its own whole wait, not what is left of the first one', async () => {
    on()
    freeze()
    const first = distroEnvReady('Ubuntu')
    await new Promise((r) => setTimeout(r, 2000))
    const late = distroEnvReady('Ubuntu')
    await expect(first).rejects.toThrow(/didn't answer/)
    // the first gave up, the late one still waits: no `failed` yet
    expect(states).toEqual([['Ubuntu', 'starting']])
    warm()
    expect((await late).path.startsWith(bin())).toBe(true)
    expect(states).toEqual([
      ['Ubuntu', 'starting'],
      ['Ubuntu', 'ready']
    ])
  })

  it('a failure that is not a timeout rejects at once, without the wait', async () => {
    on()
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), 'exit 0\n')
    const started = Date.now()
    await expect(distroEnvReady('Ubuntu')).rejects.toThrow(/Couldn't read Ubuntu's PATH from bash -lic/)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(states).toEqual([])
  })

  it('missionHookInfo on a cold / root distro rejects, then once warm maps drives through /c/, never /mnt/c/', async () => {
    on('/')
    freeze()
    await expect(missionHookInfo(shop())).rejects.toThrow(/Ubuntu didn't answer/)
    warm()
    const info = await missionHookInfo(shop())
    expect(info?.settingsPath?.endsWith('claude-hooks-wsl-ubuntu.json')).toBe(true)
    expect(info?.mcp?.command).toBe('/c/Program Files/sldev-io/sldev-io.exe')
    const hooks = readFileSync(join(data, 'claude-hooks-wsl-ubuntu.json'), 'utf8')
    expect(hooks).toContain('/c/Program Files/sldev-io/sldev-io.exe')
    expect(hooks).not.toContain('/mnt/c/')
    expect(info?.port).toBe(hookInfo()!.port)
  })

  it('a hook info asked while cold waits and comes back with the read drive root', async () => {
    on('/')
    freeze()
    void warmIn(700)
    expect((await missionHookInfo(shop()))?.mcp?.command).toBe('/c/Program Files/sldev-io/sldev-io.exe')
  })

  it("installed agents on a cold / root distro: rejects, never lists the Windows one", async () => {
    on('/')
    // a claude only under the drive root (the Windows npm shim through appendWindowsPath) plus the distro's codex
    const winNpm = join(root, 'Ubuntu', 'c', 'Users', 'ann', 'npm')
    mkdirSync(winNpm, { recursive: true })
    writeFileSync(join(winNpm, 'gemini'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), `export PATH=${bin()}:/c/Users/ann/npm:/usr/bin:/bin\n`)
    freeze()
    await expect(installedAgents(['claude', 'gemini'], shop())).rejects.toThrow(/Ubuntu didn't answer/)
    warm()
    expect(await installedAgents(['claude', 'gemini'], shop())).toEqual(['claude'])
  })

  it('prompt paths on a cold distro wait or reject; never the /mnt/ guess', async () => {
    on('/')
    freeze()
    await expect(targetPaths(shop(), ['C:\\Users\\ann\\x.md'])).rejects.toThrow(/Ubuntu didn't answer/)
    void warmIn(600)
    expect(await targetPaths(shop(), ['C:\\Users\\ann\\x.md', shop()])).toEqual(['/c/Users/ann/x.md', '/home/ann/shop'])
  })

  it('the project hint says the distro may still be starting, and drops it once read', async () => {
    on()
    freeze()
    const t = await projectTarget(shop())
    expect(t).toMatchObject({ kind: 'wsl', distro: 'Ubuntu', version: 2 })
    expect(t.kind === 'wsl' && t.pathNote).toMatch(/may still be starting/)
    warm()
    expect(await projectTarget(shop())).toEqual({ kind: 'wsl', distro: 'Ubuntu', version: 2 })
    // the hint's read failed before: the window hears the distro came up, so it asks again
    expect(states).toEqual([['Ubuntu', 'ready']])
  })

  it("a mission pty can't start an agent in a distro whose PATH isn't read; a terminal still can", async () => {
    on()
    const env = { ...(process.env as Record<string, string>) }
    const mission = { cols: 80, rows: 24, cwd: shop(), command: ['claude', 'hi'], env: { SLDEV_MISSION_ID: 'm-1' } }
    expect(() => ptyLaunch(ubuntu, mission, env)).toThrow(/Ubuntu's PATH isn't read yet/)
    expect(ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: shop(), command: 'npm run dev' }, env).file).toBe(FAKE_WSL)
    expect(ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: shop(), command: ['claude', 'hi'] }, env).file).toBe(FAKE_WSL)
    // the ready read: a plain distroEnv has only the shortened 400 ms and can time out under a loaded full run
    await distroEnvReady('Ubuntu')
    expect(ptyLaunch(ubuntu, mission, env).env?.SLDEV_WSL_PATH?.startsWith(bin())).toBe(true)
  })

  it('local folders: the same answers and no wsl.exe call', async () => {
    on()
    setTargetResolver(null)
    const here = join(root, 'local-proj')
    expect(await missionHookInfo(here)).toBe(hookInfo())
    expect(await targetPaths(here, [here, 'C:\\x'])).toEqual([here, 'C:\\x'])
    expect(await installedAgents(['sh'], here)).toEqual(['sh'])
    expect(() => ptyLaunch({ kind: 'local' }, { cols: 80, rows: 24, cwd: here, command: ['sh'], env: { SLDEV_MISSION_ID: 'm' } }, process.env as Record<string, string>)).not.toThrow()
    expect(existsSync(log())).toBe(false)
  })
})

describe('the timeouts are fixed outside the test switch', () => {
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
  })

  it('SLDEV_WSL_COLD_START_MS counts only under SLDEV_WSL_ON_LINUX=1', () => {
    set('SLDEV_WSL_COLD_START_MS', '1000')
    set('SLDEV_WSL_ON_LINUX', undefined)
    expect(coldStartMessage('Ubuntu')).toContain('within 60 s')
    set('SLDEV_WSL_ON_LINUX', '1')
    expect(coldStartMessage('Ubuntu')).toContain('within 1 s')
  })
})

describe('the renderer never keeps a failure', () => {
  const api = window.api as unknown as Record<string, unknown>

  it('ensureInstalledAgents: a failed distro check leaves no list, and the next one asks again', async () => {
    vi.resetModules()
    vi.doMock('../src/renderer/src/state/workspace', () => ({ workspace: { get: () => ({ customAgents: [] }) } }))
    const installed = vi.fn(async (): Promise<string[]> => ['claude'])
    api.project = { target: vi.fn(async () => ({ kind: 'wsl', distro: 'Ubuntu', version: 2 })), targetPaths: vi.fn() }
    api.agents = { installed }
    const { ensureInstalledAgents, refreshInstalledAgents } = await import('../src/renderer/src/state/agents')
    const { installedBin, findAgent } = await import('@shared/agents')
    const folder = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
    expect(await ensureInstalledAgents(folder)).toBe('wsl:ubuntu')
    expect(installedBin(findAgent('claude', []), 'wsl:ubuntu')).toBe('claude')
    // the distro goes cold: the check fails, and the old list goes with it
    installed.mockRejectedValueOnce(new Error("Ubuntu didn't answer within 60 s"))
    await expect(refreshInstalledAgents(folder)).rejects.toThrow(/didn't answer/)
    expect(installedBin(findAgent('claude', []), 'wsl:ubuntu')).toBeUndefined()
    // asked again next time, not taken as checked
    installed.mockClear()
    expect(await ensureInstalledAgents(folder)).toBe('wsl:ubuntu')
    expect(installed).toHaveBeenCalledTimes(1)
    expect(installedBin(findAgent('claude', []), 'wsl:ubuntu')).toBe('claude')
    vi.doUnmock('../src/renderer/src/state/workspace')
  })

  it('hookFor: a rejected hook info is asked again, and a WSL mission resumes once it answers', async () => {
    vi.resetModules()
    vi.doMock('../src/renderer/src/state/workspace', () => ({ workspace: { get: () => ({ customAgents: [], cheapModels: {} }) } }))
    vi.doMock('../src/renderer/src/dock/dockApi', () => ({ closePanel: vi.fn(), focusPanel: vi.fn(), getDockApi: vi.fn(), openPanel: vi.fn(), openTerminal: vi.fn() }))
    vi.doMock('../src/renderer/src/lib/terminals', () => ({ onTerminalEvent: vi.fn(), restartTerminal: vi.fn(), stopTerminal: vi.fn(), terminalCursor: vi.fn(), terminalStatus: vi.fn(), terminalTail: vi.fn() }))
    vi.doMock('../src/renderer/src/lib/sound', () => ({ playChime: vi.fn() }))
    vi.doMock('../src/renderer/src/state/phone', () => ({ phoneMissionAlert: vi.fn() }))
    vi.doMock('../src/renderer/src/state/worktreeRemovals', () => ({ removeWorktree: vi.fn() }))
    vi.doMock('../src/renderer/src/state/profiles', () => ({ getProfile: vi.fn(), profilesFor: vi.fn(), roleFor: vi.fn() }))
    vi.doMock('../src/renderer/src/state/missionKinds', () => ({ allKinds: () => [], getKind: vi.fn() }))
    const folder = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
    const wslInfo = { port: 1, token: 't', settingsPath: '/c/Users/ann/AppData/Roaming/sldev-io/claude-hooks-wsl-ubuntu.json' }
    const hookInfoAsk = vi.fn(async (f?: string) => (f ? wslInfo : { port: 1, token: 't', settingsPath: 'C:\\x.json' }))
    const mission = { id: 'm-1', title: 'T', prompt: 'p', root: folder, cwd: folder, options: { agent: 'claude' }, status: 'ended', sessionId: 'sess-1', createdAt: 1, updatedAt: 1 }
    api.project = { target: vi.fn(async () => ({ kind: 'wsl', distro: 'Ubuntu', version: 2 })), targetPaths: vi.fn() }
    api.agents = { installed: vi.fn(async () => ['claude']) }
    api.missions = { hookInfo: hookInfoAsk, lastReply: vi.fn(), onHook: vi.fn(), onMcp: vi.fn() }
    api.store = { get: vi.fn(async () => ({ missions: [mission] })), set: vi.fn(async () => undefined) }
    // the distro is cold while the app loads and on the first resume
    hookInfoAsk.mockImplementation(async (f?: string) => {
      if (f) throw new Error("Ubuntu didn't answer within 60 s (a WSL distro can take a while to start after wsl --shutdown or a reboot). Try again in a moment.")
      return { port: 1, token: 't', settingsPath: 'C:\\x.json' }
    })
    const { loadMissions, resumeWhenKnown } = await import('../src/renderer/src/state/missions')
    await loadMissions()
    await expect(resumeWhenKnown('m-1')).rejects.toThrow(/Couldn't read where this mission runs .*Ubuntu didn't answer within 60 s/)
    // warm now: asked again, and the resume names the distro's settings
    hookInfoAsk.mockImplementation(async (f?: string) => (f ? wslInfo : { port: 1, token: 't', settingsPath: 'C:\\x.json' }))
    const calls = hookInfoAsk.mock.calls.filter((c) => c[0]).length
    const argv = await resumeWhenKnown('m-1')
    expect(hookInfoAsk.mock.calls.filter((c) => c[0]).length).toBe(calls + 1)
    expect(argv).toContain('--resume')
    expect(argv?.[argv.indexOf('--settings') + 1]).toBe(wslInfo.settingsPath)
    // kept once answered
    await resumeWhenKnown('m-1')
    expect(hookInfoAsk.mock.calls.filter((c) => c[0]).length).toBe(calls + 1)
    vi.doUnmock('../src/renderer/src/state/workspace')
  })
})
