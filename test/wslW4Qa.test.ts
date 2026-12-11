// QA for WSL W4 ("Ship it"): edges the build's tests left open. The ready read's states when a wait ends in a
// non-timeout failure, distroInterop/distroDriveRoot never guessing on a cold distro, the pty guard's distro name
// case, the renderer's distro wait (toast, Launch text, hint refresh), path mapping with a `/` drive root at its
// corners, wsl.exe -l -q / -l -v in UTF-16LE past the decoder's 200-byte sample, and nasty prompts (and a nasty
// distro PATH) through wrapArgv and the fake wsl.exe.
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EXEC_ARGS, parseDistroList, parseDistroVersions, toHost, toTarget, wrapArgv, type WorkspaceTarget } from '@shared/workspaceTarget'
import { exec, pathResolver, ptyLaunch, setTargetResolver } from '../src/main/exec'
import { distroDriveRoot, distroEnv, distroEnvReady, distroInterop, knownVersions, onDistroState, resetWslCaches, type DistroState } from '../src/main/wsl'
import { NASTY_PROMPTS } from './wslPrompts'

const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const utf16 = (text: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

const saved: Record<string, string | undefined> = {}
const set = (k: string, v: string | undefined): void => {
  if (!(k in saved)) saved[k] = process.env[k]
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}
const restoreEnv = (): void => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
    delete saved[k]
  }
}

describe('a cold distro (main)', () => {
  let root: string
  const cold = (): string => join(root, 'cold')
  const bin = (): string => join(root, 'Ubuntu', 'opt', 'bin')
  const bashrc = (text: string): void => writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), text)
  const states: [string, DistroState][] = []

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-w4qa-'))
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    mkdirSync(bin(), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    onDistroState((d, s) => states.push([d, s]))
  })
  afterAll(() => {
    onDistroState(undefined)
    rmSync(root, { recursive: true, force: true })
  })
  const on = (driveRoot?: string): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_COLD', cold())
    set('FAKE_WSL_DRIVE_ROOT', driveRoot)
    set('SLDEV_WSL_PATH_TIMEOUT_MS', '500')
    set('SLDEV_WSL_COLD_START_MS', '4000')
    setTargetResolver(pathResolver(knownVersions))
    bashrc(`export PATH=${bin()}:/usr/bin:/bin\n`)
  }
  const freeze = (): void => writeFileSync(cold(), '')
  const warm = (): void => rmSync(cold(), { force: true })
  afterEach(() => {
    warm()
    states.length = 0
    restoreEnv()
    setTargetResolver(null)
    resetWslCaches()
  })

  it('a wait that ends in a non-timeout failure rejects with that reason and tells the window `failed`', async () => {
    on()
    freeze()
    const p = distroEnvReady('Ubuntu')
    // once the first read timed out, the distro comes up broken: its .bashrc exits before the PATH is printed
    await new Promise((r) => setTimeout(r, 500))
    bashrc('exit 0\n')
    warm()
    await expect(p).rejects.toThrow(/Couldn't read Ubuntu's PATH from bash -lic/)
    expect(states).toEqual([
      ['Ubuntu', 'starting'],
      ['Ubuntu', 'failed']
    ])
  })

  it('distroInterop and distroDriveRoot wait for a cold distro and reject past the limit, never guessing yes and /mnt/', async () => {
    on('/')
    freeze()
    await expect(distroInterop('Ubuntu')).rejects.toThrow(/Ubuntu didn't answer/)
    await expect(distroDriveRoot('Ubuntu')).rejects.toThrow(/Ubuntu didn't answer/)
    warm()
    expect(await distroDriveRoot('Ubuntu')).toBe('/')
    expect(await distroInterop('Ubuntu')).toBe(true)
  }, 20000)

  it('the plain read (git, terminals, the hint) still gives up after one try and returns null', async () => {
    on()
    freeze()
    const started = Date.now()
    expect(await distroEnv('Ubuntu')).toBeNull()
    expect(Date.now() - started).toBeLessThan(3500)
    // and no `starting` for it: only missions wait
    expect(states).toEqual([])
  })

  it('the pty guard matches the distro by name in any case once its PATH was read', async () => {
    on()
    const env = { ...(process.env as Record<string, string>) }
    const mission = (distro: string) => ptyLaunch({ kind: 'wsl', distro }, { cols: 80, rows: 24, command: ['claude', 'hi'], env: { SLDEV_MISSION_ID: 'm' } }, env)
    expect(() => mission('UBUNTU')).toThrow(/UBUNTU's PATH isn't read yet/)
    // read under the name the fake's folder has (its distros are folders, so case-sensitive); the guard isn't
    await distroEnvReady('Ubuntu')
    expect(mission('ubuntu').env?.SLDEV_WSL_PATH?.startsWith(bin())).toBe(true)
    expect(mission('UBUNTU').env?.SLDEV_WSL_PATH?.startsWith(bin())).toBe(true)
  })

  it('a mission argv through ptyLaunch is wrapArgv element for element, nasty prompts included', async () => {
    on()
    await distroEnvReady('Ubuntu')
    const env = { ...(process.env as Record<string, string>) }
    const argv = ['claude', ...NASTY_PROMPTS]
    const l = ptyLaunch(ubuntu, { cols: 80, rows: 24, command: argv, env: { SLDEV_MISSION_ID: 'm' } }, env)
    const w = wrapArgv(ubuntu, argv, undefined, { wslExe: FAKE_WSL })
    expect([l.file, ...(l.args as string[])]).toEqual([w.file, ...w.args])
    expect((l.args as string[]).slice(-NASTY_PROMPTS.length)).toEqual(NASTY_PROMPTS)
  })
})

