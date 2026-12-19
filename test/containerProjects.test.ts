import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContainerSetting } from '../src/shared/types'
import { containerProblem, containerToStart, parseInspect } from '../src/shared/containers'
import { containerSettingFor, projectTargetKey, installPlace, resolveByPurpose, type WorkspaceTarget } from '../src/shared/workspaceTarget'
import { containerResolver, execShell, pathResolver, ptyLaunch, setTargetResolver, targetFor, type Resolver } from '../src/main/exec'
import { run } from '../src/main/git'
import { containerProjectTarget, readyTarget, startContainer } from '../src/main/docker'
import { writeBriefFile } from '../src/main/missionTargets'

const local: WorkspaceTarget = { kind: 'local' }
const dev = (host = '/home/ann/shop', inside = '/workspace'): ContainerSetting => ({ kind: 'docker', container: 'shop-dev', mounts: [{ host, inside }], user: '1000:1000' })

describe('containerSettingFor', () => {
  const settings = { '/home/ann/shop': dev(), '/home/ann/shop/services/api/': { ...dev('/home/ann/shop/services/api', '/api'), container: 'api-dev' } }

  it('finds the folder itself, its subfolders and the deepest setting; nothing for a sibling that only shares a prefix', () => {
    expect(containerSettingFor('/home/ann/shop', settings)?.setting.container).toBe('shop-dev')
    expect(containerSettingFor('/home/ann/shop/', settings)?.folder).toBe('/home/ann/shop')
    expect(containerSettingFor('/home/ann/shop/.sldev/worktrees/x', settings)?.setting.container).toBe('shop-dev')
    expect(containerSettingFor('/home/ann/shop/services/api/src', settings)).toMatchObject({ folder: '/home/ann/shop/services/api', setting: { container: 'api-dev' } })
    expect(containerSettingFor('/home/ann/shop2', settings)).toBeNull()
    expect(containerSettingFor('/home/ann', settings)).toBeNull()
  })

  it('ignores relative, empty and Windows paths, and entries that are not docker settings', () => {
    expect(containerSettingFor(undefined, settings)).toBeNull()
    expect(containerSettingFor('', settings)).toBeNull()
    expect(containerSettingFor('shop', settings)).toBeNull()
    expect(containerSettingFor('C:\\shop', { 'C:\\shop': dev() })).toBeNull()
    expect(containerSettingFor('/x', { '/x': { kind: 'wsl' } as unknown as ContainerSetting })).toBeNull()
  })
})

describe('resolveByPurpose', () => {
  const settings = { '/home/ann/shop': dev() }
  const byPath = (p: string | undefined): WorkspaceTarget => (p?.startsWith('/wsl/') ? { kind: 'wsl', distro: 'Ubuntu' } : local)

  it('runs the project in the container by name, and keeps the app (git, gh, docker, editors) here', () => {
    expect(resolveByPurpose('/home/ann/shop/src', 'run', settings, byPath)).toEqual({ kind: 'docker', container: 'shop-dev', mounts: [{ host: '/home/ann/shop', inside: '/workspace' }], user: '1000:1000' })
    expect(resolveByPurpose('/home/ann/shop/src', 'app', settings, byPath)).toEqual(local)
  })

  it('leaves every folder without a setting to its path, both purposes alike', () => {
    for (const purpose of ['app', 'run'] as const) {
      expect(resolveByPurpose('/home/ann/other', purpose, settings, byPath)).toEqual(local)
      expect(resolveByPurpose('/wsl/home', purpose, settings, byPath)).toEqual({ kind: 'wsl', distro: 'Ubuntu' })
      expect(resolveByPurpose(undefined, purpose, settings, byPath)).toEqual(local)
    }
  })

  it('names a container project by its container for what is kept per target', () => {
    const t = { kind: 'docker', container: 'shop-dev', running: true, state: 'running' } as const
    expect(projectTargetKey(t)).toBe('docker:shop-dev')
    expect(installPlace(t)).toBe('installed in the container shop-dev')
  })
})

