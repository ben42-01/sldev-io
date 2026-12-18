import { promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parse as parseYaml } from 'yaml'
import { prSearch, rangeFrom } from '@shared/gitStats'
import type { ActivityPr, GhIssue, GhPr, GhPrComment, GhPrReview, GhRepoInfo, GhRun, GhWorkflow, GhWorkflowInput, RepoBranchPr, RepoCommit, RepoGithub, RepoActivity, RepoRelease, RepoStats, StatsPart } from '@shared/types'
import { pickPr, reviewPayload, type MergeMethod, type ReviewPayload, type ShipPr, type ShipRun, type ShipStatus } from '@shared/ship'
import { checkPrNumber, fieldsWithout, OPEN_PR_FIELDS, OPEN_PR_LIMIT, parseOpenPrs, parsePrDetail, parsePrRuns, PR_DETAIL_FIELDS, PR_RUN_FIELDS, PR_RUN_LIMIT, withChecks, type OpenPrList, type PrDetail } from '@shared/prs'
import { createdRepoUrl, createRepoArgs, isRepoNotFound, parseRepoList, REPO_LIST_FIELDS, REPO_LIST_LIMIT, repoNameProblem, repoOwners, type CreateRepoRequest, type GhRepoList, type RepoOwners, type RepoPushPlan } from '@shared/newProject'
import { authStatusProblem, ghCallProblem, ghProblemMessage } from '@shared/github'
import { activityCommits, run, status as gitStatus } from './git'
import * as proc from './exec'
import { targetPathReady } from './wsl'

/**
 * gh runs where the folder's processes do: a WSL project's in its distro, never the Windows one. There, gh missing or
 * logged out reads the same from every call (the message names the distro); a local folder's errors are gh's own.
 */
async function gh(args: string[], cwd: string, timeout = 30000): ReturnType<typeof run> {
  const r = await run('gh', args, cwd, timeout)
  if (r.code === 0) return r
  const target = proc.targetFor(cwd, 'app')
  const problem = ghCallProblem(r, target)
  return problem ? { ...r, stderr: ghProblemMessage(problem, target) } : r
}

/** `empty` is what an empty answer means: gh prints nothing (not `[]`) for a repo without workflows. */
async function ghJson<T>(args: string[], cwd: string, empty?: T): Promise<T> {
  const r = await gh(args, cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || `gh ${args.join(' ')} failed`)
  if (!r.stdout.trim() && empty !== undefined) return empty
  try {
    return JSON.parse(r.stdout) as T
  } catch {
    throw new Error(`Unexpected output from gh ${args.slice(0, 2).join(' ')}. Check that gh is up to date (gh --version).`)
  }
}

/**
 * `gh <args> --json <fields>`, asked again without the optional fields an older gh refuses (`Unknown JSON field`,
 * fieldsWithout in src/shared/prs.ts): the answer then just lacks them. Any other failure throws as ghJson does.
 */
async function ghFields<T>(args: string[], fields: string, cwd: string, empty?: T): Promise<T> {
  let ask = fields.split(',')
  for (;;) {
    try {
      return await ghJson<T>([...args, '--json', ask.join(',')], cwd, empty)
    } catch (e) {
      const next = fieldsWithout(e instanceof Error ? e.message : String(e), ask)
      if (!next) throw e
      ask = next
    }
  }
}

/** Why gh can't be used at all, or null when it is installed and logged in. */
async function ghProblem(cwd: string): Promise<string | null> {
  const target = proc.targetFor(cwd, 'app')
  const problem = authStatusProblem(await gh(['auth', 'status'], cwd), target)
  return problem && ghProblemMessage(problem, target)
}

export async function repoInfo(cwd: string): Promise<GhRepoInfo> {
  const problem = await ghProblem(cwd)
  if (problem) return { authed: false, repo: null, url: null, defaultBranch: null, error: problem }
  try {
    const r = await ghJson<{ nameWithOwner: string; url: string; defaultBranchRef: { name: string } | null }>(['repo', 'view', '--json', 'nameWithOwner,url,defaultBranchRef'], cwd)
    return { authed: true, repo: r.nameWithOwner, url: r.url, defaultBranch: r.defaultBranchRef?.name ?? null }
  } catch (e) {
    return { authed: true, repo: null, url: null, defaultBranch: null, error: 'This folder is not a GitHub repository.' + (e instanceof Error ? ` (${e.message.split('\n')[0]})` : '') }
  }
}

