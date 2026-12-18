import { execFile, execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, resolve, sep } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { PtyCreateOptions } from '../src/shared/types'
import { isWslPath, parseDistroList, type WorkspaceTarget } from '../src/shared/workspaceTarget'
import { defaultShell, exec, ptyLaunch, wslEnv, ptySpawn, setTargetResolver, spawnProcess, spawnShell, execShell, targetFor, type LaunchSystem } from '../src/main/exec'
import { resolveLaunch, windowsShellLaunch, type LaunchFs } from '../src/main/launch'
import { run } from '../src/main/git'
import { NASTY_PROMPTS } from './wslPrompts'

const local: WorkspaceTarget = { kind: 'local' }
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')

/** PtyManager.create's launch logic as it was before exec.ts (1.0.7), with the platform and files made swappable. */
function legacyLaunch(opts: PtyCreateOptions, env: Record<string, string>, platform: NodeJS.Platform, fs?: LaunchFs): { file: string; args: string[] | string; cwd: string } {
  const def = defaultShell(platform)
  let shell = opts.shell ?? def.shell
  let args: string[] | string = opts.args ?? (opts.shell ? [] : def.args)
  if (Array.isArray(opts.command)) {
    ;({ file: shell, args } = resolveLaunch(opts.command, env, platform, fs))
  } else if (opts.command) {
    if (platform === 'win32') {
      const ps = /(^|[\\/])(pwsh|powershell)(\.exe)?$/i.test(def.shell) ? def.shell : undefined
      ;({ file: shell, args } = windowsShellLaunch(opts.command, env, ps, fs))
    } else {
      args = ['-c', opts.command]
    }
  }
  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir()
  return { file: shell, args, cwd }
}

/** git.ts's run() as it was before exec.ts (1.0.7). */
function legacyRun(cmd: string, args: string[], cwd: string, timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) =>
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout,
        stderr: err?.killed ? `${cmd} ${args[0] ?? ''} timed out after ${Math.round(timeout / 1000)} s${stderr.trim() ? `\n${stderr}` : ''}` : stderr || (err ? String(err.message) : '')
      })
    )
  })
}

const files: Record<string, string> = {
  'C:\\npm\\codex.cmd': '@SETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
  'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
  'C:\\node\\node.exe': '',
  'C:\\cursor\\agent.cmd': '@echo off\r\npowershell.exe -NoProfile -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*\r\n',
  'C:\\cursor\\versions\\2026.10.22-27dcf5f\\node.exe': '',
  'C:\\cursor\\versions\\2026.10.22-27dcf5f\\index.js': '',
  'C:\\tools\\claude.exe': '',
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe': ''
}
const winFs: LaunchFs = {
  isFile: (p) => p in files,
  read: (p) => {
    if (!(p in files)) throw new Error('ENOENT')
    return files[p]
  },
  list: (dir) => [...new Set(Object.keys(files).filter((f) => f.startsWith(dir + '\\')).map((f) => f.slice(dir.length + 1).split('\\')[0]))]
}
// a Unix machine's PATH lookup, so the Unix cases also run on a Windows test machine (no sh there)
const unixFs: LaunchFs = { isFile: (p) => p === '/bin/sh', read: () => { throw new Error('ENOENT') }, list: () => [] }
const winEnv = { Path: 'C:\\npm;C:\\node;C:\\tools;C:\\cursor', ComSpec: 'C:\\Windows\\system32\\cmd.exe', SystemRoot: 'C:\\Windows' }

