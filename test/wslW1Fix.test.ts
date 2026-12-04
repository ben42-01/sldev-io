import { execFileSync, spawn } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { EXEC_ARGS, shellArgv, toHost, toTarget, WSL_PATH_VAR, type WorkspaceTarget } from '../src/shared/workspaceTarget'
import { hostWorktrees, parseWorktrees } from '../src/shared/git'
import { pathResolver, setTargetResolver } from '../src/main/exec'
import { distroPath, distros, resetWslCaches } from '../src/main/wsl'
import { worktreeStatuses } from '../src/main/git'
import { dirSignature } from '../src/main/fs'

// The fixes after W1's review and QA (.sldev/runs/f-mx934xv88hh/fix.md).

const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')

describe('toHost keeps the UNC form of the folder git ran in', () => {
  it('gives \\\\wsl$, \\\\?\\UNC and forward-slash heads back as they came', () => {
    expect(toHost(ubuntu, '/home/ann/shop/x', { like: '\\\\wsl$\\Ubuntu\\home\\ann\\shop' })).toBe('\\\\wsl$\\Ubuntu\\home\\ann\\shop\\x')
    expect(toHost(ubuntu, '/home/ann', { like: '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\srv' })).toBe('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\ann')
    expect(toHost(ubuntu, '/home/ann', { like: '//wsl$/Ubuntu/srv' })).toBe('//wsl$/Ubuntu/home/ann')
    expect(toHost(ubuntu, '/', { like: '\\\\wsl$\\Ubuntu\\srv' })).toBe('\\\\wsl$\\Ubuntu')
  })

  it('keeps the distro spelling of the folder, and ignores a folder in another distro or on a drive', () => {
    expect(toHost(ubuntu, '/a', { like: '\\\\wsl$\\UBUNTU\\x' })).toBe('\\\\wsl$\\UBUNTU\\a')
    expect(toHost(ubuntu, '/a', { like: '\\\\wsl$\\Debian\\x' })).toBe('\\\\wsl.localhost\\Ubuntu\\a')
    expect(toHost(ubuntu, '/a', { like: 'C:\\work' })).toBe('\\\\wsl.localhost\\Ubuntu\\a')
    expect(toHost(ubuntu, '/mnt/c/x', { like: '\\\\wsl$\\Ubuntu\\x' })).toBe('C:\\x')
  })

  it('round-trips a \\\\wsl$ root through git: the main worktree is the root itself', () => {
    const root = '\\\\wsl$\\Ubuntu\\home\\ann\\shop'
    const z = ['worktree /home/ann/shop', 'HEAD abc', 'branch refs/heads/main', '', 'worktree /home/ann/.sldev-worktrees/shop/x', 'HEAD def', 'branch refs/heads/x', '', ''].join('\0')
    const list = hostWorktrees(parseWorktrees(z), (p) => toHost(ubuntu, p, { like: root }))
    expect(list[0].path).toBe(root)
    expect(list[1].path).toBe('\\\\wsl$\\Ubuntu\\home\\ann\\.sldev-worktrees\\shop\\x')
    expect(toTarget(ubuntu, list[1].path)).toBe('/home/ann/.sldev-worktrees/shop/x')
  })
})

describe('typed commands in WSL run as bash -c <command> after the exec script', () => {
  const tail = (command: string): string[] => {
    const a = shellArgv(ubuntu, command)!
    return a.slice(a.indexOf('-lc') + 1)
  }

  it('runs the command as typed, with the distro PATH from the prelude', () => {
    const out = execFileSync('bash', ['-c', ...tail('printf "%s|" "$PATH" a\\ b; echo $((1+2))')], { encoding: 'utf8', env: { ...process.env, [WSL_PATH_VAR]: '/usr/bin:/bin' } })
    expect(out).toBe('/usr/bin:/bin|a b|3\n')
    expect(tail('x')).toEqual([EXEC_ARGS, 'sldev', 'bash', '-c', 'x'])
  })

  it.skipIf(!existsSync('/proc/self/comm'))('execs a single command, so a kill reaches the command itself on any bash', async () => {
    const p = spawn('bash', ['-c', ...tail('sleep 30')], { stdio: 'ignore' })
    try {
      let comm = ''
      for (let i = 0; i < 50 && comm !== 'sleep'; i++) {
        await new Promise((r) => setTimeout(r, 50))
        comm = existsSync(`/proc/${p.pid}/comm`) ? readFileSync(`/proc/${p.pid}/comm`, 'utf8').trim() : ''
      }
      expect(comm).toBe('sleep')
    } finally {
      p.kill('SIGKILL')
    }
  })
})

describe('main: distros, PATH and worktree statuses', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-w1-fix-'))
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    mkdirSync(shop, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: shop })
    execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: shop })
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    resetWslCaches()
    setTargetResolver(null)
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('lists no distros, without an error, where WSL has none installed or no wsl.exe at all', async () => {
    on()
    set('FAKE_WSL_NONE', '1')
    expect(await distros()).toEqual([])
    resetWslCaches()
    set('FAKE_WSL_NONE', undefined)
    set('SLDEV_WSL_EXE', join(root, 'no-such-wsl.exe'))
    expect(await distros()).toEqual([])
  })

  it('reads a distro PATH again after a failed read instead of keeping the failure', async () => {
    on()
    const failing = join(root, 'failing-wsl')
    writeFileSync(failing, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    set('SLDEV_WSL_EXE', failing)
    expect(await distroPath('Ubuntu')).toBeNull()
    set('SLDEV_WSL_EXE', FAKE_WSL)
    expect(await distroPath('Ubuntu')).toMatch(/^\//)
  })

  it("reads a distro's worktree statuses from a repo that exists when the first one is gone", async () => {
    on()
    setTargetResolver(pathResolver(() => undefined))
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    const gone = join(root, 'Ubuntu', 'home', 'ann', 'gone')
    const st = await worktreeStatuses([
      { path: gone, branch: 'main', base: 'main', repo: gone },
      { path: shop, branch: 'main', base: 'main', repo: shop }
    ])
    expect(st[shop]).toEqual({ exists: true, modified: 0, untracked: 0, unmerged: 0 })
  })
})

describe('dirSignature for polled folders', () => {
  const root = mkdtempSync(join(tmpdir(), 'sldev-w1-sig-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it("ignores a subfolder's mtime (its own watcher reports what changes inside it)", async () => {
    const dir = mkdtempSync(join(root, 'sub-'))
    mkdirSync(join(dir, 'child'))
    const a = await dirSignature(dir)
    writeFileSync(join(dir, 'child', 'new.txt'), 'x')
    utimesSync(join(dir, 'child'), new Date(), new Date(Date.now() + 5000))
    expect(await dirSignature(dir)).toBe(a)
  })

  it('signs a big folder by names and types alone, and still sees an added file', async () => {
    const dir = mkdtempSync(join(root, 'big-'))
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}`), 'x')
    const a = await dirSignature(dir, 3)
    writeFileSync(join(dir, 'f0'), 'longer')
    expect(await dirSignature(dir, 3)).toBe(a)
    writeFileSync(join(dir, 'f9'), 'x')
    expect(await dirSignature(dir, 3)).not.toBe(a)
    expect(await dirSignature(dir)).not.toBe(await dirSignature(dir, 3))
  })
})
