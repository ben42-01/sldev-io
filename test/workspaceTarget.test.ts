import { describe, expect, it } from 'vitest'
import { EXEC_ARGS, inWorktree, isWslPath, PATH_PRELUDE, targetForPath, parseDistroList, parseDistroVersions, shellArgv, toHost, toTarget, wrapArgv, type WorkspaceTarget } from '../src/shared/workspaceTarget'
import { NASTY_PROMPTS } from './wslPrompts'

const local: WorkspaceTarget = { kind: 'local' }
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const jammy: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu-22.04' }
const docker: WorkspaceTarget = { kind: 'docker', container: 'dev', mounts: [{ host: '/src', inside: '/work' }] }

describe('isWslPath', () => {
  it('reads both UNC forms, any case and slash direction', () => {
    expect(isWslPath('\\\\wsl.localhost\\Ubuntu\\home\\ann')).toEqual({ distro: 'Ubuntu', path: '/home/ann' })
    expect(isWslPath('\\\\wsl$\\Ubuntu\\home\\ann')).toEqual({ distro: 'Ubuntu', path: '/home/ann' })
    expect(isWslPath('//WSL.LOCALHOST/Ubuntu-22.04/srv/app/')).toEqual({ distro: 'Ubuntu-22.04', path: '/srv/app' })
    expect(isWslPath('\\\\Wsl$/Ubuntu\\a/b')).toEqual({ distro: 'Ubuntu', path: '/a/b' })
    expect(isWslPath('\\\\wsl.localhost\\Ubuntu')).toEqual({ distro: 'Ubuntu', path: '/' })
  })

  it('is null for anything else', () => {
    expect(isWslPath('C:\\Users\\ann')).toBeNull()
    expect(isWslPath('\\\\server\\share\\x')).toBeNull()
    expect(isWslPath('/home/ann')).toBeNull()
  })
})

