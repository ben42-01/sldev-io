import { existsSync, mkdirSync, promises as fsp } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import {
  BRANCH_LIST_FORMAT,
  hostBranches,
  hostWorktrees,
  parseBranchList,
  parseRemoteBranches,
  parseSections,
  parseStatus,
  parseWorktrees,
  relativeGitFile,
  SNAPSHOT_SCRIPT,
  snapshotFromSections,
  WORKTREE_STATUS_SCRIPT,
  worktreeStatusArgs,
  worktreeStatusesFromSections
} from '@shared/git'
import { COMMIT_LOG_FORMAT, parseCommitLog, sinceArg } from '@shared/gitStats'
import { GRAPH_LOG_FORMAT, githubWebUrl, parseGraphLog, type GraphLog } from '@shared/gitGraph'
import { parseGrep, type Use } from '@shared/review'
import type { BaseMoved } from '@shared/ship'
import { ghCallProblem, ghProblemMessage } from '@shared/github'
import { cloneError, folderNameProblem } from '@shared/newProject'
import { inRepoWorktreeRoot, IN_REPO_WORKTREES, samePath, windowsSlashes } from '@shared/workspaceTarget'
import { checkPrNumber, planPrWorktree, prFolder, prRef, progressPercent, type PrProgress, type PrWorktree } from '@shared/prs'
import type { ActivityCommit, DiffStat, GitBranchList, GitSnapshot, GitStatus, GitWorktree, WorktreeInfo, WorktreeStatus } from '@shared/types'
import * as proc from './exec'

interface ExecResult {
  code: number
  stdout: string
  stderr: string
}

export async function run(cmd: string, args: string[], cwd: string, timeout = 30000): Promise<ExecResult> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
  try {
    const r = await proc.exec(proc.targetFor(cwd, 'app'), [cmd, ...args], cwd, { timeout, maxBuffer: 64 * 1024 * 1024, env })
    return {
      code: r.code,
      stdout: r.stdout,
      // a timeout kills git mid-way, and its last line ("Updating files: 30%") alone reads like a git error
      stderr: r.killed ? `${cmd} ${args[0] ?? ''} timed out after ${Math.round(timeout / 1000)} s${r.stderr.trim() ? `\n${r.stderr}` : ''}` : r.stderr || (r.error ? String(r.error.message) : '')
    }
  } catch (e) {
    // a target that can't run here (WSL off Windows): an error like any other, run() never rejects
    return { code: 1, stdout: '', stderr: (e as Error).message }
  }
}

/** A big repository's checkout takes minutes; run's 30 s default killed git at "Updating files: 30%". */
const CHECKOUT_MS = 30 * 60 * 1000

const git = (args: string[], cwd: string, timeout?: number): Promise<ExecResult> => run('git', args, cwd, timeout)

/**
 * Paths cross into git and back here, and nowhere else: a path argument goes as the target of `cwd` sees it, a path
 * git printed comes back as the host's. Both are identity for a local project, so the rest of this module and every
 * caller keep working with host paths, in the form `cwd` has: a project opened as `\\wsl$\…` gets `\\wsl$\…` back,
 * never a second spelling of its own folder.
 */
const toGit = (cwd: string, p: string): string => proc.targetPath(proc.targetFor(cwd, 'app'), p)
const fromGit = (cwd: string, p: string): string => {
  if (!p) return p
  const target = proc.targetFor(cwd, 'app')
  // git for Windows prints `C:/Users/…`; the app keeps one spelling, `C:\Users\…`
  return target.kind === 'local' ? (process.platform === 'win32' ? windowsSlashes(p) : p) : proc.hostPath(target, p, cwd)
}

/** Whether two host paths of `cwd`'s repository are the same folder, however git and the app spelled them. */
const sameIn = (cwd: string, a: string, b: string): boolean => samePath(a, b, proc.pathOptions(proc.targetFor(cwd, 'app')))

/** The working tree's top folder, as a host path. */
async function toplevel(cwd: string): Promise<string> {
  return fromGit(cwd, (await ok(['rev-parse', '--show-toplevel'], cwd)).trim())
}

/** /dev/null as the git that runs for `cwd` names it */
const nullFile = (cwd: string): string => (proc.targetFor(cwd, 'app').kind === 'local' && process.platform === 'win32' ? 'NUL' : '/dev/null')

/**
 * git with `--progress` output read as it comes: `onProgress` gets each new percentage (git writes them to stderr
 * with \r). Only the last few KB of stderr are kept for the error, never the whole progress stream.
 */
function gitProgress(args: string[], cwd: string, timeout: number, onProgress: (p: PrProgress) => void, phase: PrProgress['phase']): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let last = -1
    let killed = false
    const p = proc.spawnProcess(proc.targetFor(cwd, 'app'), ['git', ...args], cwd, { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PROGRESS_DELAY: '0' } })
    const timer = setTimeout(() => {
      killed = true
      p.kill()
    }, timeout)
    p.stdout.on('data', (c: Buffer) => {
      if (stdout.length < 65536) stdout += c.toString()
    })
    p.stderr.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-4096)
      const pr = progressPercent(stderr.slice(-256))
      // the fetch's own phases (counting, compressing, receiving, resolving) each run 0→100: only receiving says how far
      if (pr && (phase === 'checkout' || /Receiving objects/.test(stderr.slice(-256))) && pr.percent !== last) {
        last = pr.percent
        onProgress({ phase, percent: pr.percent })
      }
    })
    const done = (code: number, err?: Error): void => {
      clearTimeout(timer)
      // the error keeps git's message lines, not the progress lines in front of it
      const msg = stderr.split(/[\r\n]+/).filter((l) => l && !progressPercent(l)).join('\n')
      resolve({ code, stdout, stderr: killed ? `git ${args[0]} timed out after ${Math.round(timeout / 1000)} s${msg ? `\n${msg}` : ''}` : msg || err?.message || '' })
    }
    p.on('error', (e) => done(1, e))
    p.on('close', (code) => done(killed ? 1 : (code ?? 1)))
  })
}

