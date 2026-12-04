import { exec as cpExec, execFileSync, spawn as cpSpawn } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { EXEC_ARGS, isWslPath, parseDistroList, parseDistroVersions, shellArgv, toHost, toTarget, wrapArgv, type WorkspaceTarget } from '../src/shared/workspaceTarget'
import { defaultShell, exec, execShell, pathResolver, ptyLaunch, setShellOverride, setTargetResolver, spawnShell } from '../src/main/exec'
import { cloneDistros, distroHome, distroPath, knownVersions, parseMarkedPath, projectTarget, resetWslCaches } from '../src/main/wsl'
import { run, uses } from '../src/main/git'
import { runCheck } from '../src/main/evals'
import { runSetup } from '../src/main/factory'
import { NASTY_PROMPTS } from './wslPrompts'

// QA for WSL W0: edges the first tests left open (path mapping, wsl.exe's UTF-16LE lists, argv that looks like
// wsl.exe's own options, the main modules that moved onto exec.ts, and the fake wsl.exe's own answers).

const local: WorkspaceTarget = { kind: 'local' }
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const utf16 = (text: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

describe('path mapping edges', () => {
  it('does not take look-alike hosts or a share without a distro for WSL', () => {
    expect(isWslPath('\\\\wsl.localhostX\\Ubuntu\\home')).toBeNull()
    expect(isWslPath('\\\\wsl.localhost.evil\\Ubuntu\\home')).toBeNull()
    expect(isWslPath('\\\\wslXlocalhost\\Ubuntu\\home')).toBeNull()
    expect(isWslPath('\\\\wsl$$\\Ubuntu\\home')).toBeNull()
    expect(isWslPath('\\\\wsl.localhost')).toBeNull()
    expect(isWslPath('\\\\wsl.localhost\\')).toBeNull()
    expect(isWslPath('\\wsl.localhost\\Ubuntu\\home')).toBeNull()
    expect(() => toTarget(ubuntu, '\\\\wsl.localhost\\')).toThrow(/can't be reached/)
  })

  it('collapses repeated separators', () => {
    expect(toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu\\\\home\\\\\\ann//repo')).toBe('/home/ann/repo')
    expect(toTarget(ubuntu, 'C:\\\\Users//ann\\')).toBe('/mnt/c/Users/ann')
  })

  it('matches the distro case-insensitively but never by prefix', () => {
    expect(toTarget({ kind: 'wsl', distro: 'ubuntu' }, '\\\\wsl.localhost\\UBUNTU\\x')).toBe('/x')
    expect(() => toTarget({ kind: 'wsl', distro: 'Ubuntu-22.04' }, '\\\\wsl.localhost\\Ubuntu\\x')).toThrow(/Ubuntu-22.04/)
    expect(() => toTarget({ kind: 'wsl', distro: 'Ubuntu' }, '\\\\wsl$\\Ubuntu2\\x')).toThrow(/Ubuntu2/)
  })

  it('keeps distro names with dots, dashes, underscores and digits', () => {
    const odd: WorkspaceTarget = { kind: 'wsl', distro: 'my_distro.v2-test' }
    expect(isWslPath('\\\\wsl$\\my_distro.v2-test\\srv')).toEqual({ distro: 'my_distro.v2-test', path: '/srv' })
    expect(toHost(odd, '/srv')).toBe('\\\\wsl.localhost\\my_distro.v2-test\\srv')
    expect(toTarget(odd, toHost(odd, '/srv/a b'))).toBe('/srv/a b')
  })

  it('throws for a drive-relative path, a relative path and a long-path prefix rather than guessing', () => {
    expect(() => toTarget(ubuntu, 'C:foo\\bar')).toThrow()
    expect(() => toTarget(ubuntu, 'repo')).toThrow()
    expect(() => toTarget(ubuntu, '.\\repo')).toThrow()
    expect(() => toTarget(ubuntu, '\\\\?\\C:\\Users\\ann')).toThrow()
  })

  it('passes a Linux absolute path through unchanged', () => {
    expect(toTarget(ubuntu, '/home/ann/repo')).toBe('/home/ann/repo')
    expect(toTarget(ubuntu, '/')).toBe('/')
  })

  it('maps every drive letter, upper or lower case, to /mnt/<lower> and back to <UPPER>:', () => {
    for (const d of ['a', 'C', 'z', 'Z']) {
      expect(toTarget(ubuntu, `${d}:\\x`)).toBe(`/mnt/${d.toLowerCase()}/x`)
      expect(toHost(ubuntu, `/mnt/${d.toLowerCase()}/x`)).toBe(`${d.toUpperCase()}:\\x`)
    }
    expect(toHost(ubuntu, '/mnt/c/')).toBe('C:\\')
    expect(toHost(ubuntu, '/mnt/cc/x')).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\cc\\x')
  })

  it('keeps spaces, non-ASCII, emoji and characters Windows paths allow but shells care about', () => {
    for (const name of ['a b', 'café', '漢字', '🚀 rocket', "it's", 'a&b', '$HOME', '100%', 'x;y', '(1)', '[x]', '{a,b}', '~ann']) {
      const linux = `/home/ann/${name}/file.txt`
      expect(toTarget(ubuntu, toHost(ubuntu, linux))).toBe(linux)
      expect(toTarget(ubuntu, `C:\\work\\${name}`)).toBe(`/mnt/c/work/${name}`)
    }
  })
})

describe('wrapArgv edges', () => {
  it("passes argv that looks like wsl.exe's own options through after --exec, untouched", () => {
    const argv = ['git', '--', '--exec', '-d', 'Debian', '--cd', '/etc', '-e', '-l', '-q', '--shutdown']
    const w = wrapArgv(ubuntu, argv, '\\\\wsl$\\Ubuntu\\repo')
    expect(w.args.slice(0, 9)).toEqual(['-d', 'Ubuntu', '--cd', '/repo', '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev'])
    expect(w.args.slice(9)).toEqual(argv)
  })

  it('never changes the caller\'s argv array', () => {
    const argv = ['claude', '-p', 'x']
    const copy = [...argv]
    wrapArgv(ubuntu, argv, '\\\\wsl$\\Ubuntu\\repo')
    wrapArgv(local, argv, '/repo')
    expect(argv).toEqual(copy)
    expect(wrapArgv(local, argv, '/repo').args).not.toBe(argv)
  })

  it('refuses an empty program name, even with arguments', () => {
    expect(() => wrapArgv(local, ['', 'x'], '/x')).toThrow('Nothing to run')
    expect(() => wrapArgv(ubuntu, ['', 'x'], undefined)).toThrow('Nothing to run')
  })

  it("throws for a folder in another distro or one WSL can't reach, so nothing runs in the wrong place", () => {
    expect(() => wrapArgv(ubuntu, ['git', 'status'], '\\\\wsl.localhost\\Debian\\repo')).toThrow(/Debian/)
    expect(() => wrapArgv(ubuntu, ['git', 'status'], '\\\\server\\share\\repo')).toThrow()
    expect(() => shellArgv(ubuntu, 'ls', '\\\\wsl.localhost\\Debian\\repo')).toThrow(/Debian/)
  })

  it('maps a drive folder to /mnt for --cd', () => {
    expect(wrapArgv(ubuntu, ['ls'], 'D:\\My Work\\app').args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--cd', '/mnt/d/My Work/app'])
  })

  it('keeps each nasty prompt one element in shellArgv too (the last element, after bash -c, unchanged)', () => {
    for (const p of NASTY_PROMPTS.filter(Boolean)) expect(shellArgv(ubuntu, p)!.slice(-4)).toEqual(['sldev', 'bash', '-c', p])
  })
})

describe('wsl.exe list output edges', () => {
  it('reads -l -q with a trailing NUL, LF only, surrounding spaces and an odd byte count', () => {
    expect(parseDistroList(utf16('Ubuntu\0\r\n'))).toEqual(['Ubuntu'])
    expect(parseDistroList(utf16('Ubuntu\nDebian\n', false))).toEqual(['Ubuntu', 'Debian'])
    expect(parseDistroList(utf16('  Ubuntu  \r\n\r\n\r\n'))).toEqual(['Ubuntu'])
    // a cut-off last byte (a pipe read mid-character) drops nothing before it
    const cut = utf16('Ubuntu\r\nDebian\r\n')
    expect(parseDistroList(cut.subarray(0, cut.length - 1))).toEqual(['Ubuntu', 'Debian'])
  })

  it('reads a single short BOM-less name as UTF-16LE, not as NUL-padded UTF-8', () => {
    expect(parseDistroList(Buffer.from('U', 'utf16le'))).toEqual(['U'])
    expect(parseDistroList(Buffer.from('Ub\r\n', 'utf16le'))).toEqual(['Ub'])
  })

  it('reads UTF-8 with a BOM and an empty buffer', () => {
    expect(parseDistroList(Buffer.from('\ufeffUbuntu\r\n', 'utf8'))).toEqual(['Ubuntu'])
    expect(parseDistroList(Buffer.alloc(0))).toEqual([])
    expect(parseDistroVersions(Buffer.alloc(0))).toEqual([])
  })

  it('reads -l -v when no row is the default and with wide column gaps', () => {
    const text = '  NAME      STATE           VERSION\r\n  Ubuntu    Stopped         2\r\n  Legacy                Running                1\r\n'
    expect(parseDistroVersions(utf16(text, false))).toEqual([
      { name: 'Ubuntu', version: 2, isDefault: false },
      { name: 'Legacy', version: 1, isDefault: false }
    ])
  })

  it('reads a default marker with no space after it, and a state of several localized words', () => {
    const text = '  NAME STATE VERSION\r\n*Ubuntu Wird gerade installiert 2\r\n'
    expect(parseDistroVersions(utf16(text))).toEqual([{ name: 'Ubuntu', version: 2, isDefault: true }])
  })

  it("gives nothing for -l -v's \"no installed distributions\" text", () => {
    const text =
      "Windows Subsystem for Linux has no installed distributions.\r\nYou can resolve this by installing a distribution with the instructions below:\r\n\r\nUse 'wsl.exe --list --online' to list available distributions\r\nand 'wsl.exe --install <Distro>' to install.\r\n"
    expect(parseDistroVersions(utf16(text))).toEqual([])
  })

  it('skips rows whose last column is not 1 or 2', () => {
    const text = '  NAME STATE VERSION\r\n  Ubuntu Running 3\r\n  Debian Running v2\r\n  Alpine Running 2\r\n'
    expect(parseDistroVersions(utf16(text))).toEqual([{ name: 'Alpine', version: 2, isDefault: false }])
  })
})

describe('local parity: shell commands and the default shell', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-qa-shell-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  afterEach(() => setShellOverride(null))

  /** factory.ts's runSetup shell call as it was before exec.ts (1.0.7). */
  const legacyExec = (command: string, opts: { timeout?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv }): Promise<{ code: unknown; killed: unknown; stdout: string; stderr: string }> =>
    new Promise((done) =>
      cpExec(command, { cwd: dir, windowsHide: true, ...opts }, (err, stdout, stderr) => done({ code: err?.code ?? null, killed: err?.killed ?? null, stdout, stderr }))
    )

  it.skipIf(process.platform === 'win32')('execShell runs a local command line exactly like child_process.exec did', async () => {
    const env = { ...process.env, CI: '1', QA_X: 'a b' }
    const cases: [string, { timeout?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv }][] = [
      ['echo "$QA_X $CI"; pwd; echo err >&2', { env }],
      ['echo out; exit 3', { env }],
      ['sldev-no-such-program-qa', {}],
      ['echo started; sleep 5', { timeout: 300 }],
      ['yes | head -c 100000', { maxBuffer: 1000 }]
    ]
    for (const [cmd, opts] of cases) {
      const r = await execShell(local, cmd, dir, opts)
      expect({ code: r.error?.code ?? null, killed: r.error?.killed ?? null, stdout: r.stdout, stderr: r.stderr }).toEqual(await legacyExec(cmd, opts))
    }
  })

  it.skipIf(process.platform === 'win32')('spawnShell runs locally in its own process group when detached', async () => {
    const child = spawnShell(local, 'echo "$CI"; ps -o pgid= -p $$', dir, { detached: true, env: { ...process.env, CI: '1' } })
    let out = ''
    child.stdout.on('data', (b: Buffer) => (out += b))
    expect(await new Promise((r) => child.on('close', r))).toBe(0)
    const [ci, pgid] = out.trim().split('\n')
    expect(ci).toBe('1')
    expect(Number(pgid)).toBe(child.pid)
  })

  it('keeps the default shell rules, override included', () => {
    expect(defaultShell('linux').args).toEqual(['-l'])
    const comspec = process.env.COMSPEC
    try {
      process.env.COMSPEC = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      expect(defaultShell('win32')).toEqual({ shell: 'pwsh.exe', args: [] })
      process.env.COMSPEC = 'C:\\Windows\\system32\\cmd.exe'
      expect(defaultShell('win32')).toEqual({ shell: 'powershell.exe', args: [] })
    } finally {
      if (comspec === undefined) delete process.env.COMSPEC
      else process.env.COMSPEC = comspec
    }
    setShellOverride('  /usr/bin/fish  ')
    expect(defaultShell('linux')).toEqual({ shell: '/usr/bin/fish', args: ['-l'] })
    expect(defaultShell('win32')).toEqual({ shell: '/usr/bin/fish', args: [] })
    setShellOverride('   ')
    expect(defaultShell('linux').shell).not.toBe('   ')
  })
})

describe.skipIf(process.platform === 'win32')('WSL edges through the fake wsl.exe', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const repoHost = '\\\\wsl.localhost\\Ubuntu\\repo'
  const toWsl = (cwd: string | undefined): WorkspaceTarget => {
    const w = cwd ? isWslPath(cwd) : null
    return w ? { kind: 'wsl', distro: w.distro } : local
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-qa-wsl-'))
    const repo = join(root, 'Ubuntu', 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'used.ts'), 'export const someName = 1\nconsole.log(someName)\n')
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    setTargetResolver(null)
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
  }

  it("parses the fake's own -l -q and -l -v answers", () => {
    on()
    expect(parseDistroList(execFileSync(FAKE_WSL, ['-l', '-q']))).toEqual(['Ubuntu', 'Ubuntu-22.04', 'Legacy'])
    expect(parseDistroVersions(execFileSync(FAKE_WSL, ['-l', '-v']))).toEqual([
      { name: 'Ubuntu', version: 2, isDefault: true },
      { name: 'Ubuntu-22.04', version: 2, isDefault: false },
      { name: 'Legacy', version: 1, isDefault: false }
    ])
  })

  it('passes exit codes through, and says when a program is missing inside the distro', async () => {
    on()
    expect(await exec(ubuntu, ['sh', '-c', 'echo e >&2; exit 3'], repoHost)).toMatchObject({ code: 3, stderr: 'e\n', killed: false })
    const missing = await exec(ubuntu, ['sldev-no-such-program-qa', 'x'], repoHost)
    expect(missing.code).toBe(127)
    expect(missing.stderr).toMatch(/sldev-no-such-program-qa: not found/)
  })

  it('fails with the distro error for a distro that is not installed', async () => {
    on()
    const r = await exec({ kind: 'wsl', distro: 'Debian' }, ['true'], '\\\\wsl.localhost\\Debian\\x')
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(/WSL_E_DISTRO_NOT_FOUND/)
  })

  it("kills the program in the distro on a timeout, and run() says it timed out like a local one", async () => {
    on()
    const started = Date.now()
    const r = await exec(ubuntu, ['sleep', '5'], repoHost, { timeout: 300 })
    // the exit code is wsl.exe's (the fake exits 128 after passing the signal on); `killed` is what callers read
    expect(r).toMatchObject({ killed: true, overflow: false })
    expect(r.code).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(3000)
    setTargetResolver(toWsl)
    expect((await run('sleep', ['5'], repoHost, 300)).stderr).toBe('sleep 5 timed out after 0 s')
  })

  it('reports too much output through WSL as overflow, keeping what came', async () => {
    on()
    const r = await exec(ubuntu, ['sh', '-c', 'yes | head -c 100000'], repoHost, { maxBuffer: 1000 })
    expect(r).toMatchObject({ code: 1, overflow: true })
    expect(r.stdout.length).toBeGreaterThan(0)
  })

  it('passes env from the caller into the distro', async () => {
    on()
    const r = await exec(ubuntu, ['sh', '-c', 'printf %s "$QA_VALUE"'], repoHost, { env: { ...process.env, QA_VALUE: 'a "b" $c' } })
    expect(r.stdout).toBe('a "b" $c')
  })

  it("finds uses through git grep in the distro, and nothing-found (exit 1) isn't an error", async () => {
    on()
    setTargetResolver(toWsl)
    const found = await uses(repoHost, ['someName'])
    expect(found.capped).toBe(false)
    expect(found.uses.map((u) => [u.path, u.line])).toEqual([
      ['used.ts', 1],
      ['used.ts', 2]
    ])
    expect(await uses(repoHost, ['nothingHasThisName'])).toEqual({ uses: [], capped: false })
  })

  it("gives empty uses, not a rejection, when the WSL target can't run here", async () => {
    set('SLDEV_WSL_ON_LINUX', undefined)
    setTargetResolver(toWsl)
    expect(await uses(repoHost, ['someName'])).toEqual({ uses: [], capped: false })
  })

  it('runs an eval check in the distro with CI=1, its exit code and output', async () => {
    on()
    setTargetResolver(toWsl)
    const r = await runCheck(repoHost, 'echo "ci=$CI in $(basename "$PWD")"; exit 2', 10_000)
    expect(r).toEqual({ code: 2, output: 'ci=1 in repo\n' })
  })

  it("kills a timed-out eval check in the distro (fake wsl.exe and what it started)", async () => {
    on()
    setTargetResolver(toWsl)
    const started = Date.now()
    const r = await runCheck(repoHost, 'echo before; sleep 20', 400)
    expect(r.timedOut).toBe(true)
    expect(r.output).toContain('before')
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it("returns an eval check's and a factory setup's refusal as a result when WSL can't run here", async () => {
    set('SLDEV_WSL_ON_LINUX', undefined)
    setTargetResolver(toWsl)
    expect(await runCheck(repoHost, 'true', 1000)).toEqual({ code: null, output: expect.stringMatching(/WSL projects need Windows/) })
    expect(await runSetup(repoHost, 'true')).toEqual({ ok: false, log: expect.stringMatching(/WSL projects need Windows/) })
  })

  it('runs a failing factory setup command in the distro with CI=1 (no marker written)', async () => {
    on()
    setTargetResolver(toWsl)
    const r = await runSetup(repoHost, 'echo "setup $CI"; false')
    expect(r.ok).toBe(false)
    expect(r.log).toContain('setup 1')
  })

  it('does not let an inherited wsl stand-in reach Linux without the switch, even with every other variable set', async () => {
    set('SLDEV_WSL_ON_LINUX', '0')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    await expect(exec(ubuntu, ['true'], repoHost)).rejects.toThrow(/WSL projects need Windows/)
    set('SLDEV_WSL_ON_LINUX', 'true')
    await expect(exec(ubuntu, ['true'], repoHost)).rejects.toThrow(/WSL projects need Windows/)
  })

  it('streams a long-running fake wsl.exe and stops it with kill()', async () => {
    on()
    const p = cpSpawn(FAKE_WSL, ['-d', 'Ubuntu', '--cd', '/repo', '--exec', 'sh', '-c', 'echo up; exec sleep 20'])
    await new Promise((r) => p.stdout.once('data', r))
    const started = Date.now()
    p.kill()
    await new Promise((r) => p.on('close', r))
    expect(Date.now() - started).toBeLessThan(3000)
    // node's start-up for the fake wsl.exe takes seconds when the whole suite loads every core; the kill is what's timed
  }, 20_000)
})

describe.skipIf(process.platform === 'win32')('W1: the distro caches (PATH, $HOME, versions) through the fake wsl.exe', () => {
  let root: string
  let bin: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const fakeHome = (): string => join(root, 'Ubuntu', 'root')
  // like Ubuntu's: .profile sources .bashrc, which returns early unless interactive, so only `bash -lic` sees nvm's PATH
  const bashrc = (body: string): void => {
    mkdirSync(fakeHome(), { recursive: true })
    writeFileSync(join(fakeHome(), '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(join(fakeHome(), '.bashrc'), `case $- in *i*) ;; *) return ;; esac\n${body}\n`)
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-w1-'))
    bin = join(root, 'nvm-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'sldev-only-on-nvm-path'), '#!/bin/sh\necho "found $1"\n', { mode: 0o755 })
    mkdirSync(join(root, 'Ubuntu', 'repo'), { recursive: true })
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    resetWslCaches()
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
  }
  const repo = '\\\\wsl.localhost\\Ubuntu\\repo'

  it('reads the PATH between its marks whatever the shell prints around it', () => {
    expect(parseMarkedPath('Welcome to Ubuntu\n__SLDEV_PATH__/a/bin:/usr/bin__SLDEV_PATH__\nbye')).toBe('/a/bin:/usr/bin')
    expect(parseMarkedPath('__SLDEV_PATH__/x__SLDEV_PATH__ __SLDEV_PATH__/y__SLDEV_PATH__')).toBe('/x')
    expect(parseMarkedPath('__SLDEV_PATH__/half')).toBeNull()
    expect(parseMarkedPath('__SLDEV_PATH__not a path__SLDEV_PATH__')).toBeNull()
    expect(parseMarkedPath('')).toBeNull()
  })

  it("starts a program found only on the distro's interactive PATH once that PATH is read", async () => {
    on()
    bashrc(`echo "motd: have a nice day"\nexport PATH="${bin}:$PATH"`)
    // bash -lc alone doesn't find it (nvm's case)
    expect((await exec(ubuntu, ['sldev-only-on-nvm-path', 'x'], repo)).code).toBe(127)
    const path = await distroPath('Ubuntu')
    expect(path?.split(':')[0]).toBe(bin)
    expect(await exec(ubuntu, ['sldev-only-on-nvm-path', 'a "b" $c'], repo)).toMatchObject({ code: 0, stdout: 'found a "b" $c\n' })
    expect((await execShell(ubuntu, 'sldev-only-on-nvm-path typed', repo)).stdout).toBe('found typed\n')
    const child = spawnShell(ubuntu, 'sldev-only-on-nvm-path spawned', repo)
    let out = ''
    child.stdout.on('data', (c: Buffer) => (out += c))
    await new Promise((r) => child.on('close', r))
    expect(out).toBe('found spawned\n')
    // the prompts stay byte for byte through the prelude
    const r = await exec(ubuntu, ['printf', '%s\\0', ...NASTY_PROMPTS], repo)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(NASTY_PROMPTS)
    // a typed pty command gets it too; an interactive shell builds its own
    const env = { ...(process.env as Record<string, string>) }
    expect(ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: repo, command: 'npm run dev' }, env).env?.SLDEV_WSL_PATH).toBe(path)
    expect(ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: repo }, env).env?.SLDEV_WSL_PATH).toBeUndefined()
    // read once
    expect(await distroPath('ubuntu')).toBe(path)
  })

  it('carries on without it when the read times out, and the project hint says so', async () => {
    on()
    bashrc('exec sleep 30')
    const started = Date.now()
    expect(await distroPath('Ubuntu', 500)).toBeNull()
    expect(Date.now() - started).toBeLessThan(5000)
    expect((await exec(ubuntu, ['sh', '-c', 'echo still runs'], repo)).stdout).toBe('still runs\n')
    // a failed read isn't kept: the hint reads again (failing fast now, as a .bashrc that exits before the PATH)
    bashrc('exit 0')
    expect(await projectTarget(join(root, 'Ubuntu', 'repo'))).toEqual({ kind: 'wsl', distro: 'Ubuntu', version: 2, pathNote: expect.stringMatching(/node, npm/) })
  })

  it("reads the distro user's $HOME as a host path", async () => {
    on()
    expect(await distroHome('Ubuntu')).toBe(fakeHome())
    await expect(distroHome('Debian')).rejects.toThrow(/Debian/)
  })

  it('lists only WSL 2 distros to clone into, and keeps a WSL 1 folder local with its hint', async () => {
    on()
    expect((await cloneDistros()).map((d) => d.name)).toEqual(['Ubuntu', 'Ubuntu-22.04'])
    expect(knownVersions()?.get('legacy')).toBe(1)
    const legacy = join(root, 'Legacy', 'srv', 'app')
    expect(await projectTarget(legacy)).toEqual({ kind: 'wsl', distro: 'Legacy', version: 1 })
    const resolve = pathResolver(knownVersions)
    expect(resolve(legacy)).toEqual(local)
    expect(resolve(join(root, 'Ubuntu', 'repo'))).toEqual(ubuntu)
    expect(await projectTarget('/home/ann/elsewhere')).toEqual({ kind: 'local' })
  })

  it('has no distros and resolves every folder local off Windows without the switch, and nothing throws', async () => {
    set('SLDEV_WSL_ON_LINUX', undefined)
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    expect(await cloneDistros()).toEqual([])
    const resolve = pathResolver(knownVersions)
    expect(resolve('\\\\wsl.localhost\\Ubuntu\\home\\ann')).toEqual(local)
    expect(resolve(join(root, 'Ubuntu', 'repo'))).toEqual(local)
    expect(await projectTarget('\\\\wsl.localhost\\Ubuntu\\home\\ann')).toEqual({ kind: 'local' })
    setTargetResolver(resolve)
    expect((await run('git', ['--version'], '\\\\wsl.localhost\\Ubuntu\\home\\ann')).stderr).not.toMatch(/WSL projects need Windows/)
    setTargetResolver(null)
  })
})
