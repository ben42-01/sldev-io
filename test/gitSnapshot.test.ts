import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { BRANCH_LIST_FORMAT, countPorcelain, parseSections, SECTION, SNAPSHOT_SCRIPT, snapshotFromSections, worktreeStatusesFromSections } from '../src/shared/git'
import type { WorktreeInfo } from '../src/shared/types'
import { pathResolver, setTargetResolver } from '../src/main/exec'
import { addWorktree, branchList, listWorktrees, removeWorktree, snapshot, worktreeStatus, worktreeStatuses } from '../src/main/git'

const sec = (name: string, out: string, code = 0, err = ''): string => `${SECTION}<${name}>${out}${SECTION}</${name} ${code}>${err}${SECTION}.`
const same = (p: string): string => p

describe('the marked sections', () => {
  it('reads each section whole, NULs, newlines and marks-like text in it included', () => {
    const text = sec('a', 'x\0y\n') + 'noise between' + sec('b', '', 128, 'fatal: nope\n') + sec('c', '<c> </c 1>')
    expect(parseSections(text)).toEqual({
      a: { out: 'x\0y\n', code: 0, err: '' },
      b: { out: '', code: 128, err: 'fatal: nope\n' },
      c: { out: '<c> </c 1>', code: 0, err: '' }
    })
  })

  it('leaves out a section that was cut short', () => {
    expect(parseSections(sec('a', '1') + `${SECTION}<b>half`)).toEqual({ a: { out: '1', code: 0, err: '' } })
    expect(parseSections('')).toEqual({})
  })

  it('is not a repository when the first section says so, and an error when git said nothing at all', () => {
    expect(snapshotFromSections(parseSections(sec('repo', '', 128, 'fatal: not a git repository')), same)).toEqual({ repo: false, status: null, branches: null, worktrees: null, worktreesError: '' })
    expect(() => snapshotFromSections({}, same)).toThrow(/no output/)
  })

  it("throws status's error, and keeps the rest when only the worktrees or branches fail", () => {
    const ok = sec('repo', 'true\n') + sec('toplevel', '/r\n')
    expect(() => snapshotFromSections(parseSections(ok + sec('status', '', 128, 'fatal: index file corrupt\n')), same)).toThrow('fatal: index file corrupt')
    const s = snapshotFromSections(
      parseSections(ok + sec('status', '# branch.oid (initial)\n# branch.head main\n') + sec('branches', '', 1, 'boom') + sec('worktrees', '', 129, 'unknown option -z') + sec('worktrees-lines', '', 1, 'worktree list failed\n')),
      same
    )
    expect(s).toMatchObject({ repo: true, branches: null, worktrees: null, worktreesError: 'worktree list failed' })
    expect(s.status?.branch).toBe('main')
  })

  it('turns the paths git printed into host paths', () => {
    const wt = 'worktree /home/ann/shop\0HEAD abc\0branch refs/heads/main\0\0worktree /home/ann/.sldev-worktrees/shop/a b\0HEAD def\0branch refs/heads/x\0\0'
    const br = ['refs/heads/x', ' ', '1700000000', '', '/home/ann/.sldev-worktrees/shop/a b', 'subject'].join('\0') + '\n'
    const s = snapshotFromSections(parseSections(sec('repo', 'true\n') + sec('status', '') + sec('toplevel', '/home/ann/shop\n') + sec('branches', br) + sec('worktrees', wt)), (p) => `H:${p}`)
    expect(s.worktrees?.map((w) => w.path)).toEqual(['H:/home/ann/shop', 'H:/home/ann/.sldev-worktrees/shop/a b'])
    expect(s.branches?.local[0].worktree).toBe('H:/home/ann/.sldev-worktrees/shop/a b')
  })

  it('counts porcelain lines and reads worktree statuses by index', () => {
    expect(countPorcelain(' M a\n?? b\nA  c\n?? d e\n')).toEqual({ modified: 2, untracked: 2 })
    expect(countPorcelain('')).toEqual({ modified: 0, untracked: 0 })
    const infos: WorktreeInfo[] = [
      { path: 'H/a', branch: 'a', base: 'main', repo: 'H/r' },
      { path: 'H/gone', branch: 'g', base: 'main', repo: 'H/r' },
      { path: 'H/broken', branch: 'b', base: 'main', repo: 'H/r' }
    ]
    expect(worktreeStatusesFromSections(parseSections(sec('status0', '?? x\n M y\n') + sec('ahead0', '3\n') + sec('gone1', '')), infos)).toEqual({
      'H/a': { exists: true, modified: 1, untracked: 1, unmerged: 3 },
      'H/gone': { exists: false, modified: 0, untracked: 0, unmerged: 0 }
    })
  })

  it('runs as a real bash script: an empty repository, and a folder that is no repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sldev-snap-'))
    try {
      const run = (): string => execFileSync('bash', ['-c', SNAPSHOT_SCRIPT, 'sldev', BRANCH_LIST_FORMAT], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } })
      expect(snapshotFromSections(parseSections(run()), same).repo).toBe(false)
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
      const s = snapshotFromSections(parseSections(run()), same)
      expect(s).toMatchObject({ repo: true, branches: { local: [], remote: [] }, worktreesError: '' })
      expect(s.status).toMatchObject({ branch: 'main', head: null })
      expect(s.worktrees).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform === 'win32')('Git view through the fake wsl.exe', () => {
  const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
  let root: string
  let repo: string
  let log: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const gitIn = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const wsl = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_LOG', log)
    setTargetResolver(pathResolver(() => undefined))
  }
  const calls = (): string[][] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : [])

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-git-'))
    log = join(root, 'wsl-calls.log')
    repo = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    mkdirSync(repo, { recursive: true })
    gitIn(repo, 'init', '-q', '-b', 'main')
    gitIn(repo, 'config', 'user.email', 'e2e@example.invalid')
    gitIn(repo, 'config', 'user.name', 'e2e')
    writeFileSync(join(repo, 'a.txt'), 'a\n')
    gitIn(repo, 'add', '.')
    gitIn(repo, 'commit', '-q', '-m', 'first')
    gitIn(repo, 'branch', 'feature/x')
    writeFileSync(join(repo, 'new file.txt'), 'n\n')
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

  it('adds, lists and removes a worktree in the distro, with host paths throughout', async () => {
    wsl()
    rmSync(log, { force: true })
    const wt = await addWorktree(repo, 'café', '')
    // the folder rule is unchanged: next to the repo, so inside the distro
    expect(wt.path).toBe(join(root, 'Ubuntu', 'home', 'ann', '.sldev-worktrees', 'shop', 'café'))
    expect(wt.repo).toBe(repo)
    expect(existsSync(join(wt.path, 'a.txt'))).toBe(true)
    // git got the distro's paths, and ran in the distro
    const add = calls().find((c) => c.includes('worktree') && c.includes('add'))!
    expect(add.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--cd', '/home/ann/shop'])
    expect(add).toContain('/home/ann/.sldev-worktrees/shop/café')
    const list = await listWorktrees(repo)
    expect(list.map((w) => w.path)).toEqual([repo, wt.path])
    expect((await branchList(repo)).local.find((b) => b.name === wt.branch)?.worktree).toBe(wt.path)
    expect(await worktreeStatus(wt)).toEqual({ exists: true, modified: 0, untracked: 0, unmerged: 0 })
    await removeWorktree(wt, { deleteBranch: true, discard: false })
    expect(existsSync(wt.path)).toBe(false)
    const remove = calls().find((c) => c.includes('remove'))!
    expect(remove).not.toContain('--force')
    expect(remove).toContain('/home/ann/.sldev-worktrees/shop/café')
  })

  it('gives the same snapshot and statuses locally and in WSL, in at most 2 wsl.exe calls whatever the number of worktrees', async () => {
    wsl()
    // a path with a space (a branch can't have one, so made by hand) and one with non-ASCII
    const spaced = join(root, 'Ubuntu', 'home', 'ann', '.sldev-worktrees', 'shop', 'two words')
    gitIn(repo, 'worktree', 'add', '-q', '-b', 'two', spaced)
    const made = [await addWorktree(repo, 'one', ''), { path: spaced, branch: 'two', base: 'main', repo }, await addWorktree(repo, 'ünï', '')]
    writeFileSync(join(made[1].path, 'dirty.txt'), 'x\n')
    gitIn(made[2].path, 'commit', '-q', '--allow-empty', '-m', 'ahead')
    const infos: WorktreeInfo[] = [...made.map((w) => ({ ...w, base: 'main' })), { path: join(root, 'Ubuntu', 'home', 'ann', 'gone'), branch: 'x', base: 'main', repo }]

    rmSync(log, { force: true })
    const inWsl = await snapshot(repo)
    const wslStatuses = await worktreeStatuses(infos)
    expect(calls()).toHaveLength(2)
    expect(calls().every((c) => c.slice(0, 2).join(' ') === '-d Ubuntu')).toBe(true)

    setTargetResolver(null)
    const local = await snapshot(repo)
    const localStatuses = await worktreeStatuses(infos)
    expect(inWsl).toEqual(local)
    expect(wslStatuses).toEqual(localStatuses)
    expect(inWsl.worktrees?.map((w) => w.path)).toEqual([repo, ...made.map((w) => w.path)])
    expect(inWsl.status).toMatchObject({ branch: 'main', untracked: 1 })
    expect(wslStatuses[made[1].path]).toEqual({ exists: true, modified: 0, untracked: 1, unmerged: 0 })
    expect(wslStatuses[made[2].path]).toEqual({ exists: true, modified: 0, untracked: 0, unmerged: 1 })
    expect(wslStatuses[infos[3].path]).toEqual({ exists: false, modified: 0, untracked: 0, unmerged: 0 })
    for (const w of made) await removeWorktree(w, { deleteBranch: true, discard: true })
  })

  it('says a folder in the distro is no repository, in one call', async () => {
    wsl()
    const plain = join(root, 'Ubuntu', 'home', 'ann', 'notes')
    mkdirSync(plain, { recursive: true })
    set('GIT_CEILING_DIRECTORIES', root)
    rmSync(log, { force: true })
    expect(await snapshot(plain)).toEqual({ repo: false, status: null, branches: null, worktrees: null, worktreesError: '' })
    expect(calls()).toHaveLength(1)
  })
})