describe('containerResolver', () => {
  const wsl: Resolver = (cwd) => (cwd?.startsWith('/wsl/') ? { kind: 'wsl', distro: 'Ubuntu' } : local)
  const settings = (): Record<string, ContainerSetting> => ({ '/home/ann/shop': dev() })

  it('ignores container settings off Linux, where Docker projects are not supported', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const r = containerResolver(settings, wsl, platform)
      expect(r('/home/ann/shop', 'run')).toEqual(local)
    }
  })

  it('reads the settings on every call, so a change applies at once', () => {
    let s: Record<string, ContainerSetting> = {}
    const r = containerResolver(() => s, wsl, 'linux')
    expect(r('/home/ann/shop', 'run')).toEqual(local)
    s = { '/home/ann/shop': dev() }
    expect(r('/home/ann/shop', 'run').kind).toBe('docker')
    expect(r('/wsl/x', 'app')).toEqual({ kind: 'wsl', distro: 'Ubuntu' })
  })

  it('keeps the WSL path resolver exactly as it was for both purposes', () => {
    const r = containerResolver(settings, pathResolver(() => undefined), 'linux')
    expect(r('/home/ann/other', 'run')).toEqual(local)
    expect(r('/home/ann/other', 'app')).toEqual(local)
  })
})

describe('container state', () => {
  const ID = 'a'.repeat(64)

  it('reads docker inspect: running, stopped, missing, Docker not answering', () => {
    expect(parseInspect(0, `${ID} true\n`, '')).toEqual({ state: 'running', id: ID })
    expect(parseInspect(0, `${ID} false\n`, '')).toEqual({ state: 'stopped', id: ID })
    expect(parseInspect(1, '', 'Error: No such container: shop-dev\n')).toEqual({ state: 'missing' })
    expect(parseInspect(1, '', 'error: no such object: shop-dev')).toEqual({ state: 'missing' })
    expect(parseInspect(1, '', 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\nIs it running?')).toEqual({
      state: 'unavailable',
      detail: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.'
    })
    expect(parseInspect(0, 'garbage', '').state).toBe('unavailable')
  })

  it('says why nothing ran, and only a stopped container offers Start', () => {
    expect(containerProblem('shop-dev', { state: 'running', id: ID })).toBeNull()
    const stopped = containerProblem('shop-dev', { state: 'stopped', id: ID })!
    expect(stopped).toContain('never on this computer')
    expect(containerToStart(`Error invoking remote method 'pty:create': Error: ${stopped}`)).toBe('shop-dev')
    expect(containerToStart(containerProblem('shop-dev', { state: 'missing' }))).toBeNull()
    expect(containerToStart(containerProblem('shop-dev', { state: 'unavailable', detail: 'x' }))).toBeNull()
    expect(containerToStart(undefined)).toBeNull()
  })
})

/**
 * A fake docker CLI: `inspect` answers from $FAKE_DOCKER_STATE (`<id> <running>`, or no file: no such container),
 * `start` marks it running, `exec` prints its arguments; every call is logged.
 */
const FAKE = `#!/bin/sh
echo "$*" >> "$FAKE_DOCKER_DIR/calls"
case "$1" in
  inspect)
    [ -f "$FAKE_DOCKER_DIR/state" ] || { echo "Error: No such container: $7" >&2; exit 1; }
    cat "$FAKE_DOCKER_DIR/state" ;;
  start)
    id=$(cut -d' ' -f1 "$FAKE_DOCKER_DIR/state"); [ "$2" = "$id" ] || exit 1
    echo "$id true" > "$FAKE_DOCKER_DIR/state"; echo "$2" ;;
  exec) for a; do printf 'arg:%s\\n' "$a"; done ;;
  *) echo "fake docker: $*" >&2; exit 1 ;;
esac
`