async function ok(args: string[], cwd: string, timeout?: number): Promise<string> {
  const r = await git(args, cwd, timeout)
  if (r.code !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} failed`)
  return r.stdout
}

export async function gitBranch(cwd: string): Promise<string | null> {
  const r = await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)
  return r.code === 0 ? r.stdout.trim() || null : null
}

export async function head(cwd: string): Promise<string | null> {
  const r = await git(['rev-parse', 'HEAD'], cwd)
  return r.code === 0 ? r.stdout.trim() : null
}

/** How many commits HEAD has after `from`; null when `from` is gone or no longer in HEAD's history (a rebase, a reset). */
export async function commitsSince(cwd: string, from: string): Promise<number | null> {
  if (!/^[0-9a-f]{7,64}$/i.test(from)) return null
  const anc = await git(['merge-base', '--is-ancestor', from, 'HEAD'], cwd)
  if (anc.code !== 0) return null
  const r = await git(['rev-list', '--count', `${from}..HEAD`], cwd)
  return r.code === 0 ? Number(r.stdout.trim()) || 0 : null
}

export async function isRepo(cwd: string): Promise<boolean> {
  return (await git(['rev-parse', '--is-inside-work-tree'], cwd)).stdout.trim() === 'true'
}

export async function branches(cwd: string): Promise<string[]> {
  const r = await git(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads'], cwd)
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []
}

/**
 * Check out `branch`, only from a working tree without uncommitted changes to tracked files: git itself
 * would carry them over to the other branch, or refuse when they'd be overwritten. Either way nothing
 * changes until the tree is clean, and the error lists the files. Untracked files are left to git.
 */
export async function switchBranch(cwd: string, branch: string): Promise<void> {
  if (!branch || branch.startsWith('-')) throw new Error(`Not a branch: "${branch}"`)
  const dirty = (await ok(['status', '--porcelain', '--untracked-files=no'], cwd)).split('\n').filter(Boolean)
  if (dirty.length) {
    const files = dirty.slice(0, 20).map((l) => `\t${l.slice(3)}`)
    if (dirty.length > 20) files.push(`\t… and ${dirty.length - 20} more`)
    throw new Error(`error: Your local changes would be carried over to ${branch}:\n${files.join('\n')}\nPlease commit or stash them before you switch branches.\nAborting`)
  }
  await ok(['switch', branch], cwd, CHECKOUT_MS)
}

/** Local and remote-tracking branches with their last commit, most recent first. */
export async function branchList(cwd: string): Promise<GitBranchList> {
  const root = (await git(['rev-parse', '--show-toplevel'], cwd)).stdout.trim()
  // compared with the worktree paths git prints, so both as git prints them; turned into host paths after
  const list = parseBranchList(await ok(['for-each-ref', '--sort=-committerdate', `--format=${BRANCH_LIST_FORMAT}`, 'refs/heads', 'refs/remotes'], cwd), root || toGit(cwd, cwd))
  return hostBranches(list, (p) => fromGit(cwd, p))
}

/** Branch, upstream, ahead/behind and counts of staged, unstaged, untracked and conflicted files. */
export async function status(cwd: string): Promise<GitStatus> {
  return parseStatus(await ok(['status', '--porcelain=v2', '--branch', '--untracked-files=all'], cwd))
}

/** Fetch every remote and drop remote branches that are gone. Never pushes. */
export async function fetch(cwd: string): Promise<string> {
  const r = await git(['fetch', '--all', '--prune'], cwd, 120000)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'git fetch failed')
  // git reports what it fetched on stderr
  return (r.stdout + r.stderr).trim()
}

/**
 * Fast-forward the current branch to its upstream, and nothing else: no merge commit, no rebase,
 * whatever pull.rebase / pull.ff say. A branch that has diverged fails with git's own message.
 */
export async function pull(cwd: string): Promise<string> {
  const r = await git(['-c', 'pull.rebase=false', '-c', 'pull.ff=only', 'pull', '--ff-only', '--no-rebase', '--no-edit'], cwd, 120000)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'git pull failed')
  return (r.stdout + r.stderr).trim()
}

/**
 * Create branch `name` at `base` (HEAD when empty), and check it out when `switchTo`. The name goes
 * through `git check-ref-format --branch` first, so git never sees a name it would reject or reinterpret.
 */
export async function createBranch(cwd: string, name: string, base: string, switchTo: boolean): Promise<string> {
  const branch = await checkBranchName(cwd, name)
  if (base.startsWith('-')) throw new Error(`Not a valid base: "${base}"`)
  const start = base.trim() ? [base.trim()] : []
  if (switchTo) await ok(['switch', '--no-track', '-c', branch, ...start], cwd, CHECKOUT_MS)
  else await ok(['branch', '--no-track', branch, ...start], cwd)
  return branch
}

/** The trimmed name when git would take it as a branch exactly as written; throws otherwise. */
async function checkBranchName(cwd: string, name: string): Promise<string> {
  const branch = name.trim()
  // a leading dash would be read as an option by the commands that follow
  if (!branch || branch.startsWith('-')) throw new Error(`Not a valid branch name: "${name}"`)
  const check = await git(['check-ref-format', '--branch', branch], cwd)
  // check-ref-format expands "@{-1}" and the like into another branch's name; only take names as written
  if (check.code !== 0 || check.stdout.trim() !== branch) throw new Error(`Not a valid branch name: "${name}"`)
  return branch
}

/** The checked-out branch, or the commit when HEAD is detached. */
async function currentRef(cwd: string): Promise<string> {
  const b = await gitBranch(cwd)
  return (b && b !== 'HEAD' ? b : await head(cwd)) || 'HEAD'
}

const branchExists = async (repo: string, branch: string): Promise<boolean> => (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo)).code === 0

/** Every worktree of the repository `cwd` belongs to, the main one first. */
export async function listWorktrees(cwd: string): Promise<GitWorktree[]> {
  // -z (git 2.36+) keeps paths with newlines whole; older git gets the line form
  const z = await git(['worktree', 'list', '--porcelain', '-z'], cwd)
  return hostWorktrees(parseWorktrees(z.code === 0 ? z.stdout : await ok(['worktree', 'list', '--porcelain'], cwd)), (p) => fromGit(cwd, p))
}

/**
 * Everything the Git view shows for `root` in one call: whether it's a repository, its status, branches and
 * worktrees. Locally these are the usual commands (status and branches in parallel); in WSL one script in the
 * distro prints them all, so a refresh costs one wsl.exe start, not five.
 */
export async function snapshot(root: string): Promise<GitSnapshot> {
  if (proc.targetFor(root, 'app').kind === 'local') {
    if (!(await isRepo(root))) return { repo: false, status: null, branches: null, worktrees: null, worktreesError: '' }
    const [st, branches] = await Promise.all([status(root), branchList(root).catch(() => null)])
    try {
      return { repo: true, status: st, branches, worktrees: await listWorktrees(root), worktreesError: '' }
    } catch (e) {
      return { repo: true, status: st, branches, worktrees: null, worktreesError: (e as Error).message }
    }
  }
  const r = await run('bash', ['-c', SNAPSHOT_SCRIPT, 'sldev', BRANCH_LIST_FORMAT], root)
  const sections = parseSections(r.stdout)
  if (!sections.repo) throw new Error(r.stderr.trim() || 'git produced no output')
  return snapshotFromSections(sections, (p) => fromGit(root, p))
}

/**
 * The status of every worktree, by path (what removing one would lose). Locally one worktreeStatus each, in
 * parallel; in WSL one script in the distro for all of them. A worktree whose status couldn't be read is left out.
 */
export async function worktreeStatuses(infos: WorktreeInfo[]): Promise<Record<string, WorktreeStatus>> {
  const out: Record<string, WorktreeStatus> = {}
  const remote = new Map<string, WorktreeInfo[]>()
  const local: WorktreeInfo[] = []
  for (const w of infos) {
    const t = proc.targetFor(w.repo, 'app')
    if (t.kind === 'wsl') remote.set(t.distro.toLowerCase(), [...(remote.get(t.distro.toLowerCase()) ?? []), w])
    else local.push(w)
  }
  await Promise.all([
    ...local.map(async (w) => {
      const st = await worktreeStatus(w).catch(() => null)
      if (st) out[w.path] = st
    }),
    ...[...remote.values()].map(async (group) => {
      // a base or branch starting with a dash would be an option to rev-list: such a worktree gets no status
      group = group.filter((w) => !w.base.startsWith('-') && !w.branch.startsWith('-'))
      // one stale worktree's repo that's gone would fail the whole distro's call before the script starts
      const cwd = group.find((w) => existsSync(w.repo))?.repo
      if (!cwd) return
      const args = worktreeStatusArgs(group, (p) => toGit(cwd, p))
      const r = await run('bash', ['-c', WORKTREE_STATUS_SCRIPT, 'sldev', ...args], cwd, 120000)
      Object.assign(out, worktreeStatusesFromSections(parseSections(r.stdout), group))
    })
  ])
  return out
}

/** Remote-tracking branches ("origin/main"), most recent commit first. */
export async function remoteBranches(cwd: string): Promise<string[]> {
  return parseRemoteBranches(await ok(['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/remotes'], cwd))
}

/**
 * Where board pick-up starts a card: the project's default branch (`wanted` when set, else `<remote>/HEAD`, else
 * main or master) as it is on the remote right after fetching it, never whatever branch the main checkout is on.
 * The local branch name when it is exactly the remote's commit, else the remote-tracking ref (local is behind,
 * ahead or diverged). A remote that can't be fetched is an error, never a silent stale start. A repository with
 * no remote starts from its local default branch (or the current one).
 */
export async function pickupBase(cwd: string, wanted?: string): Promise<{ ref: string; commit: string }> {
  const name = wanted?.trim() || undefined
  if (name?.startsWith('-')) throw new Error(`Not a valid base: "${name}"`)
  const sha = async (ref: string): Promise<string | null> => {
    const r = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)
    return r.code === 0 ? r.stdout.trim() : null
  }
  const remotes = (await git(['remote'], cwd)).stdout.split('\n').map((s) => s.trim()).filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (remote) {
    const f = await git(['fetch', '--quiet', '--prune', remote], cwd, 60000)
    if (f.code !== 0) throw new Error(`Couldn't fetch ${remote}, so it didn't start from a possibly stale ${name ?? 'base'}: ${(f.stderr.trim().split('\n').pop() || `git fetch exited ${f.code}`).trim()}`)
    let branch = name
    if (!branch) {
      const head = (await git(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], cwd)).stdout.trim()
      if (head.startsWith(`${remote}/`)) branch = head.slice(remote.length + 1)
      else for (const b of ['main', 'master']) if (!branch && (await sha(`refs/remotes/${remote}/${b}`))) branch = b
    }
    const up = branch ? await sha(`refs/remotes/${remote}/${branch}`) : null
    if (branch && up) return { ref: (await sha(`refs/heads/${branch}`)) === up ? branch : `${remote}/${branch}`, commit: up }
    if (name && !(await sha(`refs/heads/${name}`))) throw new Error(`There is no branch ${name} on ${remote} or here to start from`)
  }
  // no remote, or the remote doesn't have it: the local branch
  let local = name
  if (!local) for (const b of ['main', 'master']) if (!local && (await sha(`refs/heads/${b}`))) local = b
  local ??= await currentRef(cwd)
  const commit = await sha(local)
  if (!commit) throw new Error(`There is no ${local} to start from`)
  return { ref: local, commit }
}

/** A pull request goes into a branch on GitHub: "origin/master" (work started from the upstream) is "master" there. */
async function prBase(cwd: string, base: string): Promise<string> {
  const slash = base.indexOf('/')
  if (slash < 0 || (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${base}`], cwd)).code === 0) return base
  return (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${base}`], cwd)).code === 0 ? base.slice(slash + 1) : base
}

export interface AddWorktreeOptions {
  /** check out this branch, which must exist, instead of creating one; `base` is only recorded (what "ahead" counts from) */
  existing?: boolean
  /** a branch typed by hand: taken as written (no sldev/ prefix), and an error rather than -2 when it is taken */
  exact?: boolean
}

/** A project that runs in a container keeps its worktrees inside the folder the container mounts. */
const worktreesInRepo = (folder: string): boolean => proc.targetFor(folder, 'run').kind === 'docker'

/** `<main checkout>/.sldev/worktrees`, made and git-ignored (a `.gitignore` holding `*`, as prepareRunDir does for runs). */
async function inRepoWorktreeDir(main: string): Promise<string> {
  const dir = join(main, ...IN_REPO_WORKTREES.split('/'))
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(join(dir, '.gitignore'), '*\n')
  return dir
}

/**
 * Keep the `.git` file of the app's in-repo worktree that `path` is in (a docker project's) relative, so the
 * container's git finds the repository: the app writes it after creating the worktree, and a host `git worktree
 * repair` or `move` writes it absolute again, so it's checked before anything starts there. True when it was rewritten;
 * false for any other folder (a main checkout, a worktree in ../.sldev-worktrees), left as it is.
 */
export async function keepGitFileRelative(path: string | undefined): Promise<boolean> {
  const root = path ? inRepoWorktreeRoot(path) : null
  if (!root) return false
  const file = join(root, '.git')
  // a folder (not a worktree) can't be read as a file: left alone
  const text = await fsp.readFile(file, 'utf8').catch(() => null)
  if (text === null) return false
  // git writes the record's real path, so measure from the worktree's real path too (a symlinked projects folder)
  const next = relativeGitFile(await fsp.realpath(root).catch(() => root), text)
  if (!next) return false
  const tmp = `${file}.sldev-tmp`
  await fsp.writeFile(tmp, next)
  await fsp.rename(tmp, file)
  return true
}

/**
 * Create an isolated worktree next to the repo: ../.sldev-worktrees/<repo>/<folder>, for missions and
 * by hand from the Git view. A project that runs in a container gets it in <main checkout>/.sldev/worktrees/<folder>
 * instead, inside the mount, with a relative `.git` file (keepGitFileRelative). For missions, `name` is the branch: "feature/dark-mode" as it is, or a
 * bare slug, which goes under sldev/ as before, and both branch and folder get -2, -3… when taken.
 * The folder is the name with its slashes turned into dashes. `base` '' is the current branch.
 */
export async function addWorktree(root: string, name: string, base: string, opts: AddWorktreeOptions = {}): Promise<WorktreeInfo> {
  const top = await toplevel(root)
  if (base.trim().startsWith('-')) throw new Error(`Not a valid base: "${base}"`)
  // record a name or commit as the base, never "HEAD", which moves on
  const start = base.trim() || (await currentRef(top))
  const byHand = !!(opts.existing || opts.exact)
  const wanted = byHand ? await checkBranchName(top, name) : name.includes('/') ? name : `sldev/${name}`
  const taken = await branchExists(top, wanted)
  if (opts.existing && !taken) throw new Error(`There is no branch "${wanted}"`)
  if (opts.exact && !opts.existing && taken) throw new Error(`A branch "${wanted}" already exists. Pick it as an existing branch, or choose another name.`)
  const inRepo = worktreesInRepo(root)
  const dir = inRepo ? await inRepoWorktreeDir(await mainCheckout(top)) : join(dirname(top), '.sldev-worktrees', basename(top))
  mkdirSync(dir, { recursive: true })
  const folder = (byHand ? wanted : name).replace(/\//g, '-')
  let path = join(dir, folder)
  let branch = wanted
  for (let i = 2; existsSync(path) || (!byHand && (await branchExists(top, branch))); i++) {
    path = join(dir, `${folder}-${i}`)
    if (!byHand) branch = `${wanted}-${i}`
  }
  // a project opened in a subfolder of its repository: where that folder is in the new worktree
  const sub = (await git(['rev-parse', '--show-prefix'], root)).stdout.trim().replace(/\/+$/, '')
  if (opts.existing) await ok(['worktree', 'add', toGit(top, path), branch], top, CHECKOUT_MS)
  else await ok(['worktree', 'add', '-b', branch, toGit(top, path), start], top, CHECKOUT_MS)
  if (inRepo) await keepGitFileRelative(path)
  return sub ? { path, branch, base: start, repo: top, sub } : { path, branch, base: start, repo: top }
}

/** Drop git's records of worktrees whose folders are gone. Their branches stay. */
export async function pruneWorktrees(cwd: string): Promise<void> {
  await ok(['worktree', 'prune'], cwd)
}

/**
 * `git status --porcelain` counted as it streams: a worktree of a big repository (or one whose checkout was cut
 * short, where every missing file is a line) prints megabytes, and buffering and splitting that held main up.
 */
function countStatus(cwd: string, timeout = 120000): Promise<{ modified: number; untracked: number }> {
  return new Promise((resolve) => {
    let modified = 0
    let untracked = 0
    let atLineStart = true
    let first = ''
    const p = proc.spawnProcess(proc.targetFor(cwd, 'app'), ['git', 'status', '--porcelain', '--untracked-files=all'], cwd, { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    const timer = setTimeout(() => p.kill(), timeout)
    p.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('latin1')
      for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (atLineStart) {
          first = c
          atLineStart = false
        } else if (first) {
          if (first === '?' && c === '?') untracked++
          else modified++
          first = ''
        }
        if (c === '\n') atLineStart = true
      }
    })
    p.stderr.resume()
    const done = (): void => {
      clearTimeout(timer)
      resolve({ modified, untracked })
    }
    p.on('error', done)
    p.on('close', done)
  })
}

/** What removing a worktree would lose: uncommitted files, and commits only its branch has. */
export async function worktreeStatus(wt: WorktreeInfo): Promise<WorktreeStatus> {
  if (!existsSync(wt.path)) return { exists: false, modified: 0, untracked: 0, unmerged: 0 }
  const [{ modified, untracked }, ahead] = await Promise.all([countStatus(wt.path), git(['rev-list', '--count', `${wt.base}..${wt.branch}`], wt.repo)])
  return { exists: true, modified, untracked, unmerged: ahead.code === 0 ? Number(ahead.stdout.trim()) || 0 : 0 }
}

/**
 * Remove a mission's worktree. Without `discard`, git refuses when the folder has uncommitted or
 * untracked files, so work is never thrown away unless the user acknowledged exactly that.
 */
export async function removeWorktree(wt: WorktreeInfo, opts: { deleteBranch: boolean; discard: boolean }): Promise<void> {
  if (existsSync(wt.path)) await ok(['worktree', 'remove', ...(opts.discard ? ['--force'] : []), toGit(wt.repo, wt.path)], wt.repo)
  else await git(['worktree', 'prune'], wt.repo)
  if (opts.deleteBranch) await ok(['branch', '-D', wt.branch], wt.repo)
}

/** Unified diff of everything that changed since `base` (committed, staged, unstaged and untracked). */
export async function diff(cwd: string, base: string): Promise<string> {
  const mergeBase = (await git(['merge-base', base, 'HEAD'], cwd)).stdout.trim() || base
  const tracked = await ok(['diff', '--no-color', '--no-ext-diff', mergeBase], cwd)
  const untracked = (await git(['ls-files', '--others', '--exclude-standard'], cwd)).stdout.split('\n').filter(Boolean).slice(0, 100)
  const nul = nullFile(cwd)
  const parts = await Promise.all(untracked.map((f) => git(['diff', '--no-color', '--no-index', '--', nul, f], cwd).then((r) => r.stdout)))
  return tracked + parts.join('')
}

/** A file as it was at the mission's base (the merge base, like diff), or '' if it didn't exist there. */
export async function baseVersion(cwd: string, base: string, path: string): Promise<string> {
  const mergeBase = (await git(['merge-base', base, 'HEAD'], cwd)).stdout.trim() || base
  const r = await git(['show', `${mergeBase}:${path}`], cwd)
  return r.code === 0 ? r.stdout : ''
}

/** The files a branch changed since it left `base` (committed, uncommitted and new), for the board's "shares files" flag. */
export async function changedFiles(cwd: string, base: string): Promise<string[]> {
  if (!base || base.startsWith('-')) throw new Error(`Not a valid base: "${base}"`)
  const mergeBase = (await git(['merge-base', base, 'HEAD'], cwd)).stdout.trim() || base
  const [tracked, untracked] = await Promise.all([git(['diff', '--name-only', '--no-renames', mergeBase, '--'], cwd), git(['ls-files', '--others', '--exclude-standard'], cwd)])
  if (tracked.code !== 0) throw new Error(tracked.stderr.trim() || 'git diff failed')
  return [...new Set([...tracked.stdout.split('\n'), ...untracked.stdout.split('\n')].filter(Boolean))].sort()
}

export async function diffStat(cwd: string, base: string): Promise<DiffStat> {
  const mergeBase = (await git(['merge-base', base, 'HEAD'], cwd)).stdout.trim() || base
  const r = await git(['diff', '--shortstat', mergeBase], cwd)
  const untracked = (await git(['ls-files', '--others', '--exclude-standard'], cwd)).stdout.split('\n').filter(Boolean)
  const nul = nullFile(cwd)
  const added = await Promise.all(
    untracked.slice(0, 100).map((f) => git(['diff', '--numstat', '--no-index', '--', nul, f], cwd).then((x) => Number(x.stdout.split('\t')[0]) || 0))
  )
  const n = (re: RegExp): number => Number(re.exec(r.stdout)?.[1] ?? 0)
  return { files: n(/(\d+) files? changed/) + untracked.length, insertions: n(/(\d+) insertions?/) + added.reduce((a, b) => a + b, 0), deletions: n(/(\d+) deletions?/) }
}

export async function commitAll(cwd: string, message: string): Promise<string> {
  // nothing to commit is not an error
  if (!(await ok(['status', '--porcelain'], cwd)).trim()) return ''
  await ok(['add', '-A'], cwd)
  return ok(['commit', '-m', message], cwd)
}

/**
 * Merge `branch` into `into` in the main checkout, locally (no PR). The checkout must already be on `into`:
 * merging into whatever happens to be checked out there is how a branch ends up somewhere unexpected.
 */
export async function merge(repo: string, branch: string, into?: string): Promise<string> {
  if (into) {
    const on = await gitBranch(repo)
    if (on !== into) throw new Error(`The main checkout (${repo}) is on ${on || 'a detached HEAD'}, not ${into}. Switch it to ${into} first, or merge through the pull request.`)
  }
  const r = await git(['merge', '--no-ff', '--no-edit', branch], repo)
  if (r.code === 0) return (r.stdout + r.stderr).trim()
  const out = (r.stderr + '\n' + r.stdout).trim()
  // a conflict leaves the checkout mid-merge; say how to get out, not just git's wall of text
  if (/CONFLICT|Automatic merge failed/.test(out)) {
    await git(['merge', '--abort'], repo)
    throw new Error(`${branch} conflicts with ${into ?? 'the checked-out branch'}; the merge was undone. Resolve it in the worktree (merge ${into ?? 'the base'} into it), or through the pull request.`)
  }
  if (/would be overwritten/.test(out)) throw new Error(`The main checkout has uncommitted changes in files this branch touches. Commit or stash them there first, or merge through the pull request.\n\n${out}`)
  throw new Error(out || 'git merge failed')
}

export async function pushAndCreatePr(cwd: string, branch: string, base: string, title: string, body?: string): Promise<string> {
  await ok(['push', '-u', 'origin', branch], cwd)
  const r = await run('gh', ['pr', 'create', '--head', branch, '--base', await prBase(cwd, base), '--title', title, ...(body ? ['--body', body] : ['--fill'])], cwd, 60000)
  if (r.code !== 0) {
    const target = proc.targetFor(cwd, 'app')
    const problem = ghCallProblem(r, target)
    throw new Error(problem ? ghProblemMessage(problem, target) : r.stderr.trim() || 'gh pr create failed')
  }
  return r.stdout.trim().split('\n').pop() ?? ''
}

/** Pushes new commits to a branch that already has a pull request. */
export async function push(cwd: string, branch: string): Promise<void> {
  await ok(['push', 'origin', branch], cwd)
}

const SKIP_DIRS = ['node_modules', 'dist', 'build', 'out', 'vendor', 'coverage', '.next', 'target', '__pycache__']

/**
 * Where names are used in the checkout, for the review's blast radius: `git grep -w` over tracked and
 * untracked (not ignored) files, local only. Capped (names, output, time) so a huge repo can't stall the
 * review; `capped` says the list is cut short.
 */
export function uses(cwd: string, names: string[]): Promise<{ uses: Use[]; capped: boolean }> {
  const words = [...new Set(names.filter((n) => /^[A-Za-z_$][\w$]{2,80}$/.test(n)))].slice(0, 25)
  if (!words.length) return Promise.resolve({ uses: [], capped: false })
  const args = ['grep', '-z', '-n', '-I', '-w', '-F', '--untracked', '--no-color', ...words.flatMap((w) => ['-e', w]), '--', '.', ...SKIP_DIRS.map((d) => `:(exclude,glob)**/${d}/**`)]
  const MAX = 2000
  return proc.exec(proc.targetFor(cwd, 'app'), ['git', ...args], cwd, { timeout: 8000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).then(
    (r) => {
      const e = r.error
      // 1 is "nothing found"; a timeout or too much output keeps what came so far
      const cut = !!e && (r.killed || r.overflow)
      if (e && !cut && e.code !== 1) return { uses: [], capped: false }
      const found = parseGrep(String(r.stdout ?? ''), MAX)
      return { uses: found, capped: cut || found.length >= MAX }
    },
    () => ({ uses: [], capped: false })
  )
}

export async function listFiles(cwd: string): Promise<string[]> {
  const r = await git(['ls-files', '--cached', '--others', '--exclude-standard'], cwd)
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean).slice(0, 50000) : []
}

/**
 * Commits on HEAD since midnight of day `from` (YYYY-MM-DD, local time), for the activity charts: exactly
 * what `git log --since` lists. A repository without commits has none, which isn't an error.
 */
export async function activityCommits(cwd: string, from: string): Promise<ActivityCommit[]> {
  const r = await git(['log', `--since=${sinceArg(from)}`, `--format=${COMMIT_LOG_FORMAT}`], cwd, 60000)
  if (r.code !== 0) {
    if (/does not have any commits|bad default revision/i.test(r.stderr)) return []
    throw new Error(r.stderr.trim() || 'git log failed')
  }
  return parseCommitLog(r.stdout)
}

/**
 * The last `limit` commits of every branch, tag and remote, children before parents, for the commit graph.
 * One more than asked is read to know whether there are more.
 */
export async function graphLog(cwd: string, limit = 300): Promise<GraphLog> {
  const n = Math.max(1, Math.min(Math.floor(limit), 20000))
  const [log, remotes, origin] = await Promise.all([
    git(['log', '--all', '--topo-order', '--no-color', `--max-count=${n + 1}`, `--format=${GRAPH_LOG_FORMAT}`], cwd),
    git(['remote'], cwd),
    git(['remote', 'get-url', 'origin'], cwd)
  ])
  // a repo without commits has nothing to draw, which isn't an error
  if (log.code !== 0 && !/does not have any commits|unknown revision/.test(log.stderr)) throw new Error(log.stderr.trim() || 'git log failed')
  const commits = parseGraphLog(log.code === 0 ? log.stdout : '', remotes.stdout.split('\n').filter(Boolean))
  return { commits: commits.slice(0, n), more: commits.length > n, githubUrl: origin.code === 0 ? githubWebUrl(origin.stdout) : null }
}

/** One commit's own changes, as a unified diff (a merge against its first parent). */
export async function showCommit(cwd: string, sha: string): Promise<string> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) throw new Error(`Not a commit: "${sha}"`)
  return ok(['show', '--no-color', '--no-ext-diff', '--format=', '--first-parent', '-m', sha], cwd)
}