describe('toTarget / toHost', () => {
  it('are the identity for local', () => {
    for (const p of ['/home/ann/x', 'C:\\Users\\ann', '\\\\wsl$\\Ubuntu\\x', 'rel/path']) {
      expect(toTarget(local, p)).toBe(p)
      expect(toHost(local, p)).toBe(p)
    }
  })

  it('maps UNC paths in the distro, mixed case and slashes, root and trailing slash', () => {
    expect(toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu\\home\\ann\\repo')).toBe('/home/ann/repo')
    expect(toTarget(ubuntu, '\\\\wsl$\\ubuntu\\home\\ann\\repo\\')).toBe('/home/ann/repo')
    expect(toTarget(ubuntu, '//wsl.localhost/Ubuntu/home/ann')).toBe('/home/ann')
    expect(toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu')).toBe('/')
    expect(toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu\\')).toBe('/')
    expect(toTarget(jammy, '\\\\wsl.localhost\\Ubuntu-22.04\\srv')).toBe('/srv')
  })

  it('keeps spaces and non-ASCII', () => {
    const host = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\my repo\\café 漢字'
    expect(toTarget(ubuntu, host)).toBe('/home/ann/my repo/café 漢字')
    expect(toHost(ubuntu, '/home/ann/my repo/café 漢字')).toBe(host)
  })

  it('maps drive paths to /mnt and back', () => {
    expect(toTarget(ubuntu, 'C:\\Users\\ann\\AppData\\hooks.json')).toBe('/mnt/c/Users/ann/AppData/hooks.json')
    expect(toTarget(ubuntu, 'd:/work/x/')).toBe('/mnt/d/work/x')
    expect(toTarget(ubuntu, 'E:\\')).toBe('/mnt/e')
    expect(toTarget(ubuntu, 'E:')).toBe('/mnt/e')
    expect(toHost(ubuntu, '/mnt/c/Users/ann/AppData/hooks.json')).toBe('C:\\Users\\ann\\AppData\\hooks.json')
    expect(toHost(ubuntu, '/mnt/e')).toBe('E:\\')
  })

  it('writes \\\\wsl.localhost for distro paths', () => {
    expect(toHost(ubuntu, '/home/ann/repo')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann\\repo')
    expect(toHost(ubuntu, '/home/ann/repo/')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann\\repo')
    expect(toHost(jammy, '/')).toBe('\\\\wsl.localhost\\Ubuntu-22.04\\')
    // /mnt itself and /mnt/<word> are distro folders, not drives
    expect(toHost(ubuntu, '/mnt')).toBe('\\\\wsl.localhost\\Ubuntu\\mnt')
    expect(toHost(ubuntu, '/mnt/wsl/x')).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\wsl\\x')
  })

  it('round-trips', () => {
    for (const p of ['/', '/home/ann', '/home/ann/my repo/café', '/mnt/c', '/mnt/c/Users/ann', '/srv/a-b_c.d']) {
      expect(toTarget(ubuntu, toHost(ubuntu, p))).toBe(p)
      expect(toTarget(jammy, toHost(jammy, p))).toBe(p)
    }
    for (const h of ['\\\\wsl.localhost\\Ubuntu\\home\\ann', 'C:\\Users\\ann', '\\\\wsl.localhost\\Ubuntu\\']) {
      expect(toHost(ubuntu, toTarget(ubuntu, h))).toBe(h)
    }
    expect(toHost(ubuntu, toTarget(ubuntu, '\\\\wsl$\\UBUNTU/home/ann/'))).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann')
  })

  it("throws for another distro's path or another share", () => {
    expect(() => toTarget(ubuntu, '\\\\wsl.localhost\\Debian\\home')).toThrow(/Debian/)
    expect(() => toTarget(ubuntu, '\\\\wsl.localhost\\Ubuntu-22.04\\home')).toThrow(/Ubuntu-22.04/)
    expect(() => toTarget(ubuntu, '\\\\server\\share\\x')).toThrow()
    expect(() => toTarget(ubuntu, 'relative\\x')).toThrow()
  })

  it('reads the \\\\?\\UNC\\ long-path form of a distro path', () => {
    expect(toTarget(ubuntu, '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\ann')).toBe('/home/ann')
    expect(toTarget(ubuntu, '\\\\?\\unc\\wsl$\\Ubuntu')).toBe('/')
    expect(() => toTarget(ubuntu, '\\\\?\\UNC\\server\\share')).toThrow()
  })

  it('maps only lowercase drive mounts back to drives, and only absolute distro paths', () => {
    expect(toHost(ubuntu, '/mnt/C/x')).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\C\\x')
    expect(() => toHost(ubuntu, 'rel/x')).toThrow(/absolute/)
    expect(() => toHost(ubuntu, '')).toThrow(/absolute/)
  })
})

describe('wrapArgv', () => {
  it('passes a local argv through untouched', () => {
    const argv = ['claude', '--settings', 'C:\\x y\\hooks.json', 'say "hi"\n']
    expect(wrapArgv(local, argv, '/repo')).toEqual({ file: 'claude', args: argv.slice(1), cwd: '/repo' })
    expect(wrapArgv(local, ['ls'], undefined)).toEqual({ file: 'ls', args: [], cwd: undefined })
  })

  it('runs a WSL argv through wsl.exe --exec, with the folder in --cd', () => {
    expect(wrapArgv(ubuntu, ['git', 'status', '--porcelain'], '\\\\wsl.localhost\\Ubuntu\\home\\ann\\repo')).toEqual({
      file: 'wsl.exe',
      args: ['-d', 'Ubuntu', '--cd', '/home/ann/repo', '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', 'git', 'status', '--porcelain'],
      cwd: undefined
    })
    // no folder: home, never wherever the app itself was started
    expect(wrapArgv(jammy, ['true'], undefined, { wslExe: '/fake/wsl.exe' })).toEqual({
      file: '/fake/wsl.exe',
      args: ['-d', 'Ubuntu-22.04', '--cd', '~', '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', 'true'],
      cwd: undefined
    })
  })

  it('passes every prompt verbatim, as its own element', () => {
    for (const prompt of NASTY_PROMPTS) {
      const w = wrapArgv(ubuntu, ['claude', '-p', prompt], 'C:\\work')
      expect(w.args.slice(-3)).toEqual(['claude', '-p', prompt])
      expect(w.args).toHaveLength(12)
    }
  })

  it('throws on an empty argv', () => {
    expect(() => wrapArgv(local, [], '/x')).toThrow('Nothing to run')
    expect(() => wrapArgv(ubuntu, [], '/x')).toThrow('Nothing to run')
  })
})

describe('shellArgv', () => {
  it('is null for local, so callers keep the platform shell', () => {
    expect(shellArgv(local, 'npm test')).toBeNull()
  })

  it('hands a typed command line to bash -c as one argv element, through the same exec script as any argv', () => {
    expect(shellArgv(ubuntu, 'npm run dev && echo "$PORT"', '\\\\wsl$\\Ubuntu\\srv\\app')).toEqual([
      'wsl.exe', '-d', 'Ubuntu', '--cd', '/srv/app', '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', 'bash', '-c', 'npm run dev && echo "$PORT"'
    ])
    expect(shellArgv(ubuntu, 'make', undefined, { wslExe: '/f/wsl.exe' })).toEqual(['/f/wsl.exe', '-d', 'Ubuntu', '--cd', '~', '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', 'bash', '-c', 'make'])
  })
})

describe('docker', () => {
  const dev: WorkspaceTarget = {
    kind: 'docker',
    container: 'shop-dev-1',
    user: '1000:1000',
    mounts: [
      { host: '/home/ann/shop', inside: '/workspace' },
      { host: '/home/ann/shop/node_modules/', inside: '/cache/node_modules/' },
      { host: '/home/ann/.claude', inside: '/home/node/.claude' }
    ]
  }

  it('maps paths through the mounts, the deepest mount winning both ways', () => {
    expect(toTarget(docker, '/src/x')).toBe('/work/x')
    expect(toTarget(dev, '/home/ann/shop')).toBe('/workspace')
    expect(toTarget(dev, '/home/ann/shop/')).toBe('/workspace')
    expect(toTarget(dev, '/home/ann/shop/src/a b.ts')).toBe('/workspace/src/a b.ts')
    expect(toTarget(dev, '/home/ann/shop/node_modules/x/y.js')).toBe('/cache/node_modules/x/y.js')
    expect(toTarget(dev, '/home/ann/shop/node_modules')).toBe('/cache/node_modules')
    expect(toTarget(dev, '/home/ann/.claude/projects/p.jsonl')).toBe('/home/node/.claude/projects/p.jsonl')
    expect(toHost(dev, '/workspace/src/a.ts')).toBe('/home/ann/shop/src/a.ts')
    expect(toHost(dev, '/cache/node_modules/x')).toBe('/home/ann/shop/node_modules/x')
    expect(toHost(dev, '/home/node/.claude')).toBe('/home/ann/.claude')
  })

  it('matches whole folders only, not a name that starts the same', () => {
    expect(() => toTarget(dev, '/home/ann/shopping/x')).toThrow('/home/ann/shopping/x isn\'t in a folder the container shop-dev-1 mounts')
    expect(() => toHost(dev, '/workspaces')).toThrow('from this computer')
  })

  it('round-trips', () => {
    for (const p of ['/home/ann/shop', '/home/ann/shop/src/ü x.ts', '/home/ann/shop/node_modules/a', '/home/ann/.claude/x']) {
      expect(toHost(dev, toTarget(dev, p))).toBe(p)
    }
  })

  it('throws outside every mount, and for relative paths', () => {
    expect(() => toTarget(dev, '/etc/passwd')).toThrow("isn't in a folder the container shop-dev-1 mounts")
    expect(() => toHost(dev, '/usr/bin/node')).toThrow("isn't in a folder the container shop-dev-1 mounts")
    expect(() => toTarget(dev, 'src/a.ts')).toThrow("isn't an absolute path on this computer")
    expect(() => toTarget({ ...dev, mounts: [] }, '/home/ann/shop')).toThrow('mounts')
  })

  it('maps through a mount of the root', () => {
    const root: WorkspaceTarget = { kind: 'docker', container: 'c', mounts: [{ host: '/', inside: '/host' }, { host: '/srv/app', inside: '/' }] }
    expect(toTarget(root, '/etc/x')).toBe('/host/etc/x')
    expect(toTarget(root, '/srv/app')).toBe('/')
    expect(toTarget(root, '/srv/app/a')).toBe('/a')
    expect(toHost(root, '/host/etc/x')).toBe('/etc/x')
    expect(toHost(root, '/a')).toBe('/srv/app/a')
  })

  it('runs an argv through docker exec -i, with the user, the folder inside and env names', () => {
    expect(wrapArgv(dev, ['git', 'status'], '/home/ann/shop/pkg', { env: ['SLDEV_HOOK_TOKEN', 'CI'] })).toEqual({
      file: 'docker',
      args: ['exec', '-i', '-u', '1000:1000', '-w', '/workspace/pkg', '-e', 'SLDEV_HOOK_TOKEN', '-e', 'CI', 'shop-dev-1', 'git', 'status'],
      cwd: undefined
    })
  })

  it('adds -t only for a terminal, and leaves out what it has no value for', () => {
    expect(wrapArgv(dev, ['claude'], '/home/ann/shop', { tty: true }).args).toEqual(['exec', '-i', '-t', '-u', '1000:1000', '-w', '/workspace', 'shop-dev-1', 'claude'])
    expect(wrapArgv(docker, ['ls'], undefined)).toEqual({ file: 'docker', args: ['exec', '-i', 'dev', 'ls'], cwd: undefined })
    expect(wrapArgv(docker, ['ls'], undefined, { dockerExe: '/usr/local/bin/docker' }).file).toBe('/usr/local/bin/docker')
  })

  it('puts only names on the command line, never a value', () => {
    expect(() => wrapArgv(dev, ['ls'], undefined, { env: ['TOKEN=secret'] })).toThrow("isn't a variable name")
    expect(() => shellArgv(dev, 'ls', undefined, { env: ['TOKEN=secret'] })).toThrow("isn't a variable name")
  })

  it("refuses a container name docker would read as a flag, and a folder it doesn't mount", () => {
    expect(() => wrapArgv({ ...dev, container: '--privileged' }, ['ls'], undefined)).toThrow("isn't a container name")
    expect(() => wrapArgv(dev, ['ls'], '/tmp')).toThrow("isn't in a folder the container shop-dev-1 mounts")
  })

  it('passes every prompt verbatim, as its own element', () => {
    const w = wrapArgv(dev, ['claude', ...NASTY_PROMPTS], '/home/ann/shop')
    expect(w.args.slice(-NASTY_PROMPTS.length)).toEqual(NASTY_PROMPTS)
  })

  it('hands a typed command line to sh -lc as one element, after the same head', () => {
    expect(shellArgv(dev, 'npm test && echo "$HOME"', '/home/ann/shop', { env: ['CI'] })).toEqual([
      'docker', 'exec', '-i', '-u', '1000:1000', '-w', '/workspace', '-e', 'CI', 'shop-dev-1', 'sh', '-lc', 'npm test && echo "$HOME"'
    ])
    expect(shellArgv(dev, 'bash', undefined, { tty: true })).toEqual(['docker', 'exec', '-i', '-t', '-u', '1000:1000', 'shop-dev-1', 'sh', '-lc', 'bash'])
  })
})

const utf16 = (text: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

describe('wsl.exe list output', () => {
  it('reads -l -q in UTF-16LE with and without a BOM, CRLF and blank lines', () => {
    const text = 'Ubuntu\r\nUbuntu-22.04\r\n\r\nmy_distro.2\r\n'
    expect(parseDistroList(utf16(text))).toEqual(['Ubuntu', 'Ubuntu-22.04', 'my_distro.2'])
    expect(parseDistroList(utf16(text, false))).toEqual(['Ubuntu', 'Ubuntu-22.04', 'my_distro.2'])
    // decoded as UTF-8, as exec()/execFile do: NULs left in the string and the BOM turned into two U+FFFD
    expect(parseDistroList(utf16(text).toString('utf8'))).toEqual(['Ubuntu', 'Ubuntu-22.04', 'my_distro.2'])
    expect(parseDistroList(utf16(text, false).toString('utf8'))).toEqual(['Ubuntu', 'Ubuntu-22.04', 'my_distro.2'])
    expect(parseDistroList('Ubuntu\n')).toEqual(['Ubuntu'])
    expect(parseDistroList(Buffer.from('Debian\r\nUbuntu\r\n'))).toEqual(['Debian', 'Ubuntu'])
    expect(parseDistroList(utf16(''))).toEqual([])
  })

  it('gives no distros for the "no installed distributions" message -l -q prints instead', () => {
    const text =
      "Windows Subsystem for Linux has no installed distributions.\r\nYou can resolve this by installing a distribution with the instructions below:\r\n\r\nUse 'wsl.exe --list --online' to list available distributions\r\nand 'wsl.exe --install <Distro>' to install.\r\n"
    expect(parseDistroList(utf16(text))).toEqual([])
    expect(parseDistroList(utf16(text).toString('utf8'))).toEqual([])
  })

  it('reads -l -v by shape: default marker, v1 and v2, any header language', () => {
    const en = '  NAME            STATE           VERSION\r\n* Ubuntu          Running         2\r\n  Ubuntu-22.04    Stopped         2\r\n  Legacy          Stopped         1\r\n'
    const expected = [
      { name: 'Ubuntu', version: 2, isDefault: true },
      { name: 'Ubuntu-22.04', version: 2, isDefault: false },
      { name: 'Legacy', version: 1, isDefault: false }
    ]
    expect(parseDistroVersions(utf16(en))).toEqual(expected)
    expect(parseDistroVersions(utf16(en, false))).toEqual(expected)
    const de = '  NAME            STATUS          VERSION\r\n* Ubuntu          Wird ausgeführt 2\r\n'
    expect(parseDistroVersions(utf16(de))).toEqual([{ name: 'Ubuntu', version: 2, isDefault: true }])
    const fr = "  NOM             ÉTAT                  VERSION\r\n* Ubuntu          En cours d'exécution  2\r\n  Legacy          Arrêté                1\r\n"
    expect(parseDistroVersions(utf16(fr))).toEqual([
      { name: 'Ubuntu', version: 2, isDefault: true },
      { name: 'Legacy', version: 1, isDefault: false }
    ])
    const ja = '  名前            状態            バージョン\r\n* Ubuntu          Running         2\r\n'
    expect(parseDistroVersions(utf16(ja))).toEqual([{ name: 'Ubuntu', version: 2, isDefault: true }])
  })
})

describe('test host root (the fake distro on Linux)', () => {
  const root = '/tmp/wsl-root'
  const opts = { testRoot: root }

  it('reads <root>/<distro>/<path> as a distro path, only with the option', () => {
    expect(isWslPath('/tmp/wsl-root/Ubuntu/home/ann/shop', opts)).toEqual({ distro: 'Ubuntu', path: '/home/ann/shop' })
    expect(isWslPath('/tmp/wsl-root/Ubuntu', opts)).toEqual({ distro: 'Ubuntu', path: '/' })
    expect(isWslPath('/tmp/wsl-root/Ubuntu/home/ann/shop')).toBeNull()
    expect(isWslPath('/tmp/wsl-root', opts)).toBeNull()
    expect(isWslPath('/tmp/wsl-rootX/Ubuntu/x', opts)).toBeNull()
    expect(isWslPath('/home/ann/shop', opts)).toBeNull()
    // a trailing slash on the root changes nothing
    expect(isWslPath('/tmp/wsl-root/Legacy/srv', { testRoot: '/tmp/wsl-root/' })).toEqual({ distro: 'Legacy', path: '/srv' })
  })

  it('maps both ways, and leaves a path already under the root as it is', () => {
    expect(toTarget(ubuntu, '/tmp/wsl-root/Ubuntu/home/ann/a b', opts)).toBe('/home/ann/a b')
    expect(toHost(ubuntu, '/home/ann/.sldev-worktrees/shop/x', opts)).toBe('/tmp/wsl-root/Ubuntu/home/ann/.sldev-worktrees/shop/x')
    // the fake doesn't chroot, so git in it prints host paths
    expect(toHost(ubuntu, '/tmp/wsl-root/Ubuntu/home/ann/shop', opts)).toBe('/tmp/wsl-root/Ubuntu/home/ann/shop')
    expect(toTarget(ubuntu, toHost(ubuntu, '/home/ann/café', opts), opts)).toBe('/home/ann/café')
    expect(() => toTarget(ubuntu, '/tmp/wsl-root/Legacy/x', opts)).toThrow(/Legacy/)
  })

  it('keeps real UNC handling byte for byte with or without the option', () => {
    for (const p of ['\\\\wsl.localhost\\Ubuntu\\home\\ann', '\\\\wsl$\\Ubuntu\\x y', 'C:\\work\\app']) expect(toTarget(ubuntu, p, opts)).toBe(toTarget(ubuntu, p))
    expect(toHost(ubuntu, '/home/ann')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann')
    expect(toHost(ubuntu, '/mnt/c/x')).toBe('C:\\x')
    expect(wrapArgv(ubuntu, ['ls'], '/tmp/wsl-root/Ubuntu/home/ann', { ...opts, wslExe: '/f/wsl.exe' }).args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--cd', '/home/ann'])
  })
})

describe('PATH prelude', () => {
  it('keeps every argv element its own, after the fixed script', () => {
    const w = wrapArgv(ubuntu, ['claude', '-p', ...NASTY_PROMPTS], '\\\\wsl$\\Ubuntu\\repo')
    expect(w.args.slice(5, 9)).toEqual(['bash', '-lc', EXEC_ARGS, 'sldev'])
    expect(w.args.slice(9)).toEqual(['claude', '-p', ...NASTY_PROMPTS])
    expect(EXEC_ARGS).toBe(`${PATH_PRELUDE}; exec "$@"`)
    // the PATH comes in through the environment, never quoted into the script
    expect(PATH_PRELUDE).toBe('[ -n "$SLDEV_WSL_PATH" ] && PATH="$SLDEV_WSL_PATH"')
  })
})

describe('targetForPath (the resolver)', () => {
  const versions = new Map<string, 1 | 2>([
    ['ubuntu', 2],
    ['legacy', 1]
  ])
  const on = { wsl: true, versions }

  it('runs a WSL 2 folder in its distro and keeps a WSL 1 folder local', () => {
    expect(targetForPath('\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop', on)).toEqual(ubuntu)
    expect(targetForPath('\\\\wsl$\\UBUNTU\\x', on)).toEqual({ kind: 'wsl', distro: 'UBUNTU' })
    expect(targetForPath('\\\\wsl.localhost\\Legacy\\srv', on)).toEqual(local)
  })

  it('counts an unknown version (not loaded yet, or not listed) as WSL 2, its default', () => {
    expect(targetForPath('\\\\wsl.localhost\\Debian\\x', on)).toEqual({ kind: 'wsl', distro: 'Debian' })
    expect(targetForPath('\\\\wsl.localhost\\Legacy\\x', { wsl: true })).toEqual({ kind: 'wsl', distro: 'Legacy' })
  })

  it('is local for every folder where WSL cannot run, so nothing throws for a Linux user', () => {
    expect(targetForPath('\\\\wsl.localhost\\Ubuntu\\x', { wsl: false, versions })).toEqual(local)
    expect(targetForPath('/tmp/wsl-root/Ubuntu/x', { wsl: false, testRoot: '/tmp/wsl-root' })).toEqual(local)
    expect(targetForPath(undefined, on)).toEqual(local)
    expect(targetForPath('/home/ann/shop', on)).toEqual(local)
    expect(targetForPath('C:\\work', on)).toEqual(local)
  })

  it('reads the test root only when given', () => {
    expect(targetForPath('/tmp/wsl-root/Ubuntu/home/ann/shop', { ...on, testRoot: '/tmp/wsl-root' })).toEqual(ubuntu)
    expect(targetForPath('/tmp/wsl-root/Legacy/srv', { ...on, testRoot: '/tmp/wsl-root' })).toEqual(local)
    expect(targetForPath('/tmp/wsl-root/Ubuntu/home/ann/shop', on)).toEqual(local)
  })
})

describe('inWorktree', () => {
  it('is the worktree itself at the top, else the project folder inside it, in the path\'s own separators', () => {
    expect(inWorktree({ path: '/w/fix' })).toBe('/w/fix')
    expect(inWorktree({ path: '/w/fix/', sub: 'packages/app' })).toBe('/w/fix/packages/app')
    expect(inWorktree({ path: 'C:\\dev\\.sldev-worktrees\\r\\fix', sub: 'packages/app' })).toBe('C:\\dev\\.sldev-worktrees\\r\\fix\\packages\\app')
    expect(inWorktree({ path: '\\\\wsl.localhost\\Ubuntu\\home\\a\\fix', sub: 'tools/cli' })).toBe('\\\\wsl.localhost\\Ubuntu\\home\\a\\fix\\tools\\cli')
  })
})
