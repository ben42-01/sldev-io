// QA for WSL W3: edges the build's tests left open. Path mapping with a drive mount root other than /mnt/, samePath on
// spellings git and the app really produce, wsl.exe's UTF-16LE lists with the distro names W3 keys files by, nasty
// prompts through wrapArgv with a drive root and through the fake wsl.exe, gh's messages for the answers a distro
// gives, and the editor argv for awkward file names.
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { EXEC_ARGS, driveRootOf, onWindowsDrive, parseDistroList, parseDistroVersions, parseFoundCommands, samePath, shellArgv, toHost, toTarget, windowsSlashes, wrapArgv, type WorkspaceTarget } from '@shared/workspaceTarget'
import { authStatusProblem, ghCallProblem, ghProblemMessage } from '@shared/github'
import { editorDiff, editorLaunch, terminalGotoCommand } from '@shared/editors'
import { exec, pathOptions, setTargetResolver } from '../src/main/exec'
import { distroEnv, distroEnvReady, parseDistroEnv, resetWslCaches } from '../src/main/wsl'
import { wslHooksFile } from '../src/main/hooks'
import { NASTY_PROMPTS } from './wslPrompts'

const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const local: WorkspaceTarget = { kind: 'local' }
const M = '__SLDEV_PATH__'
const utf16 = (text: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

describe('drive mount root: mapping edges', () => {
  it('a nested root maps through it, and the default /mnt/<x> is then an ordinary folder', () => {
    const o = { driveRoot: '/mnt/wsl/' }
    expect(toTarget(ubuntu, 'C:\\Users\\ann', o)).toBe('/mnt/wsl/c/Users/ann')
    expect(toHost(ubuntu, '/mnt/wsl/c/Users/ann', o)).toBe('C:\\Users\\ann')
    expect(toHost(ubuntu, '/mnt/c/Users/ann', o)).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Users\\ann')
    expect(onWindowsDrive('/mnt/wsl/d/npm/claude', '/mnt/wsl/')).toBe(true)
    expect(onWindowsDrive('/mnt/c/npm/claude', '/mnt/wsl/')).toBe(false)
  })

  it('with root /, a drive letter folder is case-sensitive like /mnt/C was', () => {
    expect(toHost(ubuntu, '/C/x', { driveRoot: '/' })).toBe('\\\\wsl.localhost\\Ubuntu\\C\\x')
    expect(toHost(ubuntu, '/cc/x', { driveRoot: '/' })).toBe('\\\\wsl.localhost\\Ubuntu\\cc\\x')
    expect(toHost(ubuntu, '/', { driveRoot: '/' })).toBe('\\\\wsl.localhost\\Ubuntu\\')
    expect(onWindowsDrive('/C/x', '/')).toBe(false)
  })

  it('round-trips drive paths with spaces, unicode and a lowercase drive under any root', () => {
    for (const driveRoot of [undefined, '/', '/mnt/', '/win/', '/mnt/wsl/']) {
      const o = driveRoot ? { driveRoot } : {}
      for (const host of ['C:\\Program Files\\sldev io\\sldev-io.exe', 'D:\\Ünïcode 漢字\\a b', 'E:\\']) {
        expect(toHost(ubuntu, toTarget(ubuntu, host, o), o)).toBe(host)
      }
      expect(toTarget(ubuntu, 'c:\\x', o)).toBe(`${driveRootOf(driveRoot)}c/x`)
    }
  })

  it('the root never applies to a UNC path or a local target', () => {
    const o = { driveRoot: '/' }
    expect(toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\x', o)).toBe('/mnt/c/x')
    expect(toTarget(ubuntu, '\\\\wsl$\\Ubuntu\\c\\x', o)).toBe('/c/x')
    expect(toHost(local, '/c/x', o)).toBe('/c/x')
  })

  it('a root that is a prefix of another folder name only matches whole folders', () => {
    expect(toHost(ubuntu, '/mntx/c/a', { driveRoot: '/mnt/' })).toBe('\\\\wsl.localhost\\Ubuntu\\mntx\\c\\a')
    expect(onWindowsDrive('/mntx/c/a', '/mnt/')).toBe(false)
    expect(onWindowsDrive('/mnt/cx/a', '/mnt/')).toBe(false)
  })

  it('agents found on a Windows drive under the root are dropped, CRLF lines and missing paths kept as before', () => {
    const out = 'claude\t/c/Users/ann/AppData/Roaming/npm/claude\r\ncodex\t/home/ann/.local/bin/codex\r\ngemini\r\n'
    expect(parseFoundCommands(out, ['claude', 'codex', 'gemini'], '/')).toEqual(['codex', 'gemini'])
    // the same output read with the default root: /c/… is a distro folder, so claude counts
    expect(parseFoundCommands(out, ['claude', 'codex', 'gemini'])).toEqual(['claude', 'codex', 'gemini'])
  })
})

describe("the PATH read's drive root", () => {
  it('reads a root around CRLF and the shell noise a login shell prints', () => {
    expect(parseDistroEnv(`Welcome!\r\n${M}/usr/bin${M}interop=1${M}/root/.codex${M}/mnt/\r\n${M}\r\nlogout`)?.driveRoot).toBe('/mnt/')
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=0${M}/root/.codex${M}/mnt/wsl/${M}`)?.driveRoot).toBe('/mnt/wsl/')
  })

  it('a garbled root is left out (so /mnt/ is used), never half-read', () => {
    for (const bad of ['//', '/mnt//', '/mnt/\0/', 'mnt', '/mnt\\', '\\\\wsl$\\']) {
      expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/h${M}${bad}${M}`)?.driveRoot).toBeUndefined()
    }
  })

  it('every root the parse accepts is already in driveRootOf form', () => {
    for (const ok of ['/', '/mnt/', '/mnt/wsl/', '/win.d/', '/a-b_c/']) {
      const root = parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/h${M}${ok}${M}`)?.driveRoot
      expect(root).toBe(ok)
      expect(driveRootOf(root)).toBe(ok)
    }
  })
})

describe('samePath: spellings git and the app produce', () => {
  it("one distro's UNC heads in mixed separators and the distro's root folder", () => {
    expect(samePath('\\\\wsl.localhost/Ubuntu/home/ann', '\\\\wsl$\\Ubuntu\\home\\ann')).toBe(true)
    expect(samePath('\\\\wsl.localhost\\Ubuntu', '\\\\wsl$\\ubuntu\\')).toBe(true)
    expect(samePath('//?/C:/a/b', 'C:\\a\\b')).toBe(true)
  })

  it('is not fooled by a prefix, a sibling or a parent', () => {
    expect(samePath('C:\\a', 'C:\\ab')).toBe(false)
    expect(samePath('C:\\a\\b', 'C:\\a')).toBe(false)
    expect(samePath('\\\\wsl$\\Ubuntu\\home\\ann\\shop', '\\\\wsl$\\Ubuntu\\home\\ann\\shop-pr-1')).toBe(false)
    expect(samePath('\\\\wsl$\\Ubuntu\\home', '\\\\wsl$\\Ubuntu-22.04\\home')).toBe(false)
  })

  it("a distro path is not the same as the host path that names it (callers compare host paths)", () => {
    expect(samePath('/home/ann/shop', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop')).toBe(false)
  })

  it('under the e2e test root, git paths match the UNC spellings of the same distro only', () => {
    const o = { testRoot: '/tmp/r' }
    expect(samePath('/tmp/r/Ubuntu/home/a/', '\\\\wsl$\\Ubuntu\\home\\a', o)).toBe(true)
    expect(samePath('/tmp/r/Ubuntu/home/a', '\\\\wsl$\\Debian\\home\\a', o)).toBe(false)
    expect(samePath('/tmp/r/Ubuntu/home/A', '/tmp/r/Ubuntu/home/a', o)).toBe(false)
  })

  it('windowsSlashes leaves UNC, long and Linux paths alone', () => {
    expect(windowsSlashes('//wsl.localhost/Ubuntu/x')).toBe('//wsl.localhost/Ubuntu/x')
    expect(windowsSlashes('C:/')).toBe('C:\\')
    expect(windowsSlashes('C:\\a/b')).toBe('C:\\a/b')
  })
})

describe("wsl.exe -l's UTF-16LE with the names W3 keys files by", () => {
  it('reads versioned and dotted distro names from -l -q and -l -v', () => {
    expect(parseDistroList(utf16('Ubuntu-22.04\r\nopenSUSE-Leap-15.6\r\nkali-linux\r\n'))).toEqual(['Ubuntu-22.04', 'openSUSE-Leap-15.6', 'kali-linux'])
    const v = '  NAME                   STATE           VERSION\r\n* Ubuntu-22.04           Running         2\r\n  openSUSE-Leap-15.6     Stopped         1\r\n'
    expect(parseDistroVersions(utf16(v))).toEqual([
      { name: 'Ubuntu-22.04', version: 2, isDefault: true },
      { name: 'openSUSE-Leap-15.6', version: 1, isDefault: false }
    ])
  })

  it('reads the list when it arrived already decoded as UTF-8 (the BOM as two U+FFFD)', () => {
    const asUtf8 = utf16('Ubuntu\r\nDebian\r\n').toString('utf8')
    expect(asUtf8.startsWith('\ufffd\ufffd')).toBe(true)
    expect(parseDistroList(asUtf8)).toEqual(['Ubuntu', 'Debian'])
  })

  it('a name with letters outside ASCII is not taken (WSL refuses those names), the others still are', () => {
    expect(parseDistroList(utf16('Ubuntu\r\nÜbüntu\r\nDebian\r\n'))).toEqual(['Ubuntu', 'Debian'])
  })

  it("each distro's hooks file name is lowercase and keeps the name's dots and dashes", () => {
    expect(wslHooksFile('Ubuntu-22.04')).toBe('claude-hooks-wsl-ubuntu-22.04.json')
    expect(wslHooksFile('UBUNTU')).toBe(wslHooksFile('ubuntu'))
    expect(wslHooksFile('Ubuntu')).not.toBe(wslHooksFile('Ubuntu-22.04'))
  })
})

describe('nasty prompts through wrapArgv with a drive root', () => {
  it('maps only --cd through the root; every argv element, paths in prompts too, goes through untouched', () => {
    const prompts = [...NASTY_PROMPTS, 'write C:\\Users\\ann\\out.md and \\\\wsl.localhost\\Ubuntu\\x', '/mnt/c/a and /c/a', '--cd', '-d', '--']
    for (const driveRoot of ['/', '/mnt/', '/mnt/wsl/']) {
      const argv = ['claude', '-p', ...prompts]
      const w = wrapArgv(ubuntu, argv, 'C:\\My Work\\shop', { wslExe: 'wsl.exe', driveRoot })
      expect(w.args.slice(0, 9)).toEqual(['-d', 'Ubuntu', '--cd', `${driveRoot}c/My Work/shop`, '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev'])
      expect(w.args.slice(9)).toEqual(argv)
    }
  })

  it('shellArgv maps its folder through the root too and keeps the command one element', () => {
    for (const p of NASTY_PROMPTS.filter(Boolean)) {
      const a = shellArgv(ubuntu, p, 'D:\\x', { wslExe: 'wsl.exe', driveRoot: '/' })!
      expect(a).toContain('/d/x')
      expect(a.slice(-4)).toEqual(['sldev', 'bash', '-c', p])
    }
  })
})

describe('through the fake wsl.exe with [automount] root=/', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-w3qa-'))
    mkdirSync(join(root, 'Ubuntu', 'c', 'My Work', 'shop'), { recursive: true })
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), 'export PATH=/usr/bin:/bin\n')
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
  const on = (driveRoot?: string): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', resolve('scripts/e2e/fakebin/wsl.exe'))
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_DRIVE_ROOT', driveRoot)
  }
  const bashrc = (text: string): void => writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), `export PATH=/usr/bin:/bin\n${text}`)

  it('the fake answers wslpath -u like the real one, for drives and the drive root itself', () => {
    on('/')
    const env = { ...process.env, WSLENV: '' }
    const out = execFileSync(process.env.SLDEV_WSL_EXE!, ['-d', 'Ubuntu', '--exec', 'bash', '-c', "wslpath -u 'C:\\'; wslpath -u 'D:\\a\\b c'; wslpath -u x || echo bad"], { env, encoding: 'utf8' })
    expect(out.split('\n')).toEqual(['/c/', '/d/a/b c', 'bad', ''])
  })

  it('a project folder on a drive runs there, and every nasty prompt arrives byte for byte', async () => {
    on('/')
    await distroEnvReady('Ubuntu')
    expect(pathOptions(ubuntu).driveRoot).toBe('/')
    const r = await exec(ubuntu, ['sh', '-c', 'printf "%s\\0" "$FAKE_WSL_CWD" "$@"', 'sh', ...NASTY_PROMPTS], 'C:\\My Work\\shop')
    expect(r.code).toBe(0)
    const [cwd, ...got] = r.stdout.split('\0').slice(0, -1)
    expect(cwd).toBe('/c/My Work/shop')
    expect(got).toEqual(NASTY_PROMPTS)
  })

  it('wslpath failing in the distro means /mnt/', async () => {
    on('/')
    bashrc('wslpath() { return 1; }\n')
    expect((await distroEnv('Ubuntu'))?.driveRoot).toBeUndefined()
    expect(pathOptions(ubuntu).driveRoot).toBeUndefined()
    expect(toTarget(ubuntu, 'C:\\x', pathOptions(ubuntu))).toBe('/mnt/c/x')
  })

  it('a wslpath that prints nonsense means /mnt/', async () => {
    on('/')
    bashrc("wslpath() { echo 'wslpath: oops'; }\n")
    expect((await distroEnvReady('Ubuntu')).driveRoot).toBeUndefined()
    expect(toTarget(ubuntu, 'C:\\x', pathOptions(ubuntu))).toBe('/mnt/c/x')
  })

  it('a nested root comes through the real script', async () => {
    on('/mnt/wsl/')
    bashrc('')
    expect((await distroEnvReady('Ubuntu')).driveRoot).toBe('/mnt/wsl/')
    expect(toTarget(ubuntu, 'C:\\x', pathOptions(ubuntu))).toBe('/mnt/wsl/c/x')
  })
})

describe('gh answers from a distro', () => {
  it("names the distro whatever bash said gh's absence with", () => {
    for (const stderr of ['bash: line 1: gh: command not found', 'sldev: line 1: exec: gh: not found', 'sh: 1: gh: not found']) {
      expect(ghCallProblem({ code: 127, stderr }, ubuntu)).toBe('missing')
      expect(ghCallProblem({ code: 1, stderr }, ubuntu)).toBe('missing')
      expect(authStatusProblem({ code: 127, stderr }, ubuntu)).toBe('missing')
    }
    expect(ghProblemMessage('missing', { kind: 'wsl', distro: 'Ubuntu-22.04' })).toBe("The GitHub CLI (gh) isn't installed in the WSL distro Ubuntu-22.04.")
  })

  it("keeps GitHub's own errors (a 404, a merge refused) as gh said them", () => {
    expect(ghCallProblem({ code: 1, stderr: 'HTTP 404: Not Found (https://api.github.com/repos/a/b/pulls/9/reviews)' }, ubuntu)).toBeNull()
    expect(ghCallProblem({ code: 1, stderr: 'GraphQL: Head branch was modified. Review and try the merge again.' }, ubuntu)).toBeNull()
    expect(ghCallProblem({ code: 0, stderr: 'bash: gh: command not found' }, ubuntu)).toBeNull()
  })

  it("says logged out for gh's own login hint", () => {
    expect(ghCallProblem({ code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' }, ubuntu)).toBe('auth')
    expect(authStatusProblem({ code: 1, stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' }, ubuntu)).toBe('auth')
  })

  it('a local folder never gets a distro message', () => {
    expect(ghCallProblem({ code: 127, stderr: 'gh: command not found' }, local)).toBeNull()
    expect(authStatusProblem({ code: 1, stderr: 'spawn gh ENOENT' }, local)).toBe('missing')
    expect(ghProblemMessage(authStatusProblem({ code: 1, stderr: 'spawn gh ENOENT' }, local)!, local)).toBe('The GitHub CLI (gh) is not installed.')
  })
})

describe('editor argv for awkward file names', () => {
  const nasty = '/home/ann/shop/src/a b:c $(id) `x` "q" é.ts'
  const host = '\\\\wsl.localhost\\Ubuntu' + nasty.replace(/\//g, '\\')

  it('a VS Code-family editor gets the distro path as one element, after --remote', () => {
    expect(editorLaunch('vscode', { host, target: ubuntu, inTarget: nasty }, 7, 2)).toEqual(['--remote', 'wsl+Ubuntu', '-g', `${nasty}:7:2`])
    expect(editorLaunch('cursor', { host, target: ubuntu, inTarget: nasty })).toEqual(['--remote', 'wsl+Ubuntu', nasty])
    expect(editorLaunch('vscode', { host, target: { kind: 'wsl', distro: 'Ubuntu-22.04' }, inTarget: nasty })).toEqual(['--remote', 'wsl+Ubuntu-22.04', nasty])
  })

  it('a WSL file whose distro path could not be read falls back to the UNC path, without --remote', () => {
    expect(editorLaunch('vscode', { host, target: ubuntu }, 3)).toEqual(['-g', `${host}:3:1`])
    expect(editorDiff('vscode', { target: ubuntu }, 'L', 'R')).toEqual(['--diff', 'L', 'R'])
  })

  it('the diff through a remote names both sides, an editor without a diff gets none', () => {
    expect(editorDiff('windsurf', { target: ubuntu, inTarget: nasty }, '/l', '/r')).toEqual(['--remote', 'wsl+Ubuntu', '--diff', '/l', '/r'])
    expect(editorDiff('idea', { target: ubuntu, inTarget: nasty }, 'L', 'R')).toEqual(['diff', 'L', 'R'])
    expect(editorDiff('zed', { target: ubuntu, inTarget: nasty }, 'L', 'R')).toBeNull()
  })

  it('a terminal editor command opens a file with spaces and quotes in it', () => {
    const file = '/tmp/a b/"q".ts'
    const words = execFileSync('bash', ['-c', `set -- ${terminalGotoCommand('nvim', file, 3)}; printf '%s\\n' "$@"`], { encoding: 'utf8' })
    expect(words).toBe(`nvim\n+3\n${file}\n`)
  })

  // terminalGotoCommand once quoted with JSON.stringify, which left `$(…)` and backticks live inside bash's double quotes.
  it('a terminal editor command never runs what a file name holds', () => {
    for (const file of ['/tmp/$(echo PWNED)/x.ts', "/tmp/`id`/it's $HOME.ts"]) {
      for (const cmd of ['nvim', 'hx']) {
        const words = execFileSync('bash', ['-c', `set -- ${terminalGotoCommand(cmd, file, 3)}; printf '%s\\n' "$@"`], { encoding: 'utf8' })
        expect(words).toBe(cmd === 'hx' ? `hx\n${file}:3\n` : `nvim\n+3\n${file}\n`)
      }
    }
  })
})

describe("the editor diff's before file in a WSL worktree", () => {
  let root: string
  let bin: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-w3qa-diff-'))
    bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'code'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), 'export PATH=/usr/bin:/bin\n')
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    setTargetResolver(null)
    resetWslCaches()
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  // openDiffInEditor writes the "before" file to <worktree>/.sldev/runs/editor-diff/, so through prepareRunDir: in a
  // repository that doesn't already ignore .sldev/runs it would otherwise be untracked (and a later `git add -A` takes it).
  // The e2e fixture's own .gitignore lists .sldev/runs/, which hides this.
  it('stays out of git in a repository that has no .sldev/runs ignore of its own', async () => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', resolve('scripts/e2e/fakebin/wsl.exe'))
    set('SLDEV_E2E_WSL_ROOT', root)
    set('PATH', `${bin}:${process.env.PATH}`)
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    mkdirSync(shop, { recursive: true })
    const g = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: shop, encoding: 'utf8' })
    g('init', '-q')
    writeFileSync(join(shop, 'a.txt'), 'one\n')
    g('add', '.')
    g('commit', '-qm', 'one')
    writeFileSync(join(shop, 'a.txt'), 'two\n')
    setTargetResolver((cwd) => (cwd?.startsWith(root) ? ubuntu : local))
    const { openDiffInEditor, detectEditors } = await import('../src/main/editors')
    expect((await detectEditors()).some((e) => e.id === 'vscode')).toBe(true)
    expect(await openDiffInEditor('vscode', shop, 'HEAD', 'a.txt')).toBe(true)
    // the before file was written where the remote can open it
    expect(execFileSync('find', ['.sldev/runs/editor-diff', '-name', 'a.txt'], { cwd: shop, encoding: 'utf8' }).trim()).not.toBe('')
    expect(g('status', '--porcelain', '--untracked-files=all')).toBe(' M a.txt\n')
    // a second diff replaces the first: one stamp folder at a time
    expect(await openDiffInEditor('vscode', shop, 'HEAD', 'a.txt')).toBe(true)
    expect(execFileSync('find', ['.sldev/runs/editor-diff', '-name', 'a.txt'], { cwd: shop, encoding: 'utf8' }).trim().split('\n')).toHaveLength(1)
  })
})
