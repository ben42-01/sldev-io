// WSL W3: everything built on missions, in WSL. The pure parts (samePath, the drive mount root, gh's messages per
// target, the editor argv), the renderer's agentPaths, and the drive root read through the fake wsl.exe.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DRIVE_ROOT, driveRootOf, onWindowsDrive, parseFoundCommands, samePath, toHost, toTarget, windowsSlashes, type WorkspaceTarget } from '@shared/workspaceTarget'
import { authStatusProblem, ghCallProblem, ghProblemMessage } from '@shared/github'
import { diffInRemote, editorDiff, editorLaunch, terminalGotoCommand } from '@shared/editors'
import { parseBranchList } from '@shared/git'
import { pathOptions, targetPath, hostPath, setTargetResolver } from '../src/main/exec'
import { targetPaths } from '../src/main/missionTargets'
import { distroEnv, distroEnvReady, installedIn, parseDistroEnv, resetWslCaches } from '../src/main/wsl'

const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const local: WorkspaceTarget = { kind: 'local' }
const M = '__SLDEV_PATH__'

describe('samePath', () => {
  it('treats / and \\ alike on a Windows path, and its drive in any case', () => {
    expect(samePath('C:/a/b', 'C:\\a\\b')).toBe(true)
    expect(samePath('c:\\Users\\Ann', 'C:\\users\\ann')).toBe(true)
    expect(samePath('\\\\?\\C:\\a\\b', 'C:/a/b')).toBe(true)
  })

  it("takes one distro's UNC heads as one", () => {
    expect(samePath('\\\\wsl$\\Ubuntu\\x', '\\\\wsl.localhost\\ubuntu\\x')).toBe(true)
    expect(samePath('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\x', '//wsl$/Ubuntu/x')).toBe(true)
    expect(samePath('\\\\wsl$\\Ubuntu\\home\\ann\\shop', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop\\')).toBe(true)
    // the distro's own part is a Linux path: case counts there
    expect(samePath('\\\\wsl$\\Ubuntu\\x', '\\\\wsl$\\Ubuntu\\X')).toBe(false)
    expect(samePath('\\\\wsl$\\Ubuntu\\x', '\\\\wsl$\\Debian\\x')).toBe(false)
  })

  it('ignores a trailing separator', () => {
    expect(samePath('/home/ann/shop/', '/home/ann/shop')).toBe(true)
    expect(samePath('C:\\a\\', 'C:/a')).toBe(true)
    expect(samePath('/', '/')).toBe(true)
    expect(samePath('C:\\', 'C:/')).toBe(true)
  })

  it('keeps two different paths different, and case on Linux paths', () => {
    expect(samePath('/home/ann/shop', '/home/ann/shop2')).toBe(false)
    expect(samePath('/home/Ann', '/home/ann')).toBe(false)
    expect(samePath('C:\\a\\b', 'D:\\a\\b')).toBe(false)
    expect(samePath('', '/a')).toBe(false)
    expect(samePath('\\\\server\\share\\a', '\\\\SERVER\\share\\A')).toBe(true)
    expect(samePath('\\\\server\\share\\a', '\\server\\share\\a')).toBe(false)
  })

  it('a test root stands for the UNC head', () => {
    const o = { testRoot: '/tmp/r' }
    expect(samePath('/tmp/r/Ubuntu/home/a', '\\\\wsl.localhost\\Ubuntu\\home\\a', o)).toBe(true)
  })

  it('git for Windows paths come back in the app spelling', () => {
    expect(windowsSlashes('C:/Users/ann/shop')).toBe('C:\\Users\\ann\\shop')
    expect(windowsSlashes('/home/ann/shop')).toBe('/home/ann/shop')
    expect(windowsSlashes('\\\\wsl.localhost\\Ubuntu\\x')).toBe('\\\\wsl.localhost\\Ubuntu\\x')
  })

  it("the branch list knows the main checkout's branch from git's forward-slash worktree path", () => {
    const out = ['refs/heads/main', '', '1700000000', '', 'C:/Users/ann/shop', 'subject'].join('\0')
    expect(parseBranchList(out, 'C:\\Users\\ann\\shop').local[0].worktree).toBeNull()
    expect(parseBranchList(out, 'C:\\Users\\ann\\other').local[0].worktree).toBe('C:/Users/ann/shop')
  })
})

describe('the drive mount root', () => {
  const root = { driveRoot: '/' }

  it('maps drives under the root both ways', () => {
    expect(toTarget(ubuntu, 'C:\\Users\\a', root)).toBe('/c/Users/a')
    expect(toHost(ubuntu, '/c/Users/a', root)).toBe('C:\\Users\\a')
    expect(toHost(ubuntu, '/c', root)).toBe('C:\\')
    expect(toTarget(ubuntu, 'D:\\x', { driveRoot: '/win/' })).toBe('/win/d/x')
    expect(toHost(ubuntu, '/win/d/x', { driveRoot: '/win' })).toBe('D:\\x')
  })

  it('with root /, /mnt/c/x is an ordinary path', () => {
    expect(toHost(ubuntu, '/mnt/c/x', root)).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\x')
    expect(onWindowsDrive('/c/x', '/')).toBe(true)
    expect(onWindowsDrive('/mnt/c/x', '/')).toBe(false)
    expect(onWindowsDrive('/c', '/')).toBe(false)
    expect(onWindowsDrive('/home/x', '/')).toBe(false)
    expect(parseFoundCommands('claude\t/c/Users/a/npm/claude\ncodex\t/mnt/c/x/codex\n', ['claude', 'codex'], '/')).toEqual(['codex'])
  })

  it('without the option everything is as before', () => {
    expect(toTarget(ubuntu, 'C:\\Users\\a')).toBe('/mnt/c/Users/a')
    expect(toHost(ubuntu, '/mnt/c/Users/a')).toBe('C:\\Users\\a')
    expect(toHost(ubuntu, '/c/Users/a')).toBe('\\\\wsl.localhost\\Ubuntu\\c\\Users\\a')
    expect(onWindowsDrive('/mnt/c/x')).toBe(true)
    expect(onWindowsDrive('/c/x')).toBe(false)
    expect(parseFoundCommands('claude\t/mnt/c/npm/claude\n', ['claude'])).toEqual([])
    // a local target ignores it
    expect(toTarget(local, 'C:\\x', root)).toBe('C:\\x')
  })

  it('a garbled root counts as /mnt/', () => {
    for (const bad of [undefined, '', 'mnt/', 'C:\\', '/mn\nt/', '\\mnt\\']) expect(driveRootOf(bad)).toBe(DEFAULT_DRIVE_ROOT)
    expect(driveRootOf('/')).toBe('/')
    expect(driveRootOf('/mnt')).toBe('/mnt/')
    expect(driveRootOf('//win//')).toBe('/win/')
  })

  it('the PATH read parses the root after the other parts', () => {
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/home/a/.codex${M}/mnt/${M}`)).toEqual({ path: '/usr/bin', interop: true, codexHome: '/home/a/.codex', driveRoot: '/mnt/' })
    expect(parseDistroEnv(`motd${M}/usr/bin${M}interop=1${M}/home/a/.codex${M}/${M}bye`)?.driveRoot).toBe('/')
    // wslpath failed: nothing between the marks
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/home/a/.codex${M}${M}`)?.driveRoot).toBeUndefined()
    for (const bad of ['mnt/', '/mnt/c', '/mnt /', 'C:\\']) expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/h${M}${bad}${M}`)?.driveRoot).toBeUndefined()
    // an older answer without it (and an unclosed part)
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/h${M}`)?.driveRoot).toBeUndefined()
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/h${M}/mnt/`)?.driveRoot).toBeUndefined()
  })
})

describe('gh per target', () => {
  it('says where gh is missing or logged out', () => {
    expect(ghProblemMessage('missing', ubuntu)).toBe("The GitHub CLI (gh) isn't installed in the WSL distro Ubuntu.")
    expect(ghProblemMessage('auth', ubuntu)).toBe('Not logged in to GitHub in the WSL distro Ubuntu. Run `gh auth login` there.')
  })

  it('a local folder keeps the messages it always had', () => {
    expect(ghProblemMessage('missing', local)).toBe('The GitHub CLI (gh) is not installed.')
    expect(ghProblemMessage('auth', local)).toBe('Not logged in to GitHub. Run `gh auth login`.')
    expect(authStatusProblem({ code: 1, stderr: 'spawn gh ENOENT' }, local)).toBe('missing')
    expect(authStatusProblem({ code: 1, stderr: 'You are not logged into any GitHub hosts.' }, local)).toBe('auth')
    expect(authStatusProblem({ code: 0, stderr: '' }, local)).toBeNull()
    // other calls' errors stay gh's own
    expect(ghCallProblem({ code: 127, stderr: 'spawn gh ENOENT' }, local)).toBeNull()
  })

  it("bash's exit 127 or `not found` in the distro means not installed", () => {
    expect(authStatusProblem({ code: 127, stderr: '' }, ubuntu)).toBe('missing')
    expect(authStatusProblem({ code: 1, stderr: 'sldev: line 1: exec: gh: not found' }, ubuntu)).toBe('missing')
    expect(authStatusProblem({ code: 1, stderr: 'bash: gh: command not found' }, ubuntu)).toBe('missing')
    expect(authStatusProblem({ code: 1, stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' }, ubuntu)).toBe('auth')
    expect(ghCallProblem({ code: 127, stderr: 'exec: gh: not found' }, ubuntu)).toBe('missing')
    expect(ghCallProblem({ code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' }, ubuntu)).toBe('auth')
    expect(ghCallProblem({ code: 1, stderr: 'GraphQL: Could not resolve to a PullRequest' }, ubuntu)).toBeNull()
  })
})

describe('editor arguments', () => {
  const wslFile = { host: '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop\\a.ts', target: ubuntu, inTarget: '/home/ann/shop/a.ts' }
  const localFile = { host: 'C:\\shop\\a.ts', target: local }

  it('a VS Code-family editor opens a WSL file in its WSL remote', () => {
    for (const id of ['vscode', 'cursor', 'vscode-insiders', 'windsurf']) {
      expect(editorLaunch(id, wslFile, 12)).toEqual(['--remote', 'wsl+Ubuntu', '-g', '/home/ann/shop/a.ts:12:1'])
      expect(editorLaunch(id, wslFile)).toEqual(['--remote', 'wsl+Ubuntu', '/home/ann/shop/a.ts'])
      expect(diffInRemote(id, wslFile)).toBe(true)
      expect(editorDiff(id, wslFile, '/home/ann/shop/.sldev/runs/editor-diff/x/a.ts', '/home/ann/shop/a.ts')).toEqual(['--remote', 'wsl+Ubuntu', '--diff', '/home/ann/shop/.sldev/runs/editor-diff/x/a.ts', '/home/ann/shop/a.ts'])
    }
  })

  it('other editors get the UNC path', () => {
    expect(editorLaunch('zed', wslFile, 3, 2)).toEqual([`${wslFile.host}:3:2`])
    expect(editorLaunch('idea', wslFile, 3)).toEqual(['--line', '3', '--column', '1', wslFile.host])
    expect(editorLaunch('sublime', wslFile)).toEqual([wslFile.host])
    expect(diffInRemote('idea', wslFile)).toBe(false)
    expect(editorDiff('idea', wslFile, 'L', 'R')).toEqual(['diff', 'L', 'R'])
    expect(editorDiff('zed', wslFile, 'L', 'R')).toBeNull()
  })

  it('a local file is opened exactly as before', () => {
    expect(editorLaunch('vscode', localFile, 7, 3)).toEqual(['-g', 'C:\\shop\\a.ts:7:3'])
    expect(editorLaunch('vscode', localFile)).toEqual(['C:\\shop\\a.ts'])
    expect(editorLaunch('zed', localFile, 7)).toEqual(['C:\\shop\\a.ts:7:1'])
    expect(editorDiff('vscode', localFile, 'L', 'R')).toEqual(['--diff', 'L', 'R'])
    expect(diffInRemote('vscode', localFile)).toBe(false)
    // a WSL file whose distro path is unknown falls back to the UNC path
    expect(editorLaunch('vscode', { host: wslFile.host, target: ubuntu }, 1)).toEqual(['-g', `${wslFile.host}:1:1`])
  })

  it('terminal editors at a line', () => {
    expect(terminalGotoCommand('nvim', '/home/ann/a b.ts', 4)).toBe("nvim +4 '/home/ann/a b.ts'")
    expect(terminalGotoCommand('hx', '/home/ann/a.ts', 4)).toBe('hx /home/ann/a.ts:4')
    expect(terminalGotoCommand('nvim', 'C:\\a b\\$x.ts', 4, 'powershell')).toBe("nvim +4 'C:\\a b\\$x.ts'")
    expect(terminalGotoCommand('nvim', 'C:\\a b\\x.ts', 4, 'cmd')).toBe('nvim +4 "C:\\a b\\x.ts"')
  })
})

describe('agentPaths', () => {
  const api = (window as unknown as { api: Record<string, unknown> }).api
  afterEach(() => {
    delete api.project
  })

  it('a local folder: the paths as given and, once its target is known, no call to main', async () => {
    const target = vi.fn(async () => ({ kind: 'local' }))
    const targetPaths = vi.fn(async (_f: string, p: string[]) => p.map((x) => `/mapped${x}`))
    api.project = { target, targetPaths }
    const { agentPaths } = await import('../src/renderer/src/state/project')
    const paths = ['/home/me/shop/.sldev/runs/x/out.md', 'C:\\skills\\a\\SKILL.md']
    expect(await agentPaths('/home/me/shop', paths)).toBe(paths)
    expect(target).toHaveBeenCalledTimes(1)
    expect(await agentPaths('/home/me/shop', paths)).toBe(paths)
    expect(await agentPaths('/home/me/shop', [])).toEqual([])
    expect(target).toHaveBeenCalledTimes(1)
    expect(targetPaths).not.toHaveBeenCalled()
  })

  it('a WSL folder: the paths as the distro names them', async () => {
    const targetPaths = vi.fn(async (_f: string, p: string[]) => p.map((x) => x.replace(/^\\\\wsl\.localhost\\Ubuntu/, '').replace(/\\/g, '/')))
    api.project = { target: vi.fn(async () => ({ kind: 'wsl', distro: 'Ubuntu', version: 2 })), targetPaths }
    const { agentPath } = await import('../src/renderer/src/state/project')
    expect(await agentPath('\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop\\.sldev\\runs\\r\\plan.md')).toBe('/home/ann/shop/.sldev/runs/r/plan.md')
    expect(targetPaths).toHaveBeenCalledTimes(1)
  })
})

describe('the drive root through the fake wsl.exe', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-w3-'))
    const bin = join(root, 'Ubuntu', 'opt', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 })
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), `export PATH=${bin}:/usr/bin:/bin\n`)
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
  const on = (driveRoot?: string): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', resolve('scripts/e2e/fakebin/wsl.exe'))
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_DRIVE_ROOT', driveRoot)
  }

  it('the default root is /mnt/, and paths map as before', async () => {
    on()
    expect((await distroEnv('Ubuntu'))?.driveRoot).toBe('/mnt/')
    expect((await distroEnvReady('Ubuntu')).driveRoot).toBe('/mnt/')
    expect(pathOptions(ubuntu)).toEqual({ testRoot: root, driveRoot: '/mnt/' })
    expect(targetPath(ubuntu, 'C:\\Users\\ann\\x')).toBe('/mnt/c/Users/ann/x')
  })

  it('[automount] root=/: drives map through /c/ once the PATH read found it', async () => {
    on('/')
    expect(pathOptions(ubuntu)).toEqual({ testRoot: root })
    expect(targetPath(ubuntu, 'C:\\Users\\ann\\x')).toBe('/mnt/c/Users/ann/x')
    expect((await distroEnvReady('Ubuntu')).driveRoot).toBe('/')
    expect(pathOptions(ubuntu)).toEqual({ testRoot: root, driveRoot: '/' })
    expect(targetPath(ubuntu, 'C:\\Users\\ann\\x')).toBe('/c/Users/ann/x')
    // the other targets don't get it
    expect(pathOptions(local)).toEqual({ testRoot: root })
    expect(pathOptions({ kind: 'wsl', distro: 'Debian' })).toEqual({ testRoot: root })
    // with the test root every distro path is a host path under it: no drive turns into C:\
    expect(hostPath(ubuntu, '/c/Users/ann/x')).toBe(join(root, 'Ubuntu', 'c', 'Users', 'ann', 'x'))
    // the agent check reads the same root (the filtering itself: parseFoundCommands above)
    expect(await installedIn('Ubuntu', ['claude', 'codex'])).toEqual(['codex'])
  })

  it('prompt paths wait for the drive root on a cold cache (no /mnt/ guess before the PATH read)', async () => {
    on('/')
    setTargetResolver(() => ubuntu)
    const shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    expect(pathOptions(ubuntu).driveRoot).toBeUndefined()
    expect(await targetPaths(shop, ['C:\\Users\\ann\\.claude\\skills\\x\\SKILL.md'])).toEqual(['/c/Users/ann/.claude/skills/x/SKILL.md'])
  })
})