export const listWorkflows = (cwd: string): Promise<GhWorkflow[]> => ghJson(['workflow', 'list', '--all', '--json', 'id,name,path,state'], cwd, [])

const RUN_FIELDS = 'databaseId,displayTitle,workflowName,status,conclusion,headBranch,event,createdAt,url,number'

export const listRuns = (cwd: string, workflow?: string): Promise<GhRun[]> =>
  ghJson(['run', 'list', '--limit', '30', ...(workflow ? ['--workflow', workflow] : []), '--json', RUN_FIELDS], cwd, [])

/** Inputs declared under `on.workflow_dispatch.inputs` in the local workflow file. null = not dispatchable. */
export async function workflowInputs(cwd: string, path: string): Promise<GhWorkflowInput[] | null> {
  const text = await fsp.readFile(join(cwd, path), 'utf8').catch(() => null)
  if (!text) return null
  let doc: Record<string | number, unknown>
  try {
    doc = parseYaml(text) ?? {}
  } catch {
    return null
  }
  const on = (doc.on ?? doc['true']) as unknown
  if (on === 'workflow_dispatch' || (Array.isArray(on) && on.includes('workflow_dispatch'))) return []
  const wd = on && typeof on === 'object' && !Array.isArray(on) ? (on as Record<string, unknown>).workflow_dispatch : undefined
  if (wd === undefined) return null
  const inputs = (wd && typeof wd === 'object' ? (wd as Record<string, unknown>).inputs : null) as Record<string, Record<string, unknown>> | null
  return Object.entries(inputs ?? {}).map(([name, v]) => ({
    name,
    description: typeof v?.description === 'string' ? v.description : undefined,
    required: !!v?.required,
    default: v?.default !== undefined ? String(v.default) : undefined,
    type: typeof v?.type === 'string' ? v.type : 'string',
    options: Array.isArray(v?.options) ? v.options.map(String) : undefined
  }))
}

export async function dispatchWorkflow(cwd: string, id: number, ref: string, inputs: Record<string, string>): Promise<void> {
  const args = ['workflow', 'run', String(id), '--ref', ref]
  for (const [k, v] of Object.entries(inputs)) if (v !== '') args.push('-f', `${k}=${v}`)
  const r = await gh(args, cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'gh workflow run failed')
}

export async function rerun(cwd: string, runId: number, failedOnly: boolean): Promise<void> {
  const r = await gh(['run', 'rerun', String(runId), ...(failedOnly ? ['--failed'] : [])], cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'gh run rerun failed')
}

export async function cancelRun(cwd: string, runId: number): Promise<void> {
  const r = await gh(['run', 'cancel', String(runId)], cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'gh run cancel failed')
}

export async function currentPr(cwd: string): Promise<GhPr | null> {
  const r = await gh(['pr', 'view', '--json', 'number,title,state,url,isDraft,statusCheckRollup'], cwd)
  if (r.code !== 0) return null
  let pr
  try {
    pr = JSON.parse(r.stdout)
  } catch {
    return null
  }
  const checks = { passed: 0, failed: 0, pending: 0 }
  for (const c of pr.statusCheckRollup ?? []) {
    const v = String(c.conclusion || c.state || c.status || '').toUpperCase()
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v)) checks.passed++
    else if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(v)) checks.failed++
    else checks.pending++
  }
  return { number: pr.number, title: pr.title, state: pr.state, url: pr.url, isDraft: pr.isDraft, checks }
}

/** Pull request `n` for the Review tab: what it says, the issues it closes, where it goes and its diff. */
export async function prReview(cwd: string, n: number): Promise<GhPrReview> {
  const pr = await ghFields<{ number: number; title?: string; body?: string; url?: string; headRefOid?: string; headRefName?: string; baseRefName?: string; commits?: Array<{ oid?: string }>; closingIssuesReferences?: Array<{ number?: number; url?: string }> }>(
    ['pr', 'view', String(n)],
    'number,title,body,url,headRefOid,headRefName,baseRefName,commits,closingIssuesReferences',
    cwd
  )
  const [d, issues] = await Promise.all([gh(['pr', 'diff', String(n)], cwd, 60000), linkedIssues(cwd, pr.closingIssuesReferences ?? [])])
  if (d.code !== 0) throw new Error(d.stderr.trim() || `gh pr diff ${n} failed`)
  return { number: pr.number, title: pr.title ?? `#${n}`, body: pr.body ?? '', url: pr.url ?? '', head: pr.headRefOid ?? '', branch: pr.headRefName ?? '', base: pr.baseRefName ?? '', diff: d.stdout, commits: (pr.commits ?? []).map((c) => c.oid ?? '').filter(Boolean), issues }
}