/** when each remote was last fetched for the ship bar, so a Review tab polling every 15 s doesn't fetch every time */
const lastFetch = new Map<string, number>()
const FETCH_EVERY_MS = 5 * 60_000

/**
 * How far the base moved since the branch in `cwd` left it, before anything is pushed: the commits on the base
 * that HEAD doesn't have, and a trial merge (`git merge-tree --write-tree`, git 2.38+) that names the files that
 * would conflict without touching the worktree, the index or any ref. The base is compared as it is on its
 * upstream when the local branch is only behind it (fetched at most every 5 minutes).
 */
export async function baseMoved(cwd: string, base: string): Promise<BaseMoved> {
  if (!base || base.startsWith('-')) throw new Error(`Not a valid base: "${base}"`)
  const remote = (await git(['config', '--get', `branch.${base}.remote`], cwd)).stdout.trim()
  if (remote && remote !== '.') {
    const key = `${fromGit(cwd, (await git(['rev-parse', '--git-common-dir'], cwd)).stdout.trim())}\0${remote}`
    if (Date.now() - (lastFetch.get(key) ?? 0) > FETCH_EVERY_MS) {
      lastFetch.set(key, Date.now())
      await git(['fetch', '--quiet', '--prune', remote], cwd, 60000)
    }
  }
  const ref = await upstreamIfBehind(cwd, base)
  const [count, log] = await Promise.all([
    git(['rev-list', '--count', `HEAD..${ref}`, '--'], cwd),
    git(['log', '--no-color', '--max-count=50', '--format=%H%x00%s', `HEAD..${ref}`, '--'], cwd)
  ])
  if (log.code !== 0 || count.code !== 0) throw new Error((log.stderr || count.stderr).trim() || `git log HEAD..${ref} failed`)
  const commits = log.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, subject = ''] = l.split('\0')
      return { sha, subject }
    })
  const behind = Number(count.stdout.trim()) || commits.length
  return { base, ref, behind, commits, conflicts: behind ? await trialMerge(cwd, ref) : [] }
}