describe('local parity: ptyLaunch', () => {
  const cwd = tmpdir()
  const base = { cols: 80, rows: 24, cwd }
  const cases: [string, PtyCreateOptions, Record<string, string>, LaunchSystem][] = [
    ['a plain argv', { ...base, command: ['sh', '-c', 'echo "$1"', 'x', 'say "hi"\nthere'] }, { PATH: '/usr/bin:/bin' }, { platform: 'linux', fs: unixFs }],
    ['a Windows .cmd shim', { ...base, command: ['codex', 'exec', NASTY_PROMPTS[0]] }, winEnv, { platform: 'win32', fs: winFs }],
    ['a versioned launcher', { ...base, command: ['agent', '-p', 'line\nbreak'] }, winEnv, { platform: 'win32', fs: winFs }],
    ['a Windows .exe', { ...base, command: ['claude', '-p', '%PATH% "q"'] }, winEnv, { platform: 'win32', fs: winFs }],
    ['a .ps1 command', { ...base, command: '.\\deploy.ps1 -Env prod' }, winEnv, { platform: 'win32', fs: winFs }],
    ['a cmd.exe command', { ...base, command: 'npm ci && npm test' }, winEnv, { platform: 'win32', fs: winFs }],
    ['a string command on Unix', { ...base, command: 'npm run dev -- --port 3000' }, {}, { platform: 'linux' }],
    ['the default shell on Unix', { ...base }, {}, { platform: 'linux' }],
    ['the default shell on Windows', { ...base }, winEnv, { platform: 'win32', fs: winFs }],
    ['a chosen shell', { ...base, shell: '/bin/zsh', args: ['-i'] }, {}, { platform: 'linux' }],
    ['a folder that is gone', { ...base, cwd: join(tmpdir(), 'sldev-no-such-dir-x') }, {}, { platform: 'linux' }],
    ['no folder', { cols: 80, rows: 24 }, {}, { platform: 'darwin' }]
  ]
  for (const [name, opts, env, sys] of cases) {
    it(`launches ${name} exactly as before`, () => {
      expect(ptyLaunch(local, opts, env, sys)).toEqual(legacyLaunch(opts, env, sys.platform!, sys.fs))
    })
  }

  it('still unwraps a .cmd shim to node and its script', () => {
    const l = ptyLaunch(local, { ...base, command: ['codex', 'exec', 'hi'] }, winEnv, { platform: 'win32', fs: winFs })
    expect(l.file).toBe('C:\\node\\node.exe')
    expect(l.args).toBe('C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js exec hi')
  })
})

describe('local parity: run()', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-exec-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it.skipIf(process.platform === 'win32')('gives the same result for success, exit codes, a missing program and a timeout', async () => {
    const calls: [string, string[], number?][] = [
      ['sh', ['-c', 'echo out; echo err >&2']],
      ['sh', ['-c', 'echo out; echo err >&2; exit 3']],
      ['sh', ['-c', 'exit 4']],
      ['sldev-no-such-program', ['x']],
      ['sh', ['-c', 'echo partial >&2; sleep 5'], 300],
      ['sleep', ['5'], 300]
    ]
    for (const [cmd, args, timeout] of calls) {
      expect(await run(cmd, args, dir, timeout)).toEqual(await legacyRun(cmd, args, dir, timeout))
    }
    expect(await run('sldev-no-such-program', [], dir)).toEqual({ code: 1, stdout: '', stderr: 'spawn sldev-no-such-program ENOENT' })
    expect((await run('sleep', ['5'], dir, 300)).stderr).toBe('sleep 5 timed out after 0 s')
  })

  it.skipIf(process.platform === 'win32')("resolves (no longer rejects) when the program can't be started at all", async () => {
    // before exec.ts, execFile's own throw (an argument with a NUL) rejected run(); now it is an ordinary failure
    await expect(legacyRun('git', ['a\0b'], dir)).rejects.toThrow(/null bytes/)
    expect(await run('git', ['a\0b'], dir)).toEqual({ code: 1, stdout: '', stderr: expect.stringMatching(/null bytes/) })
  })

  it.skipIf(process.platform === 'win32')('tells a timeout and too much output apart from an exit code', async () => {
    const big = await exec(local, ['sh', '-c', 'yes | head -c 100000; exit 1'], dir, { maxBuffer: 1000 })
    expect(big).toMatchObject({ code: 1, overflow: true })
    expect(big.stdout.length).toBeGreaterThan(0)
    const slow = await exec(local, ['sleep', '5'], dir, { timeout: 200 })
    expect(slow).toMatchObject({ code: 1, killed: true, overflow: false })
    const one = await exec(local, ['sh', '-c', 'exit 1'], dir)
    expect(one).toMatchObject({ code: 1, killed: false, overflow: false })
    expect(one.error?.code).toBe(1)
  })
})