/** The bodies of the (at most 3) issues a PR closes, by their URL so another repository's work too; one gh can't read is left out. */
async function linkedIssues(cwd: string, refs: Array<{ number?: number; url?: string }>): Promise<Array<{ number: number; title: string; body: string }>> {
  const read = refs.filter((r) => r.url && /^https:\/\/[^\s]+\/issues\/\d+$/.test(r.url)).slice(0, 3)
  const got = await Promise.all(read.map((r) => ghJson<{ number?: number; title?: string; body?: string } | null>(['issue', 'view', r.url!, '--json', 'number,title,body'], cwd, null).catch(() => null)))
  return got.flatMap((i) => (i?.number ? [{ number: i.number, title: i.title ?? '', body: i.body ?? '' }] : []))
}

export async function listIssues(cwd: string, label?: string): Promise<GhIssue[]> {
  const list = await ghJson<Array<Omit<GhIssue, 'labels'> & { labels?: { name: string }[] }>>(['issue', 'list', '--state', 'open', '--limit', '50', ...(label ? ['--label', label] : []), '--json', 'number,title,body,url,labels'], cwd, [])
  return list.map((i) => ({ ...i, labels: (i.labels ?? []).map((l) => l.name) }))
}

// ── the board's tracker: GitHub issues with the agent: labels (src/shared/tracker.ts) ──

/** The open issues carrying any of `labels`, once each (one call per label: gh's --label means all of them). */
export async function trackedIssues(cwd: string, labels: string[]): Promise<GhIssue[]> {
  const seen = new Map<number, GhIssue>()
  for (const label of labels) {
    const list = await ghJson<Array<Omit<GhIssue, 'labels'> & { labels?: { name: string }[] }>>(['issue', 'list', '--state', 'open', '--limit', '200', '--label', label, '--json', 'number,title,body,url,labels'], cwd, [])
    for (const i of list) seen.set(i.number, { ...i, body: i.body ?? '', labels: (i.labels ?? []).map((l) => l.name) })
  }
  return [...seen.values()].sort((a, b) => a.number - b.number)
}

/** Creates the labels the repository doesn't have yet (status writes fail on a missing one); existing ones stay as they are. */
export async function ensureLabels(cwd: string, labels: Array<{ name: string; color: string; description: string }>): Promise<void> {
  const have = await ghJson<Array<{ name: string }>>(['label', 'list', '--limit', '500', '--json', 'name'], cwd, [])
  const names = new Set(have.map((l) => l.name.toLowerCase()))
  for (const l of labels) {
    if (names.has(l.name.toLowerCase())) continue
    const r = await gh(['label', 'create', l.name, '--color', l.color, '--description', l.description], cwd)
    if (r.code !== 0 && !/already exists/i.test(r.stderr)) throw new Error(r.stderr.trim() || `Couldn't create the label ${l.name}`)
  }
}