describe('nasty prompts and a nasty distro PATH through the fake wsl.exe', () => {
  let root: string
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-w4qa-argv-'))
    mkdirSync(join(root, 'Ubuntu', 'root'), { recursive: true })
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  afterEach(() => {
    restoreEnv()
    resetWslCaches()
  })
  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
  }
  const printArgs = ['sh', '-c', 'printf "%s\\0" "$@"', 'sh']

  // argv that wsl.exe, bash -lc's exec script or sh would read as their own if anything joined or re-parsed it
  const LOOKALIKES = ['--exec', '-d', 'Debian', '--cd', '/', '--', '-e', '-lc', EXEC_ARGS, 'sldev', '"$@"', "'", '"', '\\', '\t', '\n', ' ', '-', '--help', '$0', '$1', '${@}', 'exec rm -rf /']

  it('arguments that look like wsl.exe, bash or exec-script syntax arrive as they were, in order', async () => {
    on()
    const r = await exec(ubuntu, [...printArgs, ...LOOKALIKES], undefined)
    expect(r.code).toBe(0)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(LOOKALIKES)
  })

  it('every nasty prompt arrives byte for byte through wrapArgv into the distro', async () => {
    on()
    const r = await exec(ubuntu, [...printArgs, ...NASTY_PROMPTS, ...LOOKALIKES], undefined)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual([...NASTY_PROMPTS, ...LOOKALIKES])
  })

  it("a prompt with a NUL byte can't be passed as an argument: it fails, it isn't cut short in the distro", async () => {
    on()
    expect(() => wrapArgv(ubuntu, ['claude', 'a\0b'], undefined)).not.toThrow()
    await expect(exec(ubuntu, [...printArgs, 'before\0after'], undefined)).rejects.toThrow(/null bytes/)
  })

  it('the distro PATH sldev passes is only ever a value: $(…), backticks and quotes in it are not run', async () => {
    on()
    const pwned = join(root, 'pwned')
    const nasty = `/usr/bin:/bin:$(touch ${pwned}):\`touch ${pwned}\`:'quoted dir':"x"`
    writeFileSync(join(root, 'Ubuntu', 'root', '.bashrc'), `export PATH=${JSON.stringify(nasty).replace(/\$/g, '\\$').replace(/`/g, '\\`')}\n`)
    writeFileSync(join(root, 'Ubuntu', 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    const env = await distroEnv('Ubuntu')
    expect(env?.path).toBe(nasty)
    const r = await exec(ubuntu, ['/bin/sh', '-c', 'printf %s "$PATH"'], undefined)
    expect(r.stdout).toBe(nasty)
    expect(existsSync(pwned)).toBe(false)
  })
})

describe('path mapping corners with a / drive root', () => {
  const slash = { driveRoot: '/' }

  it('a bare drive and a drive root map to /<letter>, and back to <LETTER>:\\', () => {
    expect(toTarget(ubuntu, 'C:', slash)).toBe('/c')
    expect(toTarget(ubuntu, 'C:\\', slash)).toBe('/c')
    expect(toTarget(ubuntu, 'c:/', slash)).toBe('/c')
    expect(toHost(ubuntu, '/c', slash)).toBe('C:\\')
    expect(toHost(ubuntu, '/c/', slash)).toBe('C:\\')
    expect(toHost(ubuntu, '/', slash)).toBe('\\\\wsl.localhost\\Ubuntu\\')
  })

  it("under /, the default /mnt/c is just a folder in the distro, and /mnt/c paths aren't Windows drives", () => {
    expect(toHost(ubuntu, '/mnt/c/Users', slash)).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Users')
    expect(toTarget(ubuntu, 'C:\\Users\\ann', slash)).toBe('/c/Users/ann')
    expect(toTarget(ubuntu, 'C:\\Users\\ann', slash)).not.toContain('/mnt/')
  })

  it('a multi-letter top-level folder under / stays in the distro', () => {
    expect(toHost(ubuntu, '/cc/x', slash)).toBe('\\\\wsl.localhost\\Ubuntu\\cc\\x')
    expect(toHost(ubuntu, '/home/ann', slash)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann')
  })

  it('a garbled drive root (relative, with a backslash or a newline) falls back to /mnt/, never into the path', () => {
    for (const driveRoot of ['mnt', 'C:\\', '/mnt\n/', '/a\\b/']) expect(toTarget(ubuntu, 'D:\\x', { driveRoot })).toBe('/mnt/d/x')
  })

  it('drive paths with dots and repeated separators normalise their separators but keep . and .. as names', () => {
    expect(toTarget(ubuntu, 'C:\\\\a\\\\b//c', slash)).toBe('/c/a/b/c')
    expect(toTarget(ubuntu, 'C:\\a\\..\\b', slash)).toBe('/c/a/../b')
  })
})

describe("wsl.exe's UTF-16LE lists beyond the decoder's 200-byte sample", () => {
  const many = Array.from({ length: 30 }, (_, i) => `Distro-${i}`)

  it('reads a long BOM-less -l -q (well over 200 bytes) as UTF-16LE', () => {
    const buf = utf16(`${many.join('\r\n')}\r\n`, false)
    expect(buf.length).toBeGreaterThan(400)
    expect(parseDistroList(buf)).toEqual(many)
  })

  it('reads a long -l -v with and without a BOM, and with names past the first 200 bytes', () => {
    const text = `  NAME            STATE           VERSION\r\n${many.map((n, i) => `${i === 7 ? '*' : ' '} ${n.padEnd(16)}${i % 2 ? 'Running' : 'Stopped'}         ${i % 3 ? 2 : 1}`).join('\r\n')}\r\n`
    const want = many.map((name, i) => ({ name, version: i % 3 ? 2 : 1, isDefault: i === 7 }))
    expect(parseDistroVersions(utf16(text))).toEqual(want)
    expect(parseDistroVersions(utf16(text, false))).toEqual(want)
  })

  it('a plain UTF-8 list (an older wsl.exe with WSL_UTF8=1) is not taken for UTF-16', () => {
    expect(parseDistroList(Buffer.from(`${many.join('\n')}\n`, 'utf8'))).toEqual(many)
    expect(parseDistroList(Buffer.from('Ubuntu\r\n', 'utf8'))).toEqual(['Ubuntu'])
  })

  it('drops lines with non-ASCII or spaces anywhere in a UTF-16 list, keeping the rest in order', () => {
    expect(parseDistroList(utf16('Ubuntu\r\nÜbuntu\r\nmy distro\r\n漢字\r\nDebian\r\n'))).toEqual(['Ubuntu', 'Debian'])
  })

  it('the fake wsl.exe -l -q answer parses whether read as a Buffer or as exec()\'s UTF-8 string', () => {
    const buf = execFileSync(FAKE_WSL, ['-l', '-q'])
    expect(parseDistroList(buf)).toEqual(parseDistroList(buf.toString('utf8')))
    expect(parseDistroList(buf).length).toBeGreaterThan(0)
  })
})

describe('the renderer shows the distro wait', () => {
  const api = window.api as unknown as Record<string, unknown>
  const folder = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
  const other = '\\\\wsl.localhost\\Debian\\home\\bo\\cafe'
  const here = '/home/ann/local'

  const load = async () => {
    vi.resetModules()
    const target = vi.fn(async (f: string) =>
      f.includes('Ubuntu') ? { kind: 'wsl', distro: 'Ubuntu', version: 2 } : f.includes('Debian') ? { kind: 'wsl', distro: 'Debian', version: 2 } : { kind: 'local' }
    )
    api.project = { target, targetPaths: vi.fn() }
    const project = await import('../src/renderer/src/state/project')
    const toasts = await import('../src/renderer/src/components/Toast')
    return { project, toasts, target }
  }

  it('starting: the folder waits and the toast says so; ready takes both down', async () => {
    const { project } = await load()
    await project.targetKeyFor(folder)
    await project.targetKeyFor(here)
    expect(project.distroStarting(folder)).toBeNull()
    project.onDistroState('Ubuntu', 'starting')
    expect(project.distroStarting(folder)).toBe('Ubuntu')
    // another distro's folder and a local one don't wait
    expect(project.distroStarting(here)).toBeNull()
    expect(project.distroStarting(undefined)).toBeNull()
    expect(project.waitingText('Ubuntu')).toBe('Waiting for Ubuntu to start…')
    project.onDistroState('UBUNTU', 'ready')
    expect(project.distroStarting(folder)).toBeNull()
  })

  it("ready asks this distro's folders for their target again; other distros and local folders keep theirs", async () => {
    const { project, target } = await load()
    for (const f of [folder, other, here]) await project.targetKeyFor(f)
    for (const f of [folder, other, here]) await project.projectTarget(f)
    expect(target).toHaveBeenCalledTimes(3)
    project.onDistroState('Ubuntu', 'ready')
    for (const f of [folder, other, here]) await project.projectTarget(f)
    expect(target.mock.calls.map((c) => c[0])).toEqual([folder, other, here, folder])
  })

  it('failed takes the wait down but keeps the cached target (nothing came up to refresh)', async () => {
    const { project, target } = await load()
    await project.targetKeyFor(folder)
    project.onDistroState('Ubuntu', 'starting')
    project.onDistroState('Ubuntu', 'failed')
    expect(project.distroStarting(folder)).toBeNull()
    await project.projectTarget(folder)
    expect(target).toHaveBeenCalledTimes(1)
  })

  it('the hint says the distro may still be starting while the PATH is not read', async () => {
    const { project } = await load()
    const h = project.targetHint({ kind: 'wsl', distro: 'Ubuntu', version: 2, pathNote: 'note' })
    expect(h.text).toBe('Runs in WSL · Ubuntu · may still be starting (PATH not read)')
    expect(h.title).toContain('note')
    expect(project.targetHint({ kind: 'wsl', distro: 'Ubuntu', version: 2 }).text).toBe('Runs in WSL · Ubuntu')
  })
})