describe.skipIf(process.platform === 'win32')('a container project through a fake docker', () => {
  let root: string
  let project: string
  let other: string
  let fake: string
  const path0 = process.env.PATH
  const ID1 = '1'.repeat(64)
  const ID2 = '2'.repeat(64)
  const state = (s: string | null): void => {
    const f = join(fake, 'state')
    if (s === null) rmSync(f, { force: true })
    else writeFileSync(f, `${s}\n`)
  }
  const calls = (): string[] => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : [])

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-container-'))
    project = join(root, 'shop')
    other = join(root, 'other')
    fake = join(root, 'fake')
    mkdirSync(join(fake, 'bin'), { recursive: true })
    mkdirSync(project)
    mkdirSync(other)
    writeFileSync(join(fake, 'bin', 'docker'), FAKE, { mode: 0o755 })
    execFileSync('git', ['init', '-q', project])
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  beforeEach(() => {
    process.env.PATH = `${join(fake, 'bin')}:${path0}`
    process.env.FAKE_DOCKER_DIR = fake
    rmSync(join(fake, 'calls'), { force: true })
    state(`${ID1} true`)
    setTargetResolver(containerResolver(() => ({ [project]: { kind: 'docker', container: 'shop-dev', mounts: [{ host: project, inside: '/workspace' }], user: '1000:1000' } }), pathResolver(() => undefined), 'linux'))
  })
  afterEach(() => {
    process.env.PATH = path0
    delete process.env.FAKE_DOCKER_DIR
    setTargetResolver(null)
  })

  it('runs git here and a terminal or typed command in the container', async () => {
    const top = await run('git', ['rev-parse', '--show-toplevel'], project)
    expect(top).toMatchObject({ code: 0, stdout: `${project}\n` })
    expect(calls()).toEqual([])
    const l = ptyLaunch(targetFor(project, 'run'), { cols: 80, rows: 24, cwd: project }, { ...(process.env as Record<string, string>) }, { platform: 'linux' })
    expect(l.file).toBe(join(fake, 'bin', 'docker'))
    expect((l.args as string[]).slice(0, 7)).toEqual(['exec', '-i', '-t', '-u', '1000:1000', '-w', '/workspace'])
    const s = await execShell(targetFor(project, 'run'), 'npm test', project)
    expect(s.stdout.split('\n').filter((x) => x.startsWith('arg:')).slice(-4)).toEqual(['arg:shop-dev', 'arg:sh', 'arg:-lc', 'arg:npm test'])
  })

  it('readyTarget: the container target while it runs; a local folder never asks docker', async () => {
    expect(await readyTarget(project)).toMatchObject({ kind: 'docker', container: 'shop-dev' })
    expect(calls()).toEqual(['inspect --type container --format {{.Id}} {{.State.Running}} shop-dev'])
    rmSync(join(fake, 'calls'))
    expect(await readyTarget(other)).toEqual(local)
    expect(calls()).toEqual([])
  })

  it("writes a long brief into the project's mailbox, named as the container sees it; a local folder's stays in userData", () => {
    const data = join(root, 'data')
    const brief = 'x'.repeat(13_000)
    expect(writeBriefFile(data, 'm-long', brief, project)).toBe('/workspace/.sldev/runs/hooks/m-long.brief.md')
    expect(readFileSync(join(project, '.sldev', 'runs', 'hooks', 'm-long.brief.md'), 'utf8')).toBe(brief)
    expect(readFileSync(join(project, '.sldev', 'runs', '.gitignore'), 'utf8')).toBe('*\n')
    // a worktree's mission uses the main checkout's mailbox, which the container mounts
    const tree = join(project, '.sldev', 'worktrees', 'feat')
    expect(writeBriefFile(data, 'm-tree', 'go', tree)).toBe('/workspace/.sldev/runs/hooks/m-tree.brief.md')
    expect(writeBriefFile(data, 'm-here', 'go', other)).toBe(join(data, 'briefs', 'm-here.md'))
    expect(writeBriefFile(data, 'm-none', 'go')).toBe(join(data, 'briefs', 'm-none.md'))
    expect(() => writeBriefFile(data, '../x', 'go', project)).toThrow('Bad mission id')
    expect(calls()).toEqual([])
  })

  it('a stopped or missing container stops with the reason, and nothing runs', async () => {
    state(`${ID1} false`)
    const stopped = await readyTarget(project).catch((e: Error) => e.message)
    expect(containerToStart(stopped)).toBe('shop-dev')
    expect(await containerProjectTarget('shop-dev')).toMatchObject({ kind: 'docker', running: false, state: 'stopped' })
    state(null)
    await expect(readyTarget(project)).rejects.toThrow('no container named "shop-dev"')
    expect(calls().some((c) => c.startsWith('exec'))).toBe(false)
  })

  it('Start starts it by its id now, and a container recreated under the same name keeps working', async () => {
    state(`${ID1} false`)
    await startContainer('shop-dev')
    expect(calls()).toContain(`start ${ID1}`)
    expect(await containerProjectTarget('shop-dev')).toMatchObject({ running: true, state: 'running' })
    // recreated: a new id, the same name
    state(`${ID2} true`)
    expect(await readyTarget(project)).toMatchObject({ kind: 'docker', container: 'shop-dev' })
  })
})