describe('the spawn guard', () => {
  it('src/main starts processes only through exec.ts', () => {
    const hits: string[] = []
    const scan = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) scan(p)
        else if (p.endsWith('.ts') && e.name !== 'exec.ts') {
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              // forward slashes on Windows too, so the allow-list below reads the same everywhere
              // `.exec(` is a RegExp or sqlite call (and exec.ts's own exec, called as proc.exec)
              if (/child_process|node-pty'|\bspawn\(|\bspawnSync\(|\bexecFile\(|\bexecFileSync\(|\bexecSync\(|\bfork\(|(?<!\.)\bexec\(/.test(line)) hits.push(`${p.split(sep).join('/')}:${i + 1}: ${line.trim()}`)
            })
        }
      }
    }
    scan('src/main')
    // hideForkedWindows wraps the fork it is handed; it never starts anything itself
    expect(hits.filter((h) => !/^src\/main\/pty\.ts:\d+: .*\breturn fork\(modulePath, /.test(h))).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('WSL through the fake wsl.exe', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const repoHost = '\\\\wsl.localhost\\Ubuntu\\repo'

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-'))
    const repo = join(root, 'Ubuntu', 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'a b.txt'), 'x')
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

  it('runs git in the distro and gets its real output', async () => {
    on()
    const r = await exec(ubuntu, ['git', 'status', '--porcelain'], repoHost)
    expect(r).toMatchObject({ code: 0, stdout: '?? "a b.txt"\n', killed: false })
  })

  it("reaches run() through the target resolver, and the default resolver keeps every folder local", async () => {
    on()
    expect(targetFor(repoHost, 'app')).toEqual(local)
    setTargetResolver((cwd) => {
      const w = cwd ? isWslPath(cwd) : null
      return w ? { kind: 'wsl', distro: w.distro } : local
    })
    expect(targetFor(repoHost, 'app')).toEqual(ubuntu)
    expect(targetFor(repoHost, 'run')).toEqual(ubuntu)
    expect(await run('git', ['status', '--porcelain'], repoHost)).toEqual({ code: 0, stdout: '?? "a b.txt"\n', stderr: '' })
    expect((await run('git', ['no-such-command'], repoHost)).code).not.toBe(0)
  })

  it('streams output through spawnProcess', async () => {
    on()
    const p = spawnProcess(ubuntu, ['sh', '-c', 'echo one; sleep 0.4; echo two'], repoHost)
    const chunks: string[] = []
    let beforeExit = 0
    p.stdout.on('data', (c: Buffer) => chunks.push(c.toString()))
    const code = await new Promise<number | null>((resolve) => {
      p.stdout.once('data', () => (beforeExit = chunks.length))
      p.on('close', resolve)
    })
    expect(code).toBe(0)
    expect(chunks.join('')).toBe('one\ntwo\n')
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(beforeExit).toBe(1)
  })

  it('runs typed command lines in the distro shell', async () => {
    on()
    const r = await execShell(ubuntu, 'pwd; echo "$((1+2))" | cat', repoHost)
    expect(r.error).toBeNull()
    expect(r.stdout).toBe(`${join(root, 'Ubuntu', 'repo')}\n3\n`)
    const child = spawnShell(ubuntu, 'exit 7', repoHost)
    expect(await new Promise((resolve) => child.on('close', resolve))).toBe(7)
  })

  it('passes every prompt byte for byte with --exec', async () => {
    on()
    const r = await exec(ubuntu, ['printf', '%s\\0', ...NASTY_PROMPTS], repoHost)
    expect(r.code).toBe(0)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(NASTY_PROMPTS)
  })

  it('passes every prompt byte for byte through ptyLaunch and node-pty', async () => {
    on()
    const out = join(root, 'pty-out.bin')
    const env = { ...(process.env as Record<string, string>) }
    const l = ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: repoHost, command: ['sh', '-c', 'printf "%s\\0" "$@" > "$0"', out, ...NASTY_PROMPTS] }, env)
    expect(l.file).toBe(FAKE_WSL)
    expect(l.cwd).toBe(homedir())
    const proc = ptySpawn(l.file, l.args, { name: 'xterm-256color', cols: 80, rows: 24, cwd: l.cwd, env })
    const code = await new Promise<number>((resolve) => proc.onExit(({ exitCode }) => resolve(exitCode)))
    expect(code).toBe(0)
    expect(readFileSync(out, 'utf8').split('\0').slice(0, -1)).toEqual(NASTY_PROMPTS)
  })

  it("shows why --exec: after -- the distro's shell parses the prompt again", async () => {
    on()
    const viaShell = await new Promise<string>((resolve) =>
      execFile(FAKE_WSL, ['-d', 'Ubuntu', '--cd', '/repo', '--', 'printf', '%s\\0', '$HOME'], { env: { ...process.env, SHELL: '/bin/sh' } }, (_e, stdout) => resolve(stdout))
    )
    expect(viaShell).not.toBe('$HOME\0')
    const viaExec = await exec(ubuntu, ['printf', '%s\\0', '$HOME'], repoHost)
    expect(viaExec.stdout).toBe('$HOME\0')
  })

  it('lists the fake distros in UTF-16LE, and exec()\'s UTF-8 string of that still parses', async () => {
    on()
    const out = execFileSync(FAKE_WSL, ['-l', '-v'])
    expect([out[0], out[1]]).toEqual([0xff, 0xfe])
    const r = await exec(local, [FAKE_WSL, '-l', '-q'], undefined)
    expect(parseDistroList(r.stdout)).toEqual(['Ubuntu', 'Ubuntu-22.04', 'Legacy'])
  })

  it('passes only the variables WSLENV names into the distro, and names what the caller added', async () => {
    on()
    set('QA_HOST_ONLY', 'host')
    const show = ['sh', '-c', 'printf "%s|%s|%s|%s" "$QA_HOST_ONLY" "$QA_ADDED" "$GIT_TERMINAL_PROMPT" "$WSL_DISTRO_NAME"']
    // the fake, like wsl.exe, drops what WSLENV doesn't list
    expect((await exec(ubuntu, show, repoHost)).stdout).toBe('|||Ubuntu')
    expect((await exec(ubuntu, show, repoHost, { env: { ...process.env, QA_ADDED: 'a b' } })).stdout).toBe('|a b||Ubuntu')
    setTargetResolver(() => ubuntu)
    expect((await run('sh', show.slice(1), repoHost)).stdout).toBe('||0|Ubuntu')
    const child = spawnShell(ubuntu, 'printf %s "$QA_ADDED"', repoHost, { env: { ...process.env, QA_ADDED: 'x' } })
    let out = ''
    child.stdout.on('data', (c: Buffer) => (out += c))
    await new Promise((resolve) => child.on('close', resolve))
    expect(out).toBe('x')
    expect((await execShell(ubuntu, 'printf %s "$QA_ADDED"', repoHost, { env: { ...process.env, QA_ADDED: 'y' } })).stdout).toBe('y')
  })

  it('builds WSLENV from the additions only, keeping what it already lists', () => {
    on()
    set('WSLENV', 'USERPROFILE/p')
    set('QA_SAME', 'same')
    expect(wslEnv(undefined)).toBeUndefined()
    const plain = { ...process.env }
    expect(wslEnv(plain)).toBe(plain)
    const env = wslEnv({ ...process.env, QA_SAME: 'same', CI: '1', PATH: '/elsewhere', HOME: '/h', MISSION: 'm1' })!
    expect(env.WSLENV).toBe('USERPROFILE/p:CI/u:MISSION/u')
    expect(wslEnv({ ...process.env, WSLENV: 'CI/u', CI: '1' })!.WSLENV).toBe('CI/u')
    const l = ptyLaunch(ubuntu, { cols: 80, rows: 24, command: ['true'] }, { ...(process.env as Record<string, string>), SLDEV_MISSION_ID: 'm1' }, {})
    expect(l.env?.WSLENV).toBe('USERPROFILE/p:SLDEV_MISSION_ID/u')
  })

  it('refuses a WSL target on Linux without SLDEV_WSL_ON_LINUX, before running anything', async () => {
    set('SLDEV_WSL_ON_LINUX', undefined)
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    const msg = /WSL projects need Windows/
    await expect(exec(ubuntu, ['git', 'status'], repoHost)).rejects.toThrow(msg)
    expect(() => spawnProcess(ubuntu, ['git', 'status'], repoHost)).toThrow(msg)
    expect(() => spawnShell(ubuntu, 'ls', repoHost)).toThrow(msg)
    await expect(execShell(ubuntu, 'ls', repoHost)).rejects.toThrow(msg)
    expect(() => ptyLaunch(ubuntu, { cols: 80, rows: 24, cwd: repoHost, command: ['ls'] }, {})).toThrow(msg)
    setTargetResolver(() => ubuntu)
    expect(await run('git', ['status'], repoHost)).toEqual({ code: 1, stdout: '', stderr: expect.stringMatching(msg) })
  })

  it('needs an absolute SLDEV_WSL_EXE with the Linux switch', async () => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', undefined)
    await expect(exec(ubuntu, ['true'], repoHost)).rejects.toThrow(/SLDEV_WSL_EXE/)
    set('SLDEV_WSL_EXE', 'wsl.exe')
    await expect(exec(ubuntu, ['true'], repoHost)).rejects.toThrow(/SLDEV_WSL_EXE/)
  })
})

