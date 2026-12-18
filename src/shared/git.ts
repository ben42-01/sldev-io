/**
 * Parsers for git's porcelain output, kept pure so they are unit-tested; src/main/git.ts runs the commands.
 */
import type { GitBranchList, GitBranchRef, GitSnapshot, GitStatus, GitWorktree, WorktreeInfo, WorktreeStatus } from './types'
import { samePath } from './workspaceTarget'

/** `git status --porcelain=v2 --branch` (without -z): branch headers, then one line per changed path. */
export function parseStatus(out: string): GitStatus {
  const s: GitStatus = { branch: null, head: null, detached: false, upstream: null, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }
  for (const line of out.split('\n')) {
    if (!line) continue
    if (line.startsWith('# ')) {
      const [key, ...rest] = line.slice(2).split(' ')
      const value = rest.join(' ')
      if (key === 'branch.oid') s.head = value === '(initial)' ? null : value
      else if (key === 'branch.head') {
        if (value === '(detached)') s.detached = true
        else s.branch = value
      } else if (key === 'branch.upstream') s.upstream = value
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value)
        if (m) {
          s.ahead = Number(m[1])
          s.behind = Number(m[2])
        }
      }
      continue
    }
    const kind = line[0]
    if (kind === '?') s.untracked++
    else if (kind === 'u') s.conflicted++
    else if (kind === '1' || kind === '2') {
      // "1 XY …": X is the index (staged) side, Y the working tree side; '.' means unchanged
      const xy = line.slice(2, 4)
      if (xy[0] && xy[0] !== '.') s.staged++
      if (xy[1] && xy[1] !== '.') s.unstaged++
    }
  }
  return s
}