/** `base`'s upstream when the local branch only lags it (no fetch here), else `base` itself */
async function upstreamIfBehind(cwd: string, base: string): Promise<string> {
  const upstream = (await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${base}@{upstream}`], cwd)).stdout.trim()
  if (!upstream) return base
  const [local, up] = await Promise.all([git(['rev-parse', base], cwd), git(['rev-parse', upstream], cwd)])
  if (local.code !== 0 || up.code !== 0 || local.stdout.trim() === up.stdout.trim()) return base
  return (await git(['merge-base', '--is-ancestor', base, upstream], cwd)).code === 0 ? upstream : base
}

/** Files that would conflict merging `ref` into HEAD, computed in memory; null when this git can't tell (before 2.38). */
export async function trialMerge(cwd: string, ref: string): Promise<string[] | null> {
  const r = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', ref, 'HEAD'], cwd)
  // 0: clean, 1: conflicts; anything else (an old git without --write-tree) says nothing either way
  if (r.code === 0) return []
  if (r.code !== 1) return null
  // the first line is the tree git would write; the conflicted files follow
  return [...new Set(r.stdout.split('\n').slice(1).filter(Boolean))]
}

/**
 * Merge `ref` (the base) into the branch checked out in the worktree `cwd`, for the ship bar's Update and check.
 * Refused while tracked files have uncommitted changes. A conflict is undone (`merge --abort`) and its files
 * returned, so the worktree is left exactly as it was. Nothing is pushed.
 */
export async function mergeBaseInto(cwd: string, ref: string): Promise<{ merged: boolean; conflicts: string[]; output: string }> {
  if (!ref || ref.startsWith('-')) throw new Error(`Not a valid base: "${ref}"`)
  const dirty = (await ok(['status', '--porcelain', '--untracked-files=no'], cwd)).split('\n').filter(Boolean)
  if (dirty.length) throw new Error(`${dirty.length} changed file${dirty.length === 1 ? '' : 's'} not committed in the worktree. Commit them first, then update.`)
  const r = await git(['merge', '--no-ff', '--no-edit', ref], cwd, 120000)
  const output = (r.stdout + r.stderr).trim()
  if (r.code === 0) return { merged: true, conflicts: [], output }
  if (/CONFLICT|Automatic merge failed/.test(output)) {
    const files = (await git(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.split('\n').filter(Boolean)
    await git(['merge', '--abort'], cwd)
    return { merged: false, conflicts: files, output }
  }
  throw new Error(output || 'git merge failed')
}

/** The main checkout of the repository `cwd` belongs to (also from inside one of its worktrees). */
async function mainCheckout(cwd: string): Promise<string> {
  const main = (await listWorktrees(cwd)).find((w) => w.isMain && !w.bare)
  return main?.path ?? (await toplevel(cwd))
}

/** PR `n`'s review worktree of the main checkout `top`: next to it, or inside it for a docker project (`root` decides). */
const prWorktreePath = (root: string, top: string, n: number): string =>
  worktreesInRepo(root) ? join(top, ...IN_REPO_WORKTREES.split('/'), prFolder(n)) : join(dirname(top), '.sldev-worktrees', basename(top), prFolder(n))

/**
 * Check out the head of pull request `n` for review: fetch `pull/<n>/head` from `remote` (GitHub serves it for
 * every PR, forks included) into refs/sldev/pr/<n>, outside the user's branches, then a detached worktree at
 * ../.sldev-worktrees/<repo>/pr-<n>. Asked again at the same commit, the worktree is reused; when the PR has new
 * commits, it is moved to them (not when files were changed there). `headSha` (gh's headRefOid from the list) is
 * only compared: the fetched head is what GitHub has now, and `listedOther` says the list was out of date. Nothing is pushed, and the main checkout is never touched.
 */
export async function prWorktree(root: string, n: number, headSha?: string, remote = 'origin', onProgress: (p: PrProgress) => void = () => undefined): Promise<PrWorktree> {
  checkPrNumber(n)
  if (!remote || remote.startsWith('-')) throw new Error(`Not a remote: "${remote}"`)
  const top = await mainCheckout(root)
  return onePerPr(top, n, () => checkOutPrHead(top, prWorktreePath(root, top, n), n, headSha, remote, onProgress))
}

const prBusy = new Map<string, Promise<unknown>>()

/**
 * Run `f` once the last checkout or removal of PR `n` in repository `top` is over: two at once (two windows, or
 * a helper started while the tab checks out) both fetched and ran `git worktree add`, and one failed on the lock.
 */
function onePerPr<T>(top: string, n: number, f: () => Promise<T>): Promise<T> {
  const key = `${top}#${n}`
  const mine = (prBusy.get(key) ?? Promise.resolve()).then(f)
  const tail = mine.catch(() => undefined)
  prBusy.set(key, tail)
  void tail.then(() => prBusy.get(key) === tail && prBusy.delete(key))
  return mine
}

/** Remove a PR review worktree that never finished (`--force` twice also removes a locked one), and its record. */
async function dropPrWorktree(top: string, path: string): Promise<void> {
  await git(['worktree', 'remove', '--force', '--force', toGit(top, path)], top, CHECKOUT_MS)
  if (existsSync(path)) await fsp.rm(path, { recursive: true, force: true }).catch(() => undefined)
  await git(['worktree', 'prune'], top)
}

async function checkOutPrHead(top: string, path: string, n: number, headSha: string | undefined, remote: string, onProgress: (p: PrProgress) => void): Promise<PrWorktree> {
  const ref = prRef(n)
  const f = await gitProgress(['fetch', '--progress', '--no-tags', remote, `+refs/pull/${n}/head:${ref}`], top, 10 * 60 * 1000, onProgress, 'fetch')
  if (f.code !== 0) {
    const why = f.stderr.trim().split('\n').pop() || 'git fetch failed'
    throw new Error(/couldn't find remote ref/i.test(why) ? `${remote} has no pull request #${n}.` : `Couldn't fetch PR #${n} from ${remote}: ${why}`)
  }
  const sha = (await ok(['rev-parse', '--verify', `${ref}^{commit}`], top)).trim()
  // the list the user picked from can be older than a push or a force push: what GitHub serves now wins
  const listedOther = !!headSha && !sha.startsWith(headSha)
  let existing = (await listWorktrees(top)).find((w) => sameIn(top, w.path, path))
  if (existing?.prunable || (existing && !existsSync(path))) {
    await git(['worktree', 'prune'], top)
    existing = undefined
  }
  if (existing?.locked) {
    // git locks a worktree while `worktree add` fills it and unlocks it at the end: still locked means that checkout
    // was cut short (an older sldev's timeout, the app quit), so it's half the files and nobody's work: start again
    await dropPrWorktree(top, path)
    existing = undefined
  }
  if (!existing && existsSync(path)) throw new Error(`${path} already exists and isn't a worktree of this repository. Move it away, then check out PR #${n} again.`)
  const dirty = existing ? (await ok(['status', '--porcelain', '--untracked-files=no'], path, CHECKOUT_MS)).split('\n').filter(Boolean).length : 0
  const plan = planPrWorktree(existing ? { head: existing.head, branch: existing.branch, dirty } : null, sha, n)
  if (plan.do === 'refuse') throw new Error(plan.reason)
  if (plan.do === 'create') {
    if (inRepoWorktreeRoot(path)) await inRepoWorktreeDir(top)
    else mkdirSync(dirname(path), { recursive: true })
    // `worktree add` shows progress only to a terminal: make it empty, then fill it with `checkout --progress`. It stays
    // locked until it is full, so one cut short (the app quit) is recognised above and started again, never reused
    const add = await git(['worktree', 'add', '--no-checkout', '--lock', '--reason', 'initializing', '--detach', toGit(top, path), sha], top)
    const fill = add.code === 0 ? await gitProgress(['checkout', '--progress', '--force', '--detach', sha], path, CHECKOUT_MS, onProgress, 'checkout') : add
    if (fill.code !== 0) {
      // leave nothing half-made behind: the next try would find it and stumble over the missing files
      await dropPrWorktree(top, path)
      throw new Error(fill.stderr.trim() || 'git worktree add failed')
    }
    await ok(['worktree', 'unlock', toGit(top, path)], top)
    await keepGitFileRelative(path)
    return { number: n, path, head: sha, repo: top, action: 'created', listedOther }
  }
  if (plan.do === 'move') {
    const r = await gitProgress(['checkout', '--progress', '--detach', sha], path, CHECKOUT_MS, onProgress, 'checkout')
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'git checkout failed')
  }
  return { number: n, path, head: sha, repo: top, action: plan.do === 'move' ? 'moved' : 'reused', listedOther }
}

/**
 * PR `n`'s review worktree when one is there already, and the commit it is at; null when there is none. Read-only:
 * no fetch and no checkout, so opening a PR's Review tab costs nothing on a big repository (prWorktree makes it
 * the first time something needs the PR's files).
 */
export async function findPrWorktree(root: string, n: number): Promise<{ path: string; head: string | null } | null> {
  checkPrNumber(n)
  const top = await mainCheckout(root)
  const path = prWorktreePath(root, top, n)
  const w = (await listWorktrees(top)).find((x) => sameIn(top, x.path, path))
  return w && !w.prunable && existsSync(path) ? { path, head: w.head } : null
}

/**
 * Remove PR `n`'s review worktree and its fetched ref. Without `discard`, git refuses when the folder has
 * changed or untracked files. Whether something still runs there is the caller's check, as for any worktree.
 */
export async function removePrWorktree(root: string, n: number, opts: { discard: boolean } = { discard: false }): Promise<void> {
  checkPrNumber(n)
  const top = await mainCheckout(root)
  const path = prWorktreePath(root, top, n)
  return onePerPr(top, n, async () => {
    const listed = (await listWorktrees(top)).some((w) => sameIn(top, w.path, path))
    if (listed && existsSync(path)) await ok(['worktree', 'remove', ...(opts.discard ? ['--force'] : []), toGit(top, path)], top)
    else await git(['worktree', 'prune'], top)
    await git(['update-ref', '-d', prRef(n)], top)
  })
}

/**
 * Where a clone of `name` under `parent` would go, and why it can't (an existing non-empty folder, a file, a bad
 * name): checked before cloning, so nothing of the user's is ever cloned into or removed.
 */
export async function cloneTarget(parent: string, name: string): Promise<{ dest: string; problem: string | null }> {
  if (/^~(?=$|[\\/])/.test(parent)) parent = homedir() + parent.slice(1)
  const dest = join(parent, name.trim())
  const bad = folderNameProblem(name)
  if (bad) return { dest, problem: bad }
  const p = await fsp.stat(parent).catch(() => null)
  if (!p?.isDirectory()) return { dest, problem: 'The parent folder doesn’t exist.' }
  const d = await fsp.stat(dest).catch(() => null)
  if (!d) return { dest, problem: null }
  if (!d.isDirectory()) return { dest, problem: `${name.trim()} is a file in that folder.` }
  const entries = await fsp.readdir(dest).catch(() => ['?'])
  return { dest, problem: entries.length ? `${name.trim()} already exists there and isn’t empty.` : null }
}

/**
 * `git clone --progress <url> <dest>`, its progress output passed to onOutput as it comes. Aborting kills git.
 * A clone that fails or is cancelled leaves nothing behind: the folder is removed (an empty folder that was
 * there before is kept, empty).
 */
export async function cloneRepo(url: string, dest: string, onOutput: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const target = await cloneTarget(dirname(dest), basename(dest))
  if (target.problem) throw new Error(target.problem)
  const existed = existsSync(dest)
  const cleanUp = async (): Promise<void> => {
    await fsp.rm(dest, { recursive: true, force: true }).catch(() => undefined)
    if (existed) await fsp.mkdir(dest, { recursive: true }).catch(() => undefined)
  }
  let output = ''
  const code = await new Promise<number | 'aborted'>((resolve) => {
    // `--` so a URL can't be read as an option
    const where = proc.targetFor(dirname(dest), 'app')
    const child = proc.spawnProcess(where, ['git', 'clone', '--progress', '--', url, proc.targetPath(where, dest)], dirname(dest), {
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    const take = (b: Buffer): void => {
      const s = b.toString()
      output += s
      onOutput(s)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const abort = (): void => void child.kill()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort, { once: true })
    child.on('error', (e) => {
      output += `\n${e.message}`
      resolve(1)
    })
    child.on('close', (c) => {
      signal?.removeEventListener('abort', abort)
      resolve(signal?.aborted ? 'aborted' : (c ?? 1))
    })
  })
  if (code === 0) return
  await cleanUp()
  if (code === 'aborted') throw new Error('Cancelled.')
  throw new Error(/ENOENT/.test(output) ? 'git is not installed.' : cloneError(output))
}