describe.skipIf(process.platform === 'win32')('docker through a fake docker CLI', () => {
  let bin: string
  let project: string
  const dev = (): WorkspaceTarget => ({ kind: 'docker', container: 'dev-1', user: '1000:1000', mounts: [{ host: project, inside: '/workspace' }] })
  // the fake prints each argument on a line, then what the docker CLI would hand the container for each -e NAME
  const FAKE = `#!/bin/sh
for a; do printf 'arg:%s\\n' "$a"; done
prev=
for a; do [ "$prev" = -e ] && printf 'env:%s=%s\\n' "$a" "$(printenv "$a")"; prev=$a; done
exit 0
`
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), 'sldev-docker-'))
    bin = join(root, 'bin')
    project = join(root, 'shop')
    mkdirSync(bin)
    mkdirSync(join(project, 'pkg'), { recursive: true })
    writeFileSync(join(bin, 'docker'), FAKE, { mode: 0o755 })
  })
  const envWith = (extra: Record<string, string>): NodeJS.ProcessEnv => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra })
  const args = (out: string): string[] => out.split('\n').filter((l) => l.startsWith('arg:')).map((l) => l.slice(4))
  const envs = (out: string): string[] => out.split('\n').filter((l) => l.startsWith('env:')).map((l) => l.slice(4))
  const SECRET = 's3cr3t-token'

  it('exec(): docker exec -i with the user, the folder inside and only the names of the variables it adds', async () => {
    const r = await exec(dev(), ['git', 'status'], join(project, 'pkg'), { env: envWith({ SLDEV_HOOK_TOKEN: SECRET, GIT_TERMINAL_PROMPT: '0' }) })
    expect(r.code).toBe(0)
    expect(args(r.stdout)).toEqual(['exec', '-i', '-u', '1000:1000', '-w', '/workspace/pkg', '-e', 'SLDEV_HOOK_TOKEN', '-e', 'GIT_TERMINAL_PROMPT', 'dev-1', 'git', 'status'])
    expect(args(r.stdout).join(' ')).not.toContain(SECRET)
    expect(envs(r.stdout)).toEqual([`SLDEV_HOOK_TOKEN=${SECRET}`, 'GIT_TERMINAL_PROMPT=0'])
  })

  it('spawnProcess(), execShell() and spawnShell() wrap the same way, typed commands through sh -lc', async () => {
    const env = envWith({ CI: '1' })
    const p = spawnProcess(dev(), ['ls'], project, { env })
    let out = ''
    p.stdout.on('data', (c: Buffer) => (out += c))
    await new Promise((resolve) => p.on('close', resolve))
    expect(args(out)).toEqual(['exec', '-i', '-u', '1000:1000', '-w', '/workspace', '-e', 'CI', 'dev-1', 'ls'])
    const s = await execShell(dev(), 'npm test | cat', project, { env })
    expect(s.error).toBeNull()
    expect(args(s.stdout)).toEqual(['exec', '-i', '-u', '1000:1000', '-w', '/workspace', '-e', 'CI', 'dev-1', 'sh', '-lc', 'npm test | cat'])
    const child = spawnShell(dev(), 'exit 3', project, { env })
    let shOut = ''
    child.stdout.on('data', (c: Buffer) => (shOut += c))
    await new Promise((resolve) => child.on('close', resolve))
    expect(args(shOut).slice(-3)).toEqual(['sh', '-lc', 'exit 3'])
  })

  it('ptyLaunch(): docker exec -it, names for what the terminal adds, the values only in the env', () => {
    const env = { ...(process.env as Record<string, string>), TERM: 'xterm-256color', SLDEV_MISSION_ID: 'm1', SLDEV_HOOK_TOKEN: SECRET }
    const l = ptyLaunch(dev(), { cols: 80, rows: 24, cwd: project, command: ['claude', '--settings', '/x.json'] }, env, { platform: 'linux' })
    const names = Object.keys(env).filter((k) => env[k] !== process.env[k])
    expect(l.args).toEqual(['exec', '-i', '-t', '-u', '1000:1000', '-w', '/workspace', ...names.flatMap((n) => ['-e', n]), 'dev-1', 'claude', '--settings', '/x.json'])
    expect(names).toContain('SLDEV_HOOK_TOKEN')
    expect((l.args as string[]).join(' ')).not.toContain(SECRET)
    expect(l.env?.SLDEV_HOOK_TOKEN).toBe(SECRET)
    const sh = ptyLaunch(dev(), { cols: 80, rows: 24, cwd: project }, env, { platform: 'linux' })
    expect((sh.args as string[]).slice(0, 3)).toEqual(['exec', '-i', '-t'])
    expect((sh.args as string[]).slice(-3, -1)).toEqual(['sh', '-lc'])
  })

  it('refuses a folder outside the mounts before running anything', async () => {
    await expect(exec(dev(), ['ls'], tmpdir())).rejects.toThrow('mounts')
    expect(() => spawnShell(dev(), 'ls', tmpdir())).toThrow('mounts')
  })
})