const shortBranch = (ref: string): string => ref.replace(/^refs\/heads\//, '')

/**
 * `git worktree list --porcelain`: one block per worktree, separated by blank lines. Also takes the
 * -z form (fields ended by NUL, blocks by an empty field), which keeps paths with newlines intact.
 */
export function parseWorktrees(out: string): GitWorktree[] {
  const sep = out.includes('\0') ? '\0' : '\n'
  const list: GitWorktree[] = []
  let cur: GitWorktree | null = null
  for (const field of out.split(sep)) {
    if (!field) {
      cur = null
      continue
    }
    const space = field.indexOf(' ')
    const key = space < 0 ? field : field.slice(0, space)
    const value = space < 0 ? '' : field.slice(space + 1)
    if (key === 'worktree') {
      cur = { path: value, head: null, branch: null, detached: false, bare: false, locked: false, prunable: false, isMain: list.length === 0 }
      list.push(cur)
      continue
    }
    if (!cur) continue
    if (key === 'HEAD') cur.head = value
    else if (key === 'branch') cur.branch = shortBranch(value)
    else if (key === 'detached') cur.detached = true
    else if (key === 'bare') cur.bare = true
    else if (key === 'locked') {
      cur.locked = true
      if (value) cur.lockReason = value
    } else if (key === 'prunable') {
      cur.prunable = true
      if (value) cur.prunableReason = value
    }
  }
  return list
}

/** `git for-each-ref --format=%(refname) refs/remotes` → "origin/main", …, without the remotes' HEAD aliases. */
export function parseRemoteBranches(out: string): string[] {
  return out
    .split('\n')
    .map((l) => l.trim().replace(/^refs\/remotes\//, ''))
    .filter((l) => l && !l.endsWith('/HEAD'))
}

/** The format `parseBranchList` reads: one line per ref, fields separated by NUL (%00). */
export const BRANCH_LIST_FORMAT = ['%(refname)', '%(HEAD)', '%(committerdate:unix)', '%(upstream:short)', '%(worktreepath)', '%(contents:subject)'].join('%00')

/**
 * `git for-each-ref --sort=-committerdate --format=<BRANCH_LIST_FORMAT> refs/heads refs/remotes` → local
 * and remote branches, in git's order. `root` is this working tree, so a branch checked out here isn't
 * reported as living in another worktree. Remote HEAD aliases ("origin/HEAD") are left out.
 */
export function parseBranchList(out: string, root?: string): GitBranchList {
  const list: GitBranchList = { local: [], remote: [] }
  // git for Windows prints worktree paths with `/`; the root may come with `\`
  const same = (a: string, b?: string): boolean => !!b && samePath(a, b)
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    const [ref = '', head = '', date = '', upstream = '', worktree = '', subject = ''] = line.split('\0')
    const local = ref.startsWith('refs/heads/')
    if (!local && !ref.startsWith('refs/remotes/')) continue
    const name = ref.replace(/^refs\/(heads|remotes)\//, '')
    if (!local && name.endsWith('/HEAD')) continue
    const current = head.trim() === '*'
    const b: GitBranchRef = {
      name,
      current,
      committedAt: Number(date) > 0 ? Number(date) * 1000 : 0,
      subject: subject.trim(),
      upstream: local && upstream ? upstream : null,
      worktree: local && worktree && !current && !same(worktree, root) ? worktree : null
    }
    ;(local ? list.local : list.remote).push(b)
  }
  return list
}

/**
 * Why `name` can't be a new branch, or null when it can. Mirrors `git check-ref-format --branch` closely
 * enough to say what is wrong under the field; main still has git check the name before creating it.
 */
export function branchNameProblem(name: string, existing: string[] = []): string | null {
  const n = name.trim()
  if (!n) return 'Enter a name, like feature/login-form.'
  if (/\s/.test(n)) return 'No spaces: use - or / instead, like fix/login-form.'
  if (n.startsWith('-')) return "Can't start with a dash."
  if (n === '@' || n === 'HEAD') return `"${n}" is reserved by git.`
  if (n.includes('..')) return 'No ".." in a name.'
  if (n.includes('@{')) return 'No "@{" in a name.'
  // eslint-disable-next-line no-control-regex
  const bad = /[~^:?*[\\\x00-\x1f\x7f]/.exec(n)
  if (bad) return bad[0] < ' ' || bad[0] === '\x7f' ? 'No control characters.' : `"${bad[0]}" isn't allowed in a branch name.`
  if (n.startsWith('/') || n.endsWith('/') || n.includes('//')) return 'Slashes separate parts: no slash at the start, the end or twice in a row.'
  if (n.endsWith('.')) return "Can't end with a dot."
  for (const part of n.split('/')) {
    if (part.startsWith('.')) return `No part can start with a dot ("${part}").`
    if (part.endsWith('.lock')) return `No part can end with ".lock" ("${part}").`
  }
  if (existing.includes(n)) return `A branch called ${n} already exists.`
  // git can't hold both a/b and a/b/c: refs are files and folders
  const clash = existing.find((e) => e.startsWith(n + '/') || n.startsWith(e + '/'))
  if (clash) return `Clashes with the branch ${clash}: a branch can't also be a folder of branches.`
  return null
}

/** How many branches a group of the Git view lists before "Show all"; older ones are a search away. */
export const BRANCH_LIMIT = 25

/**
 * What a branch group shows: with a query, the branches whose name has every word of it (any case); without,
 * the first `limit` (git lists the most recent first), plus the current branch wherever it is. `matched`
 * counts everything that fits the query, so the view can say how many are left out.
 */
export function branchSlice(list: GitBranchRef[], query: string, limit = BRANCH_LIMIT): { shown: GitBranchRef[]; matched: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = words.length ? list.filter((b) => words.every((w) => b.name.toLowerCase().includes(w))) : list
  const shown = matches.slice(0, limit)
  const current = matches.find((b) => b.current)
  if (current && !shown.includes(current)) shown.push(current)
  return { shown, matched: matches.length }
}

// ── one wsl.exe call per Git view refresh ───────────────────────────
// In a WSL project every wsl.exe call costs about a second, so the Git view's commands run as one `bash -lc` script
// in the distro. Each command's output goes between marks; variable data (the branch format, paths, branches) is
// passed as positional arguments, never spliced into the script.

/** Marks a section's start and end; exported for tests that build script output by hand. */
export const SECTION = '\u001fSLDEV-SECTION-7c1e'

/**
 * `sec <name> <command…>`: the command's stdout as it is (NULs included), then its exit code and stderr. fd 3 is
 * the script's stdout, so the command's own stdout bypasses the `$(…)` that catches its stderr.
 */
const SECTION_FN = `exec 3>&1
sec() { n=$1; shift; printf '${SECTION}<%s>' "$n"; e=$("$@" 2>&1 1>&3); c=$?; printf '${SECTION}</%s %s>%s${SECTION}.' "$n" "$c" "$e"; }`

/** The Git view's snapshot as one script; $1 is BRANCH_LIST_FORMAT. Stops after `repo` when it isn't a repository. */
export const SNAPSHOT_SCRIPT = `${SECTION_FN}
sec repo git rev-parse --is-inside-work-tree
[ "$c" = 0 ] || exit 0
sec status git status --porcelain=v2 --branch --untracked-files=all
sec toplevel git rev-parse --show-toplevel
sec branches git for-each-ref --sort=-committerdate "--format=$1" refs/heads refs/remotes
sec worktrees git worktree list --porcelain -z
[ "$c" = 0 ] || sec worktrees-lines git worktree list --porcelain
true`

/**
 * Every worktree's status as one script; the arguments come in fours: path, repo, base, branch (paths as the
 * distro sees them). A folder that's gone gets a `gone<i>` section.
 */
export const WORKTREE_STATUS_SCRIPT = `${SECTION_FN}
i=0
while [ $# -ge 4 ]; do
  p=$1; r=$2; b=$3; h=$4; shift 4
  if [ -d "$p" ]; then
    sec "status$i" git -C "$p" status --porcelain --untracked-files=all
    sec "ahead$i" git -C "$r" rev-list --count "$b..$h"
  else
    sec "gone$i" true
  fi
  i=$((i+1))
done
true`

export interface Section {
  out: string
  code: number
  err: string
}

/** The sections a SNAPSHOT_SCRIPT or WORKTREE_STATUS_SCRIPT printed, by name. A section cut short is left out. */
export function parseSections(text: string): Record<string, Section> {
  const found: Record<string, Section> = {}
  let at = 0
  for (;;) {
    const open = text.indexOf(`${SECTION}<`, at)
    if (open < 0) break
    const nameEnd = text.indexOf('>', open + SECTION.length + 1)
    if (nameEnd < 0) break
    const name = text.slice(open + SECTION.length + 1, nameEnd)
    const closeMark = `${SECTION}</${name} `
    const close = text.indexOf(closeMark, nameEnd + 1)
    if (close < 0) break
    const codeEnd = text.indexOf('>', close + closeMark.length)
    const errEnd = codeEnd < 0 ? -1 : text.indexOf(`${SECTION}.`, codeEnd + 1)
    if (errEnd < 0) break
    found[name] = { out: text.slice(nameEnd + 1, close), code: Number(text.slice(close + closeMark.length, codeEnd)), err: text.slice(codeEnd + 1, errEnd) }
    at = errEnd + SECTION.length + 1
  }
  return found
}

/**
 * The snapshot from SNAPSHOT_SCRIPT's sections, through the same parsers as the local commands. `host` turns a path
 * git printed into the host's. A failed status throws its message, as the local `git status` does.
 */
export function snapshotFromSections(s: Record<string, Section>, host: (p: string) => string): GitSnapshot {
  const repo = s.repo
  if (!repo || repo.code !== 0 || repo.out.trim() !== 'true') {
    if (!repo) throw new Error('git produced no output')
    return { repo: false, status: null, branches: null, worktrees: null, worktreesError: '' }
  }
  if (!s.status || s.status.code !== 0) throw new Error(s.status?.err.trim() || 'git status failed')
  const status = parseStatus(s.status.out)
  const top = s.toplevel?.code === 0 ? s.toplevel.out.trim() : ''
  const branches = s.branches?.code === 0 ? hostBranches(parseBranchList(s.branches.out, top || undefined), host) : null
  const wt = s.worktrees?.code === 0 ? s.worktrees : s['worktrees-lines']
  if (!wt || wt.code !== 0) return { repo: true, status, branches, worktrees: null, worktreesError: (wt?.err || s.worktrees?.err || '').trim() || 'git worktree list failed' }
  return { repo: true, status, branches, worktrees: hostWorktrees(parseWorktrees(wt.out), host), worktreesError: '' }
}

/** Worktree paths git printed, as host paths. */
export const hostWorktrees = (list: GitWorktree[], host: (p: string) => string): GitWorktree[] => list.map((w) => ({ ...w, path: host(w.path) }))

/** Branch-list worktree paths git printed, as host paths. */
export function hostBranches(list: GitBranchList, host: (p: string) => string): GitBranchList {
  const fix = (b: GitBranchRef): GitBranchRef => (b.worktree ? { ...b, worktree: host(b.worktree) } : b)
  return { local: list.local.map(fix), remote: list.remote.map(fix) }
}

/** `git status --porcelain` lines counted: `??` is untracked, anything else a changed tracked file. */
export function countPorcelain(out: string): { modified: number; untracked: number } {
  let modified = 0
  let untracked = 0
  for (const line of out.split('\n')) {
    if (line.length < 2) continue
    if (line.startsWith('??')) untracked++
    else modified++
  }
  return { modified, untracked }
}

/** The four arguments per worktree WORKTREE_STATUS_SCRIPT takes, paths turned into the distro's by `target`. */
export function worktreeStatusArgs(infos: WorktreeInfo[], target: (p: string) => string): string[] {
  return infos.flatMap((w) => [target(w.path), target(w.repo), w.base, w.branch])
}

/** WORKTREE_STATUS_SCRIPT's sections → each worktree's status, by its (host) path; a worktree with no answer is left out. */
export function worktreeStatusesFromSections(s: Record<string, Section>, infos: WorktreeInfo[]): Record<string, WorktreeStatus> {
  const out: Record<string, WorktreeStatus> = {}
  infos.forEach((w, i) => {
    if (s[`gone${i}`]) out[w.path] = { exists: false, modified: 0, untracked: 0, unmerged: 0 }
    else if (s[`status${i}`]) {
      const ahead = s[`ahead${i}`]
      out[w.path] = { exists: true, ...countPorcelain(s[`status${i}`].out), unmerged: ahead?.code === 0 ? Number(ahead.out.trim()) || 0 : 0 }
    }
  })
  return out
}

/** `to` relative to the folder `from`, both absolute POSIX paths (`.` and `..` resolved, no file system). */
export function posixRelative(from: string, to: string): string {
  const parts = (p: string): string[] => {
    const out: string[] = []
    for (const s of p.split('/')) {
      if (!s || s === '.') continue
      if (s === '..') out.pop()
      else out.push(s)
    }
    return out
  }
  const a = parts(from)
  const b = parts(to)
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || '.'
}

/**
 * A worktree's `.git` file rewritten to point at its record (`.git/worktrees/<name>`) by a path relative to the
 * worktree, so git in a container that mounts the repository elsewhere finds it too. Only this file changes: the
 * record's own `gitdir` stays absolute (only the host's git reads it), and never `--relative-paths`, which marks the
 * repository with an extension every git before 2.48 refuses. Null when there's nothing to change: already relative,
 * or not a `gitdir:` file.
 */
export function relativeGitFile(worktree: string, text: string): string | null {
  const m = /^gitdir:[ \t]*(.*?)[ \t\r]*$/m.exec(text.split('\n')[0] ?? '')
  if (!m || !m[1].startsWith('/') || !worktree.startsWith('/')) return null
  return `gitdir: ${posixRelative(worktree, m[1])}\n`
}
