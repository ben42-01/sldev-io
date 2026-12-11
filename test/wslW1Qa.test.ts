import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { WebContents } from 'electron'
import {
  EXEC_ARGS,
  isWslPath,
  parseDistroList,
  parseDistroVersions,
  shellArgv,
  targetForPath,
  toHost,
  toTarget,
  wrapArgv,
  WSL_PATH_VAR,
  type WorkspaceTarget
} from '../src/shared/workspaceTarget'
import { parseSections, SECTION, WORKTREE_STATUS_SCRIPT, worktreeStatusArgs, worktreeStatusesFromSections } from '../src/shared/git'
import type { WorktreeInfo } from '../src/shared/types'
import { exec, hostPath, pathOptions, pathResolver, setDistroPath, setTargetResolver } from '../src/main/exec'
import { distros, parseMarkedPath, projectTarget, resetWslCaches } from '../src/main/wsl'
import { worktreeStatuses } from '../src/main/git'
import { repoInfo } from '../src/main/github'
import { DirWatchers, POLL_MS } from '../src/main/fs'
import { NASTY_PROMPTS } from './wslPrompts'

// QA for WSL W1: edges the build's tests left open (the e2e test root, wsl.exe's UTF-16LE lists as they come from a
// real machine, nasty prompts and a nasty distro PATH through the new prelude, positional data in the Git view's
// distro scripts, polled watchers, and a gh that isn't in the distro).

