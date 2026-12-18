import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContainerSetting } from '../src/shared/types'
import { posixRelative, relativeGitFile } from '../src/shared/git'
import { containerSettingFor, inRepoWorktreeRoot } from '../src/shared/workspaceTarget'
import { containerResolver, pathResolver, setTargetResolver } from '../src/main/exec'
import { addWorktree, findPrWorktree, keepGitFileRelative } from '../src/main/git'
import { readDir } from '../src/main/fs'

const dev = (host: string): ContainerSetting => ({ kind: 'docker', container: 'shop-dev', mounts: [{ host, inside: '/workspace' }] })

describe('relative .git file', () => {
  it('measures a path between two folders without the file system', () => {
    expect(posixRelative('/r/.sldev/worktrees/x', '/r/.git/worktrees/x')).toBe('../../../.git/worktrees/x')
    expect(posixRelative('/a/b/', '/a/b')).toBe('.')
    expect(posixRelative('/a/./b/../c', '/a/d')).toBe('../d')
    expect(posixRelative('/', '/a')).toBe('a')
  })

  it('rewrites an absolute gitdir and leaves a relative one, or anything else, alone', () => {
    expect(relativeGitFile('/home/ann/shop/.sldev/worktrees/fix', 'gitdir: /home/ann/shop/.git/worktrees/fix\n')).toBe('gitdir: ../../../.git/worktrees/fix\n')
    expect(relativeGitFile('/home/ann/shop/.sldev/worktrees/fix', 'gitdir: /home/ann/shop/.git/worktrees/fix1\r\n')).toBe('gitdir: ../../../.git/worktrees/fix1\n')
    expect(relativeGitFile('/home/ann/shop/.sldev/worktrees/fix', 'gitdir: ../../../.git/worktrees/fix\n')).toBeNull()
    expect(relativeGitFile('/home/ann/shop/.sldev/worktrees/fix', '[core]\n')).toBeNull()
    expect(relativeGitFile('relative', 'gitdir: /x/.git/worktrees/y\n')).toBeNull()
  })

  it('finds the in-repo worktree a path is in', () => {
    expect(inRepoWorktreeRoot('/r/.sldev/worktrees/x')).toBe('/r/.sldev/worktrees/x')
    expect(inRepoWorktreeRoot('/r/.sldev/worktrees/x/sub/dir/')).toBe('/r/.sldev/worktrees/x')
    expect(inRepoWorktreeRoot('/r/.sldev/worktrees')).toBeNull()
    expect(inRepoWorktreeRoot('/r/.sldev-worktrees/r/x')).toBeNull()
    expect(inRepoWorktreeRoot('/r/src')).toBeNull()
  })

  it("gives a worktree of a project opened in a subfolder its project's container", () => {
    const settings = { '/home/ann/mono/web': dev('/home/ann/mono') }
    expect(containerSettingFor('/home/ann/mono/.sldev/worktrees/fix/web/src', settings)?.folder).toBe('/home/ann/mono/web')
    expect(containerSettingFor('/home/ann/mono/.sldev/worktrees/fix/api', settings)).toBeNull()
    expect(containerSettingFor('/home/ann/other/.sldev/worktrees/fix/web', settings)).toBeNull()
  })
})

describe('worktrees of a docker project (real git, no docker needed)', () => {
  let tmp: string
  let repo: string
  let plain: string
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const init = (dir: string): void => {
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.email', 't@example.com')
    git(dir, 'config', 'user.name', 'T')
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'first')
  }

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'sldev-inrepo-')))
    repo = join(tmp, 'shop')
    plain = join(tmp, 'plain')
    init(repo)
    init(plain)
    setTargetResolver(containerResolver(() => ({ [repo]: dev(repo) }), pathResolver(() => undefined), 'linux'))
  })
  afterAll(() => {
    setTargetResolver(null)
    rmSync(tmp, { recursive: true, force: true })
  })

  it('puts the worktree in .sldev/worktrees, git-ignored, with a relative .git file and no repository extension', async () => {
    const wt = await addWorktree(repo, 'fix-login', 'main')
    expect(wt.path).toBe(join(repo, '.sldev', 'worktrees', 'fix-login'))
    expect(readFileSync(join(repo, '.sldev', 'worktrees', '.gitignore'), 'utf8')).toBe('*\n')
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toBe('gitdir: ../../../.git/worktrees/fix-login\n')
    // the record's back-pointer stays absolute: only the host's git reads it
    expect(readFileSync(join(repo, '.git', 'worktrees', 'fix-login', 'gitdir'), 'utf8').trim()).toBe(join(wt.path, '.git'))
    expect(() => git(repo, 'config', '--get', 'extensions.relativeWorktrees')).toThrow()

    // commits there land on the branch, and the host still lists and keeps the worktree
    writeFileSync(join(wt.path, 'b.txt'), 'b\n')
    git(wt.path, 'add', '-A')
    git(wt.path, 'commit', '-qm', 'from the worktree')
    expect(git(repo, 'log', '-1', '--format=%s', wt.branch)).toBe('from the worktree')
    git(repo, 'worktree', 'prune')
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${wt.path}`)
  })

  it('puts the .git file back to relative when it is absolute again (a host `git worktree repair` of a broken link)', async () => {
    const wt = await addWorktree(repo, 'move-me', 'main')
    const moved = join(repo, '.sldev', 'worktrees', 'moved')
    git(repo, 'worktree', 'move', wt.path, moved)
    // what repair writes, as git does for a link it had to fix
    writeFileSync(join(moved, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'move-me')}\n`)
    expect(await keepGitFileRelative(join(moved, 'src'))).toBe(true)
    expect(readFileSync(join(moved, '.git'), 'utf8')).toBe('gitdir: ../../../.git/worktrees/move-me\n')
    expect(await keepGitFileRelative(moved)).toBe(false)
    expect(git(moved, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('sldev/move-me')
  })

  it('leaves the main checkout and other folders alone', async () => {
    expect(await keepGitFileRelative(repo)).toBe(false)
    expect(await keepGitFileRelative(undefined)).toBe(false)
    expect(await keepGitFileRelative(join(repo, '.sldev', 'worktrees', 'nothing-here'))).toBe(false)
  })

  it('makes a worktree started from inside one of them in the main checkout, not nested', async () => {
    const first = await addWorktree(repo, 'outer', 'main')
    const second = await addWorktree(first.path, 'inner', 'main')
    expect(dirname(second.path)).toBe(join(repo, '.sldev', 'worktrees'))
  })

  it('looks for PR review worktrees in .sldev/worktrees too', async () => {
    expect(await findPrWorktree(repo, 7)).toBeNull()
  })

  it('still puts a local project’s worktrees in ../.sldev-worktrees, with git’s own .git file', async () => {
    const wt = await addWorktree(plain, 'feature', 'main')
    expect(wt.path).toBe(join(tmp, '.sldev-worktrees', 'plain', 'feature'))
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toMatch(/^gitdir: \//)
    expect(existsSync(join(plain, '.sldev'))).toBe(false)
  })

  it('hides .sldev/worktrees in the Explorer, and only there', async () => {
    const names = (await readDir(join(repo, '.sldev'))).map((e) => e.name)
    expect(names).not.toContain('worktrees')
    mkdirSync(join(repo, 'worktrees'), { recursive: true })
    expect((await readDir(repo)).map((e) => e.name)).toContain('worktrees')
  })
})
