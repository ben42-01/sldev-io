import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { containerCandidates } from '../src/shared/containers'
import { containersForFolder, containerSettingFrom } from '../src/main/docker'

type Mount = { Type: string; Source: string; Destination: string }
const box = (name: string, mounts: Mount[], o: { running?: boolean; user?: string; image?: string } = {}) => ({
  Id: 'a'.repeat(64),
  Name: `/${name}`,
  State: { Running: o.running ?? true },
  Config: { User: o.user ?? '', Image: o.image ?? 'node:22' },
  Mounts: mounts
})
const bind = (Source: string, Destination: string): Mount => ({ Type: 'bind', Source, Destination })
const inspect = (...c: unknown[]): string => JSON.stringify(c)

describe('containerCandidates (docker inspect → the picker)', () => {
  it('offers a container that mounts the folder itself, with its user', () => {
    const out = containerCandidates(inspect(box('shop-dev', [bind('/home/ann/shop', '/workspace')], { user: '1000:1000' })), '/home/ann/shop')
    expect(out).toEqual([{ container: 'shop-dev', image: 'node:22', mounts: [{ host: '/home/ann/shop', inside: '/workspace' }], user: '1000:1000' }])
  })

  it('maps a parent mount down to the folder; a trailing slash changes nothing', () => {
    const out = containerCandidates(inspect(box('dev', [bind('/home/ann/', '/home/dev')])), '/home/ann/code/shop/')
    expect(out[0].mounts).toEqual([{ host: '/home/ann/code/shop', inside: '/home/dev/code/shop' }])
    expect(out[0].user).toBeUndefined()
  })

  it('nested mounts: the deepest bind holding the folder wins, binds inside it keep their own place', () => {
    const out = containerCandidates(
      inspect(box('dev', [bind('/home/ann', '/home/dev'), bind('/home/ann/shop', '/workspace'), bind('/home/ann/shop/data', '/data'), bind('/srv/cache', '/cache')])),
      '/home/ann/shop'
    )
    expect(out[0].mounts).toEqual([
      { host: '/home/ann/shop', inside: '/workspace' },
      { host: '/home/ann/shop/data', inside: '/data' }
    ])
  })

  it('no match: a sibling sharing a prefix, a subfolder-only mount, another folder', () => {
    const c = inspect(box('a', [bind('/home/ann/shop2', '/w')]), box('b', [bind('/home/ann/shop/web', '/w')]), box('c', [bind('/srv', '/srv')]))
    expect(containerCandidates(c, '/home/ann/shop')).toEqual([])
  })

  it('a volume or tmpfs at the same place is never a bind; stopped containers are never offered', () => {
    const c = inspect(
      box('vol', [{ Type: 'volume', Source: '/var/lib/docker/volumes/x/_data', Destination: '/workspace' }, { Type: 'volume', Source: '/home/ann/shop', Destination: '/w' }]),
      box('tmp', [{ Type: 'tmpfs', Source: '', Destination: '/home/ann/shop' }]),
      box('off', [bind('/home/ann/shop', '/workspace')], { running: false })
    )
    expect(containerCandidates(c, '/home/ann/shop')).toEqual([])
  })

  it('matches the folder through another spelling (its real path) but saves the path it was opened at', () => {
    const out = containerCandidates(inspect(box('dev', [bind('/data/ann/shop', '/workspace')])), '/home/ann/shop', ['/data/ann/shop'])
    expect(out[0].mounts).toEqual([{ host: '/home/ann/shop', inside: '/workspace' }])
  })

  it('a mount of / reaches everything; bad JSON, bad names and relative folders give nothing', () => {
    expect(containerCandidates(inspect(box('root', [bind('/', '/host')])), '/home/ann/shop')[0].mounts).toEqual([{ host: '/home/ann/shop', inside: '/host/home/ann/shop' }])
    expect(containerCandidates('not json', '/home/ann/shop')).toEqual([])
    expect(containerCandidates('{}', '/home/ann/shop')).toEqual([])
    expect(containerCandidates(inspect(box('-bad', [bind('/home/ann/shop', '/w')])), '/home/ann/shop')).toEqual([])
    expect(containerCandidates(inspect(box('dev', [bind('/home/ann/shop', '/w')])), 'shop')).toEqual([])
  })
})

/** a fake docker: `ps -q` lists $FAKE_PICK_DIR/ps, `inspect` prints $FAKE_PICK_DIR/inspect.json */
const FAKE = `#!/bin/sh
case "$1" in
  ps) cat "$FAKE_PICK_DIR/ps" ;;
  inspect) cat "$FAKE_PICK_DIR/inspect.json" ;;
  *) echo "fake docker: $*" >&2; exit 1 ;;
esac
`

describe.skipIf(process.platform === 'win32')('containersForFolder through a fake docker', () => {
  let dir: string
  let project: string
  const path0 = process.env.PATH
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-pick-'))
    project = join(dir, 'real', 'shop')
    mkdirSync(project, { recursive: true })
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin', 'docker'), FAKE, { mode: 0o755 })
    symlinkSync(join(dir, 'real'), join(dir, 'link'))
    writeFileSync(join(dir, 'ps'), `${'a'.repeat(64)}\n${'b'.repeat(64)}\n`)
    writeFileSync(
      join(dir, 'inspect.json'),
      inspect(box('shop-dev', [bind(join(dir, 'real'), '/src')]), box('db', [bind('/srv/pg', '/var/lib/postgresql')]), box('named', [bind(project, '/workspace')], { user: 'node' }))
    )
    process.env.PATH = `${join(dir, 'bin')}:${path0}`
    process.env.FAKE_PICK_DIR = dir
  })
  afterAll(() => {
    process.env.PATH = path0
    delete process.env.FAKE_PICK_DIR
    rmSync(dir, { recursive: true, force: true })
  })

  it('off Linux it offers nothing and says so', async () => {
    expect(await containersForFolder(project, 'win32')).toEqual({ kind: 'unsupported', platform: 'win32' })
    expect(await containersForFolder(project, 'darwin')).toMatchObject({ kind: 'unsupported' })
  })

  it.runIf(process.platform === 'linux')('keeps the containers mounting the folder; no user configured → the folder owner uid:gid', async () => {
    const s = statSync(project)
    // opened through a symlink: matched by its real path, mapped from the path it was opened at
    const opened = join(dir, 'link', 'shop')
    const r = await containersForFolder(opened)
    expect(r).toEqual({
      kind: 'ok',
      candidates: [
        { container: 'shop-dev', image: 'node:22', mounts: [{ host: opened, inside: '/src/shop' }], user: `${s.uid}:${s.gid}` },
        { container: 'named', image: 'node:22', mounts: [{ host: opened, inside: '/workspace' }], user: 'node' }
      ]
    })
    expect(await containerSettingFrom(project, 'named')).toEqual({ kind: 'docker', container: 'named', mounts: [{ host: project, inside: '/workspace' }], user: 'node' })
    await expect(containerSettingFrom(project, 'db')).rejects.toThrow(/isn't running or doesn't mount/)
  })

  it.runIf(process.platform === 'linux')('Docker not answering is said plainly', async () => {
    writeFileSync(join(dir, 'bin', 'docker'), '#!/bin/sh\necho "Cannot connect to the Docker daemon" >&2\nexit 1\n', { mode: 0o755 })
    try {
      expect(await containersForFolder(project)).toEqual({ kind: 'no-docker', error: 'Cannot connect to the Docker daemon' })
    } finally {
      writeFileSync(join(dir, 'bin', 'docker'), FAKE, { mode: 0o755 })
    }
  })
})