/** One status change on issue `n`: add a label, take the others off. Nothing else on the issue changes. */
export async function setIssueStatus(cwd: string, n: number, add: string, remove: string[]): Promise<void> {
  const r = await gh(['issue', 'edit', String(n), '--add-label', add, ...(remove.length ? ['--remove-label', remove.join(',')] : [])], cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't label issue #${n}`)
}

export async function commentIssue(cwd: string, n: number, body: string): Promise<void> {
  const r = await gh(['issue', 'comment', String(n), '--body', body], cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't comment on issue #${n}`)
}

/**
 * A new issue with one label (G2's Split into issues creates them as proposed, never ready). Returns its number, read
 * from the URL gh prints.
 */
export async function createIssue(cwd: string, title: string, body: string, label: string): Promise<number> {
  const r = await gh(['issue', 'create', '--title', title, '--body', body, '--label', label], cwd)
  const n = /\/issues\/(\d+)\s*$/.exec(r.stdout.trim())
  if (r.code !== 0 || !n) throw new Error(r.stderr.trim() || `Couldn't create the issue "${title}"`)
  return Number(n[1])
}

/** Every open issue's number and title (up to 500): a suggested issue that one already says is refused. */
export async function openIssueTitles(cwd: string): Promise<Array<{ number: number; title: string }>> {
  const r = await gh(['issue', 'list', '--state', 'open', '--limit', '500', '--json', 'number,title'], cwd)
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't list the open issues")
  const list = JSON.parse(r.stdout || '[]') as Array<{ number?: number; title?: string }>
  return list.filter((i) => typeof i.number === 'number' && typeof i.title === 'string').map((i) => ({ number: i.number!, title: i.title! }))
}

/** Which of these issues are still open (the ones a tracked issue waits for that aren't on the board). One gh can't read counts as open. */
export async function openIssues(cwd: string, numbers: number[]): Promise<number[]> {
  const states = await Promise.all(numbers.slice(0, 20).map((n) => ghJson<{ state?: string } | null>(['issue', 'view', String(n), '--json', 'state'], cwd, null).then((r) => r?.state?.toUpperCase() ?? 'OPEN', () => 'OPEN')))
  return numbers.slice(0, 20).filter((_, i) => states[i] !== 'CLOSED')
}

/** A pull request's state: OPEN, MERGED or CLOSED; null when gh can't tell. */
export async function prState(cwd: string, n: number): Promise<'OPEN' | 'MERGED' | 'CLOSED' | null> {
  const r = await ghJson<{ state?: string } | null>(['pr', 'view', String(n), '--json', 'state'], cwd, null)
  const s = r?.state?.toUpperCase()
  return s === 'OPEN' || s === 'MERGED' || s === 'CLOSED' ? s : null
}

/**
 * The newest pull request opened from `branch`, in any state: how the board finds the PR of a card
 * that ran as a mission (its Pull request button pushes the worktree branch). Null when there is none.
 */
export async function prForBranch(cwd: string, branch: string): Promise<{ number: number; state: 'OPEN' | 'MERGED' | 'CLOSED' } | null> {
  const list = await ghJson<Array<{ number?: number; state?: string }>>(['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state'], cwd, [])
  const pr = list[0]
  const s = pr?.state?.toUpperCase()
  return pr?.number && (s === 'OPEN' || s === 'MERGED' || s === 'CLOSED') ? { number: pr.number, state: s } : null
}

interface Author { login?: string }

/** Everything reviewers wrote on PR `n`: reviews, conversation comments and line comments. */
export async function prComments(cwd: string, n: number): Promise<GhPrComment[]> {
  const [view, lines] = await Promise.all([
    ghJson<{ comments: { id: string; author: Author; body: string; createdAt: string; url: string }[]; reviews: { id: string; author: Author; body: string; submittedAt: string; state: string }[] }>(
      ['pr', 'view', String(n), '--json', 'comments,reviews,url'],
      cwd
    ),
    // {owner}/{repo} is filled in by gh from the repository in cwd
    ghJson<{ id: number; user: Author; body: string; created_at: string; html_url: string; path: string; line: number | null; original_line: number | null }[]>(
      ['api', `repos/{owner}/{repo}/pulls/${n}/comments`, '--paginate'],
      cwd,
      []
    )
  ])
  const who = (a: Author | null | undefined): string => a?.login || 'someone'
  return [
    ...view.reviews.map((r) => ({ id: `review-${r.id}`, author: who(r.author), body: r.body, createdAt: r.submittedAt, url: '' })),
    ...view.comments.map((c) => ({ id: `comment-${c.id}`, author: who(c.author), body: c.body, createdAt: c.createdAt, url: c.url })),
    ...lines.map((c) => ({ id: `line-${c.id}`, author: who(c.user), body: c.body, createdAt: c.created_at, url: c.html_url, path: c.path, line: c.line ?? c.original_line ?? undefined }))
  ]
}

async function part<T>(work: () => Promise<T | null>): Promise<StatsPart<T>> {
  try {
    return { value: await work() }
  } catch (e) {
    return { value: null, error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

async function lastCommit(cwd: string): Promise<RepoCommit | null> {
  const r = await run('git', ['log', '-1', '--format=%H%x00%h%x00%s%x00%an%x00%aI'], cwd)
  // a repository without commits has nothing to show, which isn't an error
  if (r.code !== 0) {
    if (/does not have any commits|bad default revision/i.test(r.stderr)) return null
    throw new Error(r.stderr.trim() || 'git log failed')
  }
  const [sha, short, subject, author, date] = r.stdout.replace(/\n$/, '').split('\0')
  return sha ? { sha, short, subject, author, date } : null
}

/**
 * The data of scripts/gh-stats.sh as JSON. Local parts come from git and are always tried; the GitHub
 * parts run in parallel through gh, each failing on its own. Only read-only gh commands: auth status,
 * repo view, release list, run list, pr list.
 */
export async function repoStats(cwd: string): Promise<RepoStats> {
  const statusP = part(() => gitStatus(cwd))
  const commitP = part(() => lastCommit(cwd))
  const problem = await ghProblem(cwd)
  const status = await statusP
  const branch = status.value?.branch ?? null
  const local = { status, lastCommit: await commitP }
  if (problem) {
    const failed = { value: null, error: problem }
    return { ...local, githubError: problem, github: failed, release: failed, runs: failed, branchPrs: failed }
  }
  const [github, release, runs, branchPrs] = await Promise.all([
    part<RepoGithub>(async () => {
      const r = await ghJson<{ nameWithOwner: string; url: string; defaultBranchRef: { name: string } | null; stargazerCount: number; forkCount: number; issues: { totalCount: number }; pullRequests: { totalCount: number } }>(
        ['repo', 'view', '--json', 'nameWithOwner,url,defaultBranchRef,stargazerCount,forkCount,issues,pullRequests'],
        cwd
      )
      return {
        repo: r.nameWithOwner,
        url: r.url,
        defaultBranch: r.defaultBranchRef?.name ?? null,
        stars: r.stargazerCount ?? 0,
        forks: r.forkCount ?? 0,
        openIssues: r.issues?.totalCount ?? 0,
        openPrs: r.pullRequests?.totalCount ?? 0
      }
    }),
    part<RepoRelease>(async () => {
      const list = await ghJson<{ tagName: string; name: string | null; publishedAt: string | null; isPrerelease: boolean }[]>(
        ['release', 'list', '--limit', '1', '--exclude-drafts', '--json', 'tagName,name,publishedAt,isPrerelease'],
        cwd,
        []
      )
      const r = list[0]
      return r ? { tag: r.tagName, name: r.name || r.tagName, publishedAt: r.publishedAt ?? '', prerelease: !!r.isPrerelease } : null
    }),
    part<GhRun[]>(() => ghJson(['run', 'list', '--limit', '3', ...(branch ? ['--branch', branch] : []), '--json', RUN_FIELDS], cwd, [])),
    part<RepoBranchPr[]>(async () =>
      branch ? ghJson(['pr', 'list', '--head', branch, '--state', 'open', '--limit', '10', '--json', 'number,title,url,isDraft'], cwd, []) : []
    )
  ])
  return { ...local, github, release, runs, branchPrs }
}

/**
 * The activity charts' data for the last `days` days: commits from git (always tried) and pull requests through
 * gh (read-only `pr list`; fails on its own, with the reason, when gh is missing or logged out).
 */
export async function repoActivity(cwd: string, days: number): Promise<RepoActivity> {
  const from = rangeFrom(days, Date.now())
  const commitsP = part(() => activityCommits(cwd, from))
  const prs = await part<ActivityPr[]>(async () => {
    const problem = await ghProblem(cwd)
    if (problem) throw new Error(problem)
    return ghJson(['pr', 'list', '--state', 'all', '--limit', '1000', '--search', prSearch(from), '--json', 'number,createdAt,mergedAt,closedAt'], cwd, [])
  })
  return { days, from, commits: await commitsP, prs }
}

/**
 * The Review tab's ship bar: the branch's PR, the workflow runs on it and what git knows locally (uncommitted
 * files, commits origin doesn't have). Read-only: git commands that don't touch the network, and gh's
 * pr list and run list. The git part is always there; GitHub failing only fills `error`.
 */
export async function shipStatus(cwd: string, branch: string): Promise<ShipStatus> {
  const [sha, porcelain, remote] = await Promise.all([
    run('git', ['rev-parse', 'HEAD'], cwd),
    run('git', ['status', '--porcelain'], cwd),
    run('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd)
  ])
  const localSha = sha.stdout.trim()
  const uncommitted = porcelain.stdout.split('\n').filter(Boolean).length
  let unpushed: number | null = null
  if (remote.code === 0) {
    const r = await run('git', ['rev-list', '--count', `refs/remotes/origin/${branch}..HEAD`], cwd)
    unpushed = Number(r.stdout.trim()) || 0
  }
  const local = { branch, localSha, unpushed, uncommitted, pr: null, runs: [] }
  const problem = await ghProblem(cwd)
  if (problem) return { ...local, error: problem }
  try {
    const [prs, runs] = await Promise.all([
      ghFields<Array<Omit<ShipPr, 'mergeState' | 'base' | 'headSha'> & { mergeStateStatus?: string; baseRefName?: string; headRefOid?: string }>>(
        ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '5'],
        'number,title,state,url,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefOid',
        cwd,
        []
      ),
      ghJson<Array<GhRun & { headSha?: string }>>(['run', 'list', '--branch', branch, '--limit', '30', '--json', `${RUN_FIELDS},headSha`], cwd, [])
    ])
    const p = pickPr(prs.map((x) => ({ ...x, state: String(x.state).toUpperCase() })))
    const pr: ShipPr | null = p
      ? {
          number: p.number,
          title: p.title,
          state: p.state === 'MERGED' || p.state === 'CLOSED' ? p.state : 'OPEN',
          url: p.url,
          isDraft: !!p.isDraft,
          mergeable: String(p.mergeable ?? 'UNKNOWN').toUpperCase(),
          mergeState: String(p.mergeStateStatus ?? 'UNKNOWN').toUpperCase(),
          reviewDecision: String(p.reviewDecision ?? '').toUpperCase(),
          base: p.baseRefName ?? '',
          headSha: p.headRefOid ?? ''
        }
      : null
    const shipRuns: ShipRun[] = runs.map((r) => ({
      id: r.databaseId,
      workflow: r.workflowName,
      title: r.displayTitle,
      status: r.status,
      conclusion: r.conclusion,
      event: r.event,
      url: r.url,
      createdAt: r.createdAt,
      headSha: r.headSha ?? ''
    }))
    return { ...local, pr, runs: shipRuns }
  } catch (e) {
    return { ...local, error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

/**
 * Pull request `n` as the ship bar of its Review tab needs it: its state, mergeability, review decision and head,
 * and the Actions runs of its head branch. Read-only.
 */
export async function prShip(cwd: string, n: number): Promise<{ pr: ShipPr | null; runs: ShipRun[]; error?: string }> {
  const problem = await ghProblem(cwd)
  if (problem) return { pr: null, runs: [], error: problem }
  try {
    const p = await ghFields<{ number: number; title?: string; state?: string; url?: string; isDraft?: boolean; mergeable?: string; mergeStateStatus?: string; reviewDecision?: string; baseRefName?: string; headRefOid?: string; headRefName?: string }>(
      ['pr', 'view', String(n)],
      'number,title,state,url,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefOid,headRefName',
      cwd
    )
    const runs = p.headRefName ? await ghJson<Array<GhRun & { headSha?: string }>>(['run', 'list', '--branch', p.headRefName, '--limit', '30', '--json', `${RUN_FIELDS},headSha`], cwd, []) : []
    const state = String(p.state ?? '').toUpperCase()
    return {
      pr: {
        number: p.number,
        title: p.title ?? '',
        state: state === 'MERGED' || state === 'CLOSED' ? state : 'OPEN',
        url: p.url ?? '',
        isDraft: !!p.isDraft,
        mergeable: String(p.mergeable ?? 'UNKNOWN').toUpperCase(),
        mergeState: String(p.mergeStateStatus ?? 'UNKNOWN').toUpperCase(),
        reviewDecision: String(p.reviewDecision ?? '').toUpperCase(),
        base: p.baseRefName ?? '',
        headSha: p.headRefOid ?? ''
      },
      runs: runs.map((r) => ({ id: r.databaseId, workflow: r.workflowName, title: r.displayTitle, status: r.status, conclusion: r.conclusion, event: r.event, url: r.url, createdAt: r.createdAt, headSha: r.headSha ?? '' }))
    }
  } catch (e) {
    return { pr: null, runs: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

/**
 * Posts one review on pull request `n` (approve, request changes or comment, with inline comments) through the
 * user's gh: `gh api repos/{owner}/{repo}/pulls/<n>/reviews`. Only ever called on a click.
 */
export async function postPrReview(cwd: string, n: number, payload: ReviewPayload): Promise<string> {
  if (!Number.isInteger(n) || n <= 0) throw new Error('Not a pull request number')
  const checked = reviewPayload(payload.event, payload.body, payload.comments ?? [], payload.commit_id)
  if ('error' in checked) throw new Error(checked.error)
  const dir = await fsp.mkdtemp(join(tmpdir(), 'sldev-review-'))
  const file = join(dir, 'review.json')
  try {
    await fsp.writeFile(file, JSON.stringify(checked))
    // the file is the host's: gh in a WSL distro reads it as the distro names it (/mnt/c/…)
    const r = await gh(['api', '--method', 'POST', `repos/{owner}/{repo}/pulls/${n}/reviews`, '--input', await targetPathReady(proc.targetFor(cwd, 'app'), file)], cwd, 60000)
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').slice(-1)[0] || 'gh api failed')
    const what = checked.event === 'APPROVE' ? 'Approved' : checked.event === 'REQUEST_CHANGES' ? 'Asked for changes on' : 'Commented on'
    return `${what} #${n}${checked.comments.length ? ` with ${checked.comments.length} inline comment${checked.comments.length === 1 ? '' : 's'}` : ''}`
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Merge PR `n` on GitHub, only if its head is still `headSha` (what the reviewer looked at). `auto` asks
 * GitHub to merge once the required checks pass. Nothing local changes: no checkout, no branch deleted.
 */
export async function mergePr(cwd: string, n: number, method: MergeMethod, headSha: string, auto: boolean): Promise<string> {
  if (!['squash', 'merge', 'rebase'].includes(method)) throw new Error(`Unknown merge method: ${method}`)
  if (!/^[0-9a-f]{7,40}$/i.test(headSha)) throw new Error('The PR head commit is unknown; refresh and try again')
  const r = await gh(['pr', 'merge', String(n), `--${method}`, '--match-head-commit', headSha, ...(auto ? ['--auto'] : [])], cwd, 60000)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'gh pr merge failed')
  return (r.stdout + r.stderr).trim() || (auto ? `#${n} will merge once its checks pass` : `Merged #${n}`)
}

let me: { login: string; at: number } | null = null

/** The signed-in login (`gh api user`), asked once per 10 minutes; undefined when gh won't say. */
async function viewer(cwd: string): Promise<string | undefined> {
  if (me && Date.now() - me.at < 600_000) return me.login
  const r = await gh(['api', 'user', '--jq', '.login'], cwd)
  const login = r.code === 0 ? r.stdout.trim() : ''
  if (!/^[A-Za-z0-9-]+(\[bot\])?$/.test(login)) return undefined
  me = { login, at: Date.now() }
  return login
}

/**
 * The repository's open pull requests, newest first (at most OPEN_PR_LIMIT), with author, size, draft and review
 * decision, and who is signed in (`me`). Read-only `gh pr list` and `gh api user`. Without gh, logged out, or outside a GitHub repository, `error` says which.
 */
export async function openPrs(cwd: string): Promise<OpenPrList> {
  const problem = await ghProblem(cwd)
  if (problem) return { prs: [], error: problem }
  try {
    const [json, me, runs] = await Promise.all([
      ghFields<unknown>(['pr', 'list', '--state', 'open', '--limit', String(OPEN_PR_LIMIT)], OPEN_PR_FIELDS, cwd, []),
      viewer(cwd),
      // CI on each head: a repo without Actions (or a token that can't read them) still lists its PRs, without dots
      ghJson<unknown>(['run', 'list', '--limit', String(PR_RUN_LIMIT), '--json', PR_RUN_FIELDS], cwd, []).then(parsePrRuns, () => null)
    ])
    const prs = parseOpenPrs(json)
    return { prs: runs ? withChecks(prs, runs) : prs, ...(me ? { me } : {}) }
  } catch (e) {
    return { prs: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

/** PR `n` with its body and the issues it closes (read-only `gh pr view`). Throws a readable reason. */
export async function prDetail(cwd: string, n: number): Promise<PrDetail> {
  checkPrNumber(n)
  const problem = await ghProblem(cwd)
  if (problem) throw new Error(problem)
  const pr = parsePrDetail(await ghFields<unknown>(['pr', 'view', String(n)], PR_DETAIL_FIELDS, cwd))
  if (!pr) throw new Error(`GitHub has no pull request #${n} here.`)
  return pr
}

/** the signed-in user's repositories for the New project dialog; `error` when gh is missing or logged out */
export async function repoList(cwd: string): Promise<GhRepoList> {
  const problem = await ghProblem(cwd)
  if (problem) return { repos: [], error: problem }
  try {
    return { repos: parseRepoList(await ghJson<unknown>(['repo', 'list', '--limit', String(REPO_LIST_LIMIT), '--json', REPO_LIST_FIELDS], cwd, [])) }
  } catch (e) {
    return { repos: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

/** who a new repository can belong to: the signed-in user and their organizations (`gh api user/orgs`) */
export async function listRepoOwners(): Promise<RepoOwners> {
  const cwd = tmpdir()
  const problem = await ghProblem(cwd)
  if (problem) return { owners: [], error: problem }
  try {
    const user = await ghJson<{ login?: string }>(['api', 'user'], cwd)
    // organizations are optional: a token without read:org still creates under the user
    const orgs = await ghJson<unknown>(['api', 'user/orgs'], cwd, []).catch(() => [])
    const owners = repoOwners(user.login ?? '', orgs)
    return owners.length ? { owners } : { owners: [], error: 'GitHub didn’t say who you are signed in as. Run `gh auth status`.' }
  } catch (e) {
    return { owners: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) }
  }
}

/** the branch and commits a first push of `dir` carries, and its `origin` if it already has one */
export async function repoPushPlan(dir: string): Promise<RepoPushPlan> {
  const [branch, count, origin] = await Promise.all([
    run('git', ['symbolic-ref', '--short', 'HEAD'], dir),
    run('git', ['rev-list', '--count', 'HEAD'], dir),
    run('git', ['remote', 'get-url', 'origin'], dir)
  ])
  return {
    branch: branch.code === 0 ? branch.stdout.trim() || null : null,
    commits: count.code === 0 ? Number(count.stdout.trim()) || 0 : 0,
    origin: origin.code === 0 ? origin.stdout.trim() || null : null
  }
}

/**
 * New project → Create repository on GitHub, on the dialog's click only: `gh repo create <owner>/<name>
 * --private|--public --source <dir> --remote origin --push`. Everything that can be checked is checked before
 * anything is created: gh signed in, the name, a commit to push, no `origin` yet, and no repository of that name
 * (`gh repo view`). Returns the new repository's URL; throws gh's own error, and never touches the project's files.
 */
export async function createRepo(r: CreateRepoRequest): Promise<string> {
  const req: CreateRepoRequest = { ...r, owner: String(r.owner ?? '').trim(), name: String(r.name ?? '').trim(), dir: String(r.dir ?? ''), description: String(r.description ?? '') }
  const problem = await ghProblem(req.dir)
  if (problem) throw new Error(problem)
  const bad = repoNameProblem(req.name)
  if (bad) throw new Error(bad)
  if (!/^[A-Za-z0-9-]+$/.test(req.owner)) throw new Error('Pick the account to create it under.')
  const plan = await repoPushPlan(req.dir)
  if (plan.origin) throw new Error(`This project already has a remote: origin is ${plan.origin}.`)
  if (!plan.commits) throw new Error('There is no commit to push yet: commit the project first.')
  const full = `${req.owner}/${req.name}`
  const seen = await gh(['repo', 'view', full, '--json', 'nameWithOwner'], req.dir)
  if (seen.code === 0) throw new Error(`${full} already exists on GitHub. Pick another name.`)
  if (!isRepoNotFound(seen.stderr)) throw new Error(`Couldn’t check whether ${full} exists: ${seen.stderr.trim() || 'gh repo view failed'}`)
  // the push can take a while on a slow line; gh itself prompts for nothing (GH_PROMPT_DISABLED)
  const made = await gh(createRepoArgs(req), req.dir, 5 * 60_000)
  if (made.code !== 0) {
    const err = (made.stderr || made.stdout).trim() || 'gh repo create failed.'
    const after = await repoPushPlan(req.dir)
    // created, but the push failed: the remote is there, so say how to finish instead of trying again
    throw new Error(after.origin ? `${err}\n\nThe repository was created and origin set to ${after.origin}, but the push didn’t finish. Run \`git push -u origin ${after.branch ?? 'HEAD'}\` in the project.` : err)
  }
  return createdRepoUrl(made.stdout, req.owner, req.name)
}