const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const utf16 = (text: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

describe('test host root: mapping edges', () => {
  const R = '/tmp/sldev-root'
  const opts = { testRoot: R }

  it('reads a root given with trailing slashes like one without', () => {
    for (const testRoot of [`${R}/`, `${R}//`]) {
      expect(isWslPath(`${R}/Ubuntu/home/ann`, { testRoot })).toEqual({ distro: 'Ubuntu', path: '/home/ann' })
      expect(toHost(ubuntu, '/home/ann', { testRoot })).toBe(`${R}/Ubuntu/home/ann`)
      expect(toHost(ubuntu, `${R}/Ubuntu/x`, { testRoot })).toBe(`${R}/Ubuntu/x`)
    }
  })

  it('never takes a sibling folder whose name starts like the root for a distro path', () => {
    expect(isWslPath(`${R}2/Ubuntu/home`, opts)).toBeNull()
    expect(isWslPath(`${R}-old/Ubuntu/home`, opts)).toBeNull()
    expect(targetForPath(`${R}2/Ubuntu/home`, { wsl: true, ...opts })).toEqual({ kind: 'local' })
    // and toHost doesn't think it is already under the root
    expect(toHost(ubuntu, `${R}2/x`, opts)).toBe(`${R}/Ubuntu${R}2/x`)
  })

  it('has no distro for the root itself, and the distro folder alone is its /', () => {
    expect(isWslPath(R, opts)).toBeNull()
    expect(isWslPath(`${R}/`, opts)).toBeNull()
    expect(isWslPath(`${R}/Ubuntu`, opts)).toEqual({ distro: 'Ubuntu', path: '/' })
    expect(isWslPath(`${R}/Ubuntu/`, opts)).toEqual({ distro: 'Ubuntu', path: '/' })
    expect(toTarget(ubuntu, `${R}/Ubuntu`, opts)).toBe('/')
  })

  it('refuses a folder under the root whose name could not be a distro', () => {
    expect(isWslPath(`${R}/bad name/home`, opts)).toBeNull()
    expect(isWslPath(`${R}/a$b/home`, opts)).toBeNull()
    expect(isWslPath(`${R}/Ubuntu-22.04/home`, opts)).toEqual({ distro: 'Ubuntu-22.04', path: '/home' })
  })

  it("throws for another distro's folder under the root, so nothing runs in the wrong distro", () => {
    expect(() => toTarget(ubuntu, `${R}/Debian/home`, opts)).toThrow(/Debian/)
    expect(() => wrapArgv(ubuntu, ['ls'], `${R}/Debian/home`, opts)).toThrow(/Debian/)
  })

  it('maps every distro path under the root, /mnt/<drive> included (no drive letters in the test root)', () => {
    expect(toHost(ubuntu, '/mnt/c/Users/ann', opts)).toBe(`${R}/Ubuntu/mnt/c/Users/ann`)
    expect(toHost(ubuntu, '/', opts)).toBe(`${R}/Ubuntu`)
    expect(() => toHost(ubuntu, 'home/ann', opts)).toThrow(/absolute/)
  })

  it('round-trips spaces, non-ASCII and shell characters through the root', () => {
    for (const p of ['/home/ann/two words', '/home/ann/café 漢字 🚀', "/home/ann/$(id) `x` 'q' \"d\"", '/home/ann/-dash']) {
      const host = toHost(ubuntu, p, opts)
      expect(isWslPath(host, opts)).toEqual({ distro: 'Ubuntu', path: p })
      expect(toTarget(ubuntu, host, opts)).toBe(p)
    }
  })

  it('still reads real UNC paths with the root set, and writes them back as \\\\wsl.localhost', () => {
    expect(toTarget(ubuntu, '\\\\wsl$\\Ubuntu\\home\\ann', opts)).toBe('/home/ann')
    // without `like` (the folder git ran in), the host form of a path git printed is \\wsl.localhost
    expect(toHost(ubuntu, toTarget(ubuntu, '\\\\wsl$\\Ubuntu\\home\\ann'))).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann')
    expect(toTarget(ubuntu, '\\\\?\\UNC\\wsl$\\Ubuntu\\home\\ann')).toBe('/home/ann')
  })

  it('resolves by version whatever the case of the distro in the path', () => {
    const versions = new Map<string, 1 | 2>([['legacy', 1], ['ubuntu', 2]])
    expect(targetForPath('\\\\wsl$\\LEGACY\\srv', { wsl: true, versions })).toEqual({ kind: 'local' })
    expect(targetForPath('\\\\wsl.localhost\\uBuNtU\\srv', { wsl: true, versions })).toEqual({ kind: 'wsl', distro: 'uBuNtU' })
    expect(targetForPath('', { wsl: true, versions })).toEqual({ kind: 'local' })
    expect(targetForPath(undefined, { wsl: true, versions })).toEqual({ kind: 'local' })
    expect(targetForPath('C:\\Users\\ann', { wsl: true, versions })).toEqual({ kind: 'local' })
  })
})

describe('wsl.exe -l output as real machines write it', () => {
  const real = ['Ubuntu', 'docker-desktop', 'docker-desktop-data', 'Ubuntu-22.04', 'kali-linux', 'openSUSE-Tumbleweed', 'OracleLinux_9_1', 'Debian']

  it('reads a long -l -q (past the 200 bytes sniffed for UTF-16LE) without a BOM', () => {
    const many = [...real, ...Array.from({ length: 30 }, (_, i) => `distro-${i}`)]
    const buf = utf16(many.join('\r\n') + '\r\n', false)
    expect(buf.length).toBeGreaterThan(400)
    expect(parseDistroList(buf)).toEqual(many)
  })

  it('reads -l -q as a UTF-8 string of BOM-less UTF-16LE (NULs left in, no U+FFFD)', () => {
    expect(parseDistroList(utf16(real.join('\r\n') + '\r\n', false).toString('utf8'))).toEqual(real)
  })

  it('reads -l -q with a NUL-terminated last line and no trailing newline', () => {
    expect(parseDistroList(Buffer.concat([utf16('Ubuntu\r\nDebian'), Buffer.from([0, 0])]))).toEqual(['Ubuntu', 'Debian'])
  })

  it('reads -l -v with running distros, docker-desktop and a localized header, BOM-less', () => {
    const text = ['  NAME                   STATE           VERSION', '* Ubuntu                 Running         2', '  docker-desktop         Running         2', '  Legacy                 Stopped         1', '  docker-desktop-data    Gestoppt        2', ''].join('\r\n')
    expect(parseDistroVersions(utf16(text, false))).toEqual([
      { name: 'Ubuntu', version: 2, isDefault: true },
      { name: 'docker-desktop', version: 2, isDefault: false },
      { name: 'Legacy', version: 1, isDefault: false },
      { name: 'docker-desktop-data', version: 2, isDefault: false }
    ])
  })

  it('gives nothing for a localized "no distributions" -l -q message, with or without a BOM', () => {
    const msg = 'Für das Windows-Subsystem für Linux sind keine Distributionen installiert.\r\nVerteilungen können durch Aufrufen des Microsoft Store installiert werden:\r\nhttps://aka.ms/wslstore\r\n'
    expect(parseDistroList(utf16(msg))).toEqual([])
    expect(parseDistroList(utf16(msg, false))).toEqual([])
  })
})

describe('nasty prompts and a nasty distro PATH through the W1 prelude', () => {
  it('keeps each prompt one element after the fixed script, with the test root mapping --cd', () => {
    const testRoot = '/tmp/sldev-root'
    const cwd = `${testRoot}/Ubuntu/home/ann/it's "a" $(dir) \`x\``
    const c = wrapArgv(ubuntu, ['printf', '%s\\0', ...NASTY_PROMPTS], cwd, { testRoot, wslExe: '/fake/wsl.exe' })
    expect(c.file).toBe('/fake/wsl.exe')
    expect(c.args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--cd', "/home/ann/it's \"a\" $(dir) `x`"])
    expect(c.args.slice(4, 9)).toEqual(['--exec', 'bash', '-lc', EXEC_ARGS, 'sldev'])
    expect(c.args.slice(9)).toEqual(['printf', '%s\\0', ...NASTY_PROMPTS])
    expect(c.cwd).toBeUndefined()
  })

  it('leaves a typed command exactly as typed, the last element after bash -c', () => {
    for (const p of NASTY_PROMPTS) {
      const a = shellArgv(ubuntu, p, '\\\\wsl.localhost\\Ubuntu\\x')!
      expect(a.slice(-3)).toEqual(['bash', '-c', p])
    }
  })

  // the scripts themselves, run by a real bash (without -l, so the user's profile stays out of it)
  const bashExec = (env: Record<string, string>, ...argv: string[]): string =>
    execFileSync('bash', ['-c', EXEC_ARGS, 'sldev', ...argv], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1024 * 1024 })

  it('passes every prompt byte for byte through EXEC_ARGS, PATH set or not', () => {
    const printf = execFileSync('sh', ['-c', 'command -v printf || echo /usr/bin/printf'], { encoding: 'utf8' }).trim()
    for (const env of [{}, { [WSL_PATH_VAR]: '' }, { [WSL_PATH_VAR]: process.env.PATH ?? '/usr/bin:/bin' }]) {
      expect(bashExec(env, printf, '%s\\0', ...NASTY_PROMPTS).split('\0').slice(0, -1)).toEqual(NASTY_PROMPTS)
    }
  })

  it('never runs anything inside the PATH value: it is only ever assigned', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sldev-qa-path-'))
    try {
      const evil = `/usr/bin:/bin:$(touch ${dir}/pwned-subst):\`touch ${dir}/pwned-tick\`;touch ${dir}/pwned-semi`
      const out = bashExec({ [WSL_PATH_VAR]: evil }, '/usr/bin/env')
      expect(out.split('\n')).toContain(`PATH=${evil}`)
      expect(existsSync(join(dir, 'pwned-subst')) || existsSync(join(dir, 'pwned-tick')) || existsSync(join(dir, 'pwned-semi'))).toBe(false)
      const typed = execFileSync('bash', ['-c', EXEC_ARGS, 'sldev', 'bash', '-c', 'echo "$PATH"'], { encoding: 'utf8', env: { ...process.env, [WSL_PATH_VAR]: evil } })
      expect(typed).toBe(`${evil}\n`)
      expect(existsSync(join(dir, 'pwned-semi'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the shell PATH when the variable is empty', () => {
    expect(bashExec({ [WSL_PATH_VAR]: '', PATH: '/usr/bin:/bin' }, '/usr/bin/env').split('\n')).toContain('PATH=/usr/bin:/bin')
  })
})

describe('the Git view scripts with data that looks like shell', () => {
  it('ignores what a login shell prints before and after the sections', () => {
    const sec = (n: string, out: string, code = 0, err = ''): string => `${SECTION}<${n}>${out}${SECTION}</${n} ${code}>${err}${SECTION}.`
    const text = `Welcome to Ubuntu 24.04 LTS\n * Documentation: https://help.ubuntu.com\n${sec('repo', 'true\n')}${sec('status', '', 128, 'fatal: bad > thing\nline 2')}\nlogout\n`
    expect(parseSections(text)).toEqual({ repo: { out: 'true\n', code: 0, err: '' }, status: { out: '', code: 128, err: 'fatal: bad > thing\nline 2' } })
  })

  it.skipIf(process.platform === 'win32')('passes paths, bases and branches as data: no substitution, quotes or dashes misread', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sldev-qa-wtscript-'))
    const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=qa', ...a], { cwd, encoding: 'utf8' })
    try {
      const repo = join(dir, 'repo')
      mkdirSync(repo)
      git(repo, 'init', '-q', '-b', 'main')
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
      const nasty = 'x$(touch${IFS}PWNED)'
      const quoted = 'q\'"`touch${IFS}PWNED2`'
      const wt1 = join(dir, `wt $(touch ${dir}/pwned) 'a' "b"`)
      const wt2 = join(dir, 'wt-ünï `id`')
      git(repo, 'worktree', 'add', '-q', '-b', nasty, wt1)
      git(repo, 'worktree', 'add', '-q', '-b', quoted, wt2)
      git(wt1, 'commit', '-q', '--allow-empty', '-m', 'ahead')
      git(wt1, 'commit', '-q', '--allow-empty', '-m', 'ahead 2')
      writeFileSync(join(wt2, 'untracked.txt'), 'x')
      const infos: WorktreeInfo[] = [
        { path: wt1, branch: nasty, base: 'main', repo },
        { path: wt2, branch: quoted, base: 'main', repo },
        { path: join(dir, 'gone $(x)'), branch: 'main', base: 'main', repo }
      ]
      const out = execFileSync('bash', ['-c', WORKTREE_STATUS_SCRIPT, 'sldev', ...worktreeStatusArgs(infos, (p) => p)], { cwd: repo, encoding: 'utf8' })
      expect(worktreeStatusesFromSections(parseSections(out), infos)).toEqual({
        [wt1]: { exists: true, modified: 0, untracked: 0, unmerged: 2 },
        [wt2]: { exists: true, modified: 0, untracked: 1, unmerged: 0 },
        [infos[2].path]: { exists: false, modified: 0, untracked: 0, unmerged: 0 }
      })
      for (const f of ['pwned', join('repo', 'PWNED'), join('repo', 'PWNED2'), 'PWNED']) expect(existsSync(join(dir, f))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('main-side helpers', () => {
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    resetWslCaches()
    setTargetResolver(null)
  })

  it('reads the marked PATH only when it is one clean absolute line', () => {
    const M = '__SLDEV_PATH__'
    expect(parseMarkedPath(`${M}  /a:/b \t${M}`)).toBe('/a:/b')
    expect(parseMarkedPath(`${M}${M}`)).toBeNull()
    expect(parseMarkedPath(`${M}/a\r/b${M}`)).toBeNull()
    expect(parseMarkedPath(`${M}/a\0/b${M}`)).toBeNull()
    expect(parseMarkedPath(`${M}relative:/b${M}`)).toBeNull()
    expect(parseMarkedPath(`noise only ${M}`)).toBeNull()
  })

  it('maps only absolute paths a WSL target printed; local and relative stay as they are', () => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_E2E_WSL_ROOT', '/tmp/sldev-root')
    expect(hostPath({ kind: 'local' }, '/home/ann')).toBe('/home/ann')
    expect(hostPath(ubuntu, 'src/a.ts')).toBe('src/a.ts')
    expect(hostPath(ubuntu, '')).toBe('')
    expect(hostPath(ubuntu, '/home/ann')).toBe('/tmp/sldev-root/Ubuntu/home/ann')
  })

  it('ignores the test root without the switch, and a relative root with it', () => {
    set('SLDEV_E2E_WSL_ROOT', '/tmp/sldev-root')
    set('SLDEV_WSL_ON_LINUX', undefined)
    expect(pathOptions()).toEqual({})
    expect(pathResolver(() => undefined)('/tmp/sldev-root/Ubuntu/home')).toEqual({ kind: 'local' })
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_E2E_WSL_ROOT', 'relative/root')
    expect(pathOptions()).toEqual({})
    expect(pathResolver(() => undefined)('relative/root/Ubuntu/home')).toEqual({ kind: 'local' })
  })
})

describe.skipIf(process.platform === 'win32')('W1 main through the fake wsl.exe', () => {
  let root: string
  let log: string
  let failing: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const calls = (): string[][] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : [])
  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_LOG', log)
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-qa-w1-'))
    log = join(root, 'calls.log')
    failing = join(root, 'failing-wsl')
    writeFileSync(failing, '#!/bin/sh\necho "Wsl/Service/E_UNEXPECTED" >&2\nexit 1\n', { mode: 0o755 })
    mkdirSync(join(root, 'Ubuntu', 'home', 'ann', 'shop'), { recursive: true })
    mkdirSync(join(root, 'Ubuntu-22.04', 'home', 'bob', 'app'), { recursive: true })
    for (const r of [join(root, 'Ubuntu', 'home', 'ann', 'shop'), join(root, 'Ubuntu-22.04', 'home', 'bob', 'app')]) {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: r })
      execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=qa', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: r })
    }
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

  it('reads the distro list again after a failed read, and a project still opens as WSL 2 meanwhile', async () => {
    on()
    set('SLDEV_WSL_EXE', failing)
    await expect(distros()).rejects.toThrow(/E_UNEXPECTED/)
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    // the PATH read fails too (same broken wsl.exe): WSL 2 by default, with the note
    expect(await projectTarget(shop)).toMatchObject({ kind: 'wsl', distro: 'Ubuntu', version: 2, pathNote: expect.any(String) })
    set('SLDEV_WSL_EXE', FAKE_WSL)
    expect((await distros()).map((d) => d.name)).toEqual(['Ubuntu', 'Ubuntu-22.04', 'Legacy'])
  })

  it('asks for worktree statuses once per distro, mixing local, two distros and dash-prefixed names', async () => {
    on()
    setTargetResolver(pathResolver(() => undefined))
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    const app = join(root, 'Ubuntu-22.04', 'home', 'bob', 'app')
    const localRepo = mkdtempSync(join(tmpdir(), 'sldev-qa-local-'))
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: localRepo })
      execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=qa', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: localRepo })
      const infos: WorktreeInfo[] = [
        { path: shop, branch: 'main', base: 'main', repo: shop },
        { path: app, branch: 'main', base: 'main', repo: app },
        { path: localRepo, branch: 'main', base: 'main', repo: localRepo },
        { path: join(root, 'Ubuntu', 'home', 'ann', 'dash'), branch: '--output=/tmp/x', base: 'main', repo: shop }
      ]
      rmSync(log, { force: true })
      const st = await worktreeStatuses(infos)
      const c = calls()
      expect(c).toHaveLength(2)
      expect(c.map((x) => x[1]).sort()).toEqual(['Ubuntu', 'Ubuntu-22.04'])
      expect(c.flat()).not.toContain('--output=/tmp/x')
      expect(Object.keys(st).sort()).toEqual([app, localRepo, shop].sort())
      for (const p of [shop, app, localRepo]) expect(st[p]).toEqual({ exists: true, modified: 0, untracked: 0, unmerged: 0 })
    } finally {
      rmSync(localRepo, { recursive: true, force: true })
    }
  })

  it('makes no wsl.exe call when every worktree in a distro is filtered out', async () => {
    on()
    setTargetResolver(pathResolver(() => undefined))
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    rmSync(log, { force: true })
    expect(await worktreeStatuses([{ path: shop, branch: 'main', base: '-x', repo: shop }])).toEqual({})
    expect(calls()).toHaveLength(0)
  })

  it('hands the distro PATH to spawns as data: a nasty value is never run, and prompts stay byte for byte', async () => {
    on()
    const marker = join(root, 'pwned')
    const evil = `${process.env.PATH}:$(touch ${marker}):\`touch ${marker}\``
    setDistroPath('Ubuntu', evil)
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    const r = await exec(ubuntu, ['printf', '%s\\0', ...NASTY_PROMPTS], shop)
    expect(r.code).toBe(0)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(NASTY_PROMPTS)
    expect((await exec(ubuntu, ['sh', '-c', 'printf %s "$PATH"'], shop)).stdout).toBe(evil)
    expect(existsSync(marker)).toBe(false)
  })

  it("reports a gh missing from the distro as not installed, quickly, instead of hanging (decision 12)", async () => {
    on()
    setTargetResolver(pathResolver(() => undefined))
    const empty = join(root, 'empty-bin')
    mkdirSync(empty, { recursive: true })
    // the distro's PATH has no gh in it
    setDistroPath('Ubuntu', empty)
    const started = Date.now()
    const info = await repoInfo(join(root, 'Ubuntu', 'home', 'ann', 'shop'))
    expect(info).toMatchObject({ authed: false, repo: null, error: "The GitHub CLI (gh) isn't installed in the WSL distro Ubuntu." })
    expect(Date.now() - started).toBeLessThan(10000)
  })
})

describe('polled watchers: edges', () => {
  const root = mkdtempSync(join(tmpdir(), 'sldev-qa-watch-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const owner = (): { wc: WebContents; sent: string[] } => {
    const sent: string[] = []
    return { sent, wc: { isDestroyed: () => false, send: (_c: string, d: string) => sent.push(d) } as unknown as WebContents }
  }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  it('says once that a polled folder was deleted, then stays quiet, and never throws', async () => {
    const dir = mkdtempSync(join(root, 'gone-'))
    writeFileSync(join(dir, 'a'), 'x')
    const { wc, sent } = owner()
    const w = new DirWatchers(() => wc, () => true)
    w.watch(dir)
    await wait(300)
    rmSync(dir, { recursive: true, force: true })
    await wait(POLL_MS * 2 + 500)
    expect(sent).toEqual([dir])
    w.closeAll()
  }, 15000)

  it('keeps polling while one of two watchers is left, and sends nothing to a destroyed window', async () => {
    const dir = mkdtempSync(join(root, 'refs-'))
    const { wc, sent } = owner()
    let destroyed = false
    const w = new DirWatchers(() => ({ ...wc, isDestroyed: () => destroyed, send: wc.send }) as unknown as WebContents, () => true)
    w.watch(dir)
    w.watch(dir)
    w.unwatch(dir)
    await wait(300)
    writeFileSync(join(dir, 'one'), 'x')
    await wait(POLL_MS + 800)
    expect(sent).toEqual([dir])
    destroyed = true
    writeFileSync(join(dir, 'two'), 'x')
    await wait(POLL_MS + 800)
    expect(sent).toEqual([dir])
    w.closeAll()
  }, 15000)

  it('stops every poll on closeAll', async () => {
    const dir = mkdtempSync(join(root, 'close-'))
    const { wc, sent } = owner()
    const w = new DirWatchers(() => wc, () => true)
    w.watch(dir)
    await wait(300)
    w.closeAll()
    writeFileSync(join(dir, 'late'), 'x')
    await wait(POLL_MS + 800)
    expect(sent).toEqual([])
  }, 15000)
})
