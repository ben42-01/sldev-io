import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fieldsWithout, isMine, nextToReview, parseOpenPrs, parsePrDetail, parsePrRuns, planPrWorktree, prChecks, progressPercent, prTabTitle, reviewOrder, sinceReviewed, waitingForMe, withChecks } from '@shared/prs'
import { prChecksSignal, prReviewSignal } from '@shared/status'
import { findPrWorktree, listWorktrees, prWorktree, removePrWorktree } from '../src/main/git'

const RAW = {
  number: 128,
  title: 'Rate limit the API',
  author: { login: 'maria', is_bot: false },
  headRefName: 'rate-limit',
  headRefOid: 'abc123',
  baseRefName: 'main',
  isDraft: false,
  additions: 120,
  deletions: 8,
  changedFiles: 4,
  reviewDecision: 'CHANGES_REQUESTED',
  createdAt: '2026-11-20T10:00:00Z',
  updatedAt: '2026-11-21T10:00:00Z',
  body: 'Adds a limiter.',
  url: 'https://github.com/acme/shop/pull/128'
}

describe('parseOpenPrs', () => {
  it('reads author, size, draft and review decision', () => {
    expect(parseOpenPrs([RAW])).toEqual([
      {
        number: 128,
        title: 'Rate limit the API',
        author: 'maria',
        authorIsBot: false,
        headRefName: 'rate-limit',
        headSha: 'abc123',
        baseRefName: 'main',
        isDraft: false,
        additions: 120,
        deletions: 8,
        changedFiles: 4,
        reviewDecision: 'CHANGES_REQUESTED',
        requested: [],
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-21T10:00:00Z',
        body: 'Adds a limiter.',
        url: 'https://github.com/acme/shop/pull/128'
      }
    ])
  })

  it('sorts newest first, caps the list and skips what is not a PR', () => {
    const list = [
      { ...RAW, number: 1, createdAt: '2026-01-01T00:00:00Z' },
      { ...RAW, number: 3, createdAt: '2026-03-01T00:00:00Z' },
      { title: 'no number' },
      null,
      { ...RAW, number: 2, createdAt: '2026-02-01T00:00:00Z' }
    ]
    expect(parseOpenPrs(list).map((p) => p.number)).toEqual([3, 2, 1])
    expect(parseOpenPrs(list, 2).map((p) => p.number)).toEqual([3, 2])
  })

  it('fills gaps: no review decision, a deleted author, a bot, missing numbers', () => {
    const [pr] = parseOpenPrs([{ number: 5, reviewDecision: '', author: null, isDraft: true }])
    expect(pr).toMatchObject({ number: 5, author: 'someone', reviewDecision: null, isDraft: true, additions: 0, title: '', body: '' })
    expect(parseOpenPrs([{ number: 6, author: { login: 'app/dependabot', is_bot: true } }])[0]).toMatchObject({ author: 'app/dependabot', authorIsBot: true })
  })

  it('takes anything that is not a list as no PRs', () => {
    expect(parseOpenPrs(null)).toEqual([])
    expect(parseOpenPrs({ number: 1 })).toEqual([])
  })
})

describe('the review list', () => {
  const pr = (number: number, createdAt: string, more: Record<string, unknown> = {}) => parseOpenPrs([{ ...RAW, number, createdAt, ...more }])[0]

  it('reads who is asked to review: users by login, teams by slug', () => {
    const [p] = parseOpenPrs([{ ...RAW, reviewRequests: [{ __typename: 'User', login: 'ben' }, { __typename: 'Team', slug: 'core', name: 'Core' }, {}] }])
    expect(p.requested).toEqual(['ben', 'core'])
  })

  it('puts the ones waiting for my review first, then the oldest, drafts last', () => {
    const list = [
      pr(1, '2026-01-03T00:00:00Z'),
      pr(2, '2026-01-01T00:00:00Z', { isDraft: true }),
      pr(3, '2026-01-04T00:00:00Z', { reviewRequests: [{ login: 'Ben' }] }),
      pr(4, '2026-01-02T00:00:00Z'),
      pr(5, '2026-01-05T00:00:00Z', { reviewRequests: [{ login: 'ben' }] })
    ]
    expect(reviewOrder(list, 'ben').map((p) => p.number)).toEqual([3, 5, 4, 1, 2])
    // nobody signed in: just the oldest first
    expect(reviewOrder(list, undefined).map((p) => p.number)).toEqual([4, 1, 3, 5, 2])
    expect(list.map((p) => p.number)).toEqual([1, 2, 3, 4, 5])
  })

  it('puts the ones changed since my review right after the ones waiting for me, even a draft', () => {
    const list = [
      pr(1, '2026-01-03T00:00:00Z'),
      pr(2, '2026-01-01T00:00:00Z', { isDraft: true }),
      pr(3, '2026-01-04T00:00:00Z', { reviewRequests: [{ login: 'ben' }] }),
      pr(4, '2026-01-02T00:00:00Z'),
      pr(5, '2026-01-05T00:00:00Z')
    ]
    const changed = new Set([5, 2])
    expect(reviewOrder(list, 'ben', 'all', (p) => changed.has(p.number)).map((p) => p.number)).toEqual([3, 2, 5, 4, 1])
  })

  it('offers the next PR after a merge: review order, not the merged one, no drafts, no failing checks', () => {
    const list = [
      { ...pr(1, '2026-01-01T00:00:00Z'), checks: 'failed' as const },
      pr(2, '2026-01-02T00:00:00Z', { isDraft: true }),
      { ...pr(3, '2026-01-03T00:00:00Z'), checks: 'running' as const },
      pr(4, '2026-01-04T00:00:00Z', { reviewRequests: [{ login: 'ben' }] }),
      pr(5, '2026-01-05T00:00:00Z')
    ]
    expect(nextToReview(list, 'ben', 9)?.number).toBe(4)
    // the merged one is skipped even while gh still lists it
    expect(nextToReview(list, 'ben', 4)?.number).toBe(3)
    expect(nextToReview(list, undefined, 3)?.number).toBe(4)
    // changed since my review comes before the oldest
    expect(nextToReview(list, 'ben', 4, (p) => p.number === 5)?.number).toBe(5)
    // a draft changed since my review is still a draft
    expect(nextToReview(list, 'ben', 4, (p) => p.number === 2)?.number).toBe(3)
    expect(nextToReview([list[0], list[1], list[3]], 'ben', 4)).toBeUndefined()
    expect(nextToReview([], 'ben', 4)).toBeUndefined()
  })

  it('says whether a PR changed since my last verdict on it', () => {
    const seen = (head?: string) => ({ hunks: [], head, at: 1 })
    const reviews = [
      { root: '/repo', number: 1, head: 'aaa', review: { seen: seen('aaa') }, updatedAt: 1 },
      { root: '/repo/', number: 2, head: 'bbb', review: { seen: seen('bbb') }, updatedAt: 1 },
      // opened, walkthrough written, no verdict yet
      { root: '/repo', number: 3, head: 'ccc', review: {}, updatedAt: 1 },
      // the verdict's own head wins over the entry's (which follows later reads)
      { root: '/repo', number: 4, head: 'new', review: { seen: seen('old') }, updatedAt: 1 },
      { root: '/repo', number: 5, head: 'eee', review: { seen: seen() }, updatedAt: 1 },
      { root: '/other', number: 6, head: 'fff', review: { seen: seen('fff') }, updatedAt: 1 }
    ]
    expect(sinceReviewed({ number: 1, headSha: 'aaa' }, reviews, '/repo')).toBe('reviewed')
    expect(sinceReviewed({ number: 2, headSha: 'b2' }, reviews, '/repo')).toBe('changed')
    expect(sinceReviewed({ number: 3, headSha: 'c2' }, reviews, '/repo')).toBeUndefined()
    expect(sinceReviewed({ number: 4, headSha: 'new' }, reviews, '/repo')).toBe('changed')
    // no head on the verdict: the entry's
    expect(sinceReviewed({ number: 5, headSha: 'e2' }, reviews, '/repo')).toBe('changed')
    expect(sinceReviewed({ number: 6, headSha: 'f2' }, reviews, '/repo')).toBeUndefined()
    expect(sinceReviewed({ number: 9, headSha: 'x' }, reviews, '/repo')).toBeUndefined()
    // gh didn't say the head
    expect(sinceReviewed({ number: 2, headSha: '' }, reviews, '/repo')).toBeUndefined()
  })

  it('"mine" is what I opened or am asked to review', () => {
    const list = [pr(1, 'a', { author: { login: 'ben' } }), pr(2, 'b', { reviewRequests: [{ login: 'ben' }] }), pr(3, 'c')]
    expect(reviewOrder(list, 'ben', 'mine').map((p) => p.number)).toEqual([2, 1])
    expect(reviewOrder(list, undefined, 'mine')).toEqual([])
    expect(isMine(list[2], 'ben')).toBe(false)
    expect(waitingForMe(list[0], 'ben')).toBe(false)
  })

  it('titles the tab #<n> <title> and colours the decision by state', () => {
    expect(prTabTitle({ number: 7, title: 'Fix it' })).toBe('#7 Fix it')
    expect(prReviewSignal('APPROVED').tone).toBe('done')
    expect(prReviewSignal('CHANGES_REQUESTED').tone).toBe('attention')
    expect(prReviewSignal('REVIEW_REQUIRED').tone).toBe('review')
    expect(prReviewSignal(null)).toMatchObject({ tone: 'neutral', label: 'No review' })
  })
})

describe('parsePrDetail', () => {
  it('adds the issues the PR closes, with their repo', () => {
    const pr = parsePrDetail({
      ...RAW,
      closingIssuesReferences: [
        { number: 42, title: 'Too many requests', url: 'https://github.com/acme/shop/issues/42', repository: { name: 'shop', owner: { login: 'acme' } } },
        { number: 7, url: 'https://github.com/acme/api/issues/7' },
        { title: 'no number' }
      ]
    })
    expect(pr?.body).toBe('Adds a limiter.')
    expect(pr?.linkedIssues).toEqual([
      { number: 42, title: 'Too many requests', url: 'https://github.com/acme/shop/issues/42', repo: 'acme/shop' },
      { number: 7, title: '', url: 'https://github.com/acme/api/issues/7' }
    ])
  })

  it('reads the GraphQL nodes shape and no links at all', () => {
    expect(parsePrDetail({ ...RAW, closingIssuesReferences: { nodes: [{ number: 9 }] } })?.linkedIssues.map((i) => i.number)).toEqual([9])
    expect(parsePrDetail(RAW)?.linkedIssues).toEqual([])
    expect(parsePrDetail({ title: 'x' })).toBeNull()
  })
})

describe('planPrWorktree', () => {
  it('creates, reuses at the same head, moves to new commits', () => {
    expect(planPrWorktree(null, 'b', 1)).toEqual({ do: 'create' })
    expect(planPrWorktree({ head: 'b', branch: null, dirty: 0 }, 'b', 1)).toEqual({ do: 'reuse' })
    expect(planPrWorktree({ head: 'b', branch: null, dirty: 2 }, 'b', 1)).toEqual({ do: 'reuse' })
    expect(planPrWorktree({ head: 'a', branch: null, dirty: 0 }, 'b', 1)).toEqual({ do: 'move' })
  })

  it('never moves over changed files or a branch someone checked out there', () => {
    expect(planPrWorktree({ head: 'a', branch: null, dirty: 1 }, 'b', 3)).toMatchObject({ do: 'refuse', reason: expect.stringMatching(/1 changed file\b/) })
    expect(planPrWorktree({ head: 'b', branch: 'fix', dirty: 0 }, 'b', 3)).toMatchObject({ do: 'refuse', reason: expect.stringMatching(/branch fix/) })
  })
})

describe('progressPercent', () => {
  it('reads the last percentage of git\'s progress, and which phase it is', () => {
    expect(progressPercent('Updating files:  29% (290/1000)\rUpdating files:  30% (300/1000)\r')).toEqual({ phase: 'checkout', percent: 30 })
    expect(progressPercent('remote: Counting objects: 100% (5/5)\nReceiving objects:  45% (9/20)\r')).toEqual({ phase: 'fetch', percent: 45 })
    expect(progressPercent('Preparing worktree (detached HEAD abc)\nfatal: nope')).toBeNull()
  })
})

// a bare "GitHub" with refs/pull/<n>/head like the real one (a fork's PR lives only there, on no branch)
describe('prWorktree', () => {
  let tmp: string
  let origin: string
  let work: string
  let fork: string
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const g = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (cwd: string, file: string): string => {
    writeFileSync(join(cwd, file), file + '\n')
    g(cwd, 'add', file)
    g(cwd, 'commit', '-q', '-m', file)
    return g(cwd, 'rev-parse', 'HEAD')
  }
  /** push a fork's commit as PR `n`'s head, the way GitHub records it */
  const openPr = (n: number, sha: string): void => {
    g(fork, 'push', '-q', '--force', origin, `${sha}:refs/pull/${n}/head`)
  }
  const wtPath = (n: number): string => join(dirname(work), '.sldev-worktrees', 'work', `pr-${n}`)

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'sldev-prwt-')))
    origin = join(tmp, 'origin.git')
    g(tmp, 'init', '-q', '--bare', '-b', 'main', origin)
    work = join(tmp, 'work')
    fork = join(tmp, 'fork')
    g(tmp, 'clone', '-q', origin, work)
    commit(work, 'a.txt')
    g(work, 'push', '-q', '-u', 'origin', 'main')
    g(tmp, 'clone', '-q', origin, fork)
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('checks out the head detached in its own worktree, leaving branches and the main checkout alone', async () => {
    const sha = commit(fork, 'feature.txt')
    openPr(7, sha)
    const branchesBefore = g(work, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes')
    const wt = await prWorktree(work, 7, sha)
    expect(wt).toEqual({ number: 7, path: wtPath(7), head: sha, repo: work, action: 'created', listedOther: false })
    expect(existsSync(join(wt.path, 'feature.txt'))).toBe(true)
    expect(g(work, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes')).toBe(branchesBefore)
    expect(g(work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(existsSync(join(work, 'feature.txt'))).toBe(false)
    expect(g(work, 'rev-parse', 'refs/sldev/pr/7')).toBe(sha)
    expect((await listWorktrees(work)).find((w) => w.path === wt.path)).toMatchObject({ detached: true, head: sha })
  })

  it('finds an existing worktree without fetching, and none for a PR never checked out', async () => {
    const sha = g(work, 'rev-parse', 'refs/sldev/pr/7')
    expect(await findPrWorktree(work, 7)).toEqual({ path: wtPath(7), head: sha })
    expect(await findPrWorktree(work, 8)).toBeNull()
    expect(() => g(work, 'rev-parse', '--verify', '--quiet', 'refs/sldev/pr/8')).toThrow()
  })

  it('reuses the worktree at the same head, also when asked from inside a worktree', async () => {
    const sha = g(work, 'rev-parse', 'refs/sldev/pr/7')
    expect((await prWorktree(work, 7, sha)).action).toBe('reused')
    expect((await prWorktree(wtPath(7), 7)).action).toBe('reused')
  })

  it('moves to new commits, and says when the list it was picked from was older', async () => {
    const old = g(work, 'rev-parse', 'refs/sldev/pr/7')
    const next = commit(fork, 'more.txt')
    openPr(7, next)
    const wt = await prWorktree(work, 7, old)
    expect(wt).toMatchObject({ action: 'moved', head: next, listedOther: true })
    expect(g(wt.path, 'rev-parse', 'HEAD')).toBe(next)
    expect(existsSync(join(wt.path, 'more.txt'))).toBe(true)
  })

  it('follows a force push, but not over changed files', async () => {
    g(fork, 'reset', '-q', '--hard', 'HEAD~1')
    const rewritten = commit(fork, 'other.txt')
    openPr(7, rewritten)
    writeFileSync(join(wtPath(7), 'feature.txt'), 'edited\n')
    await expect(prWorktree(work, 7, rewritten)).rejects.toThrow(/1 changed file/)
    g(wtPath(7), 'checkout', '--', 'feature.txt')
    expect(await prWorktree(work, 7, rewritten)).toMatchObject({ action: 'moved', head: rewritten })
  })

  it('runs one checkout of a PR at a time: calls at once all succeed, one creates and the rest reuse', async () => {
    const sha = commit(fork, 'together.txt')
    openPr(9, sha)
    const all = await Promise.all([prWorktree(work, 9, sha), prWorktree(wtPath(7), 9, sha), prWorktree(work, 9)])
    expect(all.map((w) => w.action).sort()).toEqual(['created', 'reused', 'reused'])
    expect(new Set(all.map((w) => w.path))).toEqual(new Set([wtPath(9)]))
    await removePrWorktree(work, 9, { discard: true })
    expect(existsSync(wtPath(9))).toBe(false)
  })

  it('reports how far the checkout got, and leaves the worktree unlocked once full', async () => {
    const sha = commit(fork, 'progress.txt')
    openPr(12, sha)
    const seen: { phase: string; percent: number }[] = []
    const wt = await prWorktree(work, 12, sha, 'origin', (p) => seen.push(p))
    expect(seen.some((p) => p.phase === 'checkout')).toBe(true)
    expect(seen.filter((p) => p.phase === 'checkout').pop()?.percent).toBe(100)
    expect((await listWorktrees(work)).find((w) => w.path === wt.path)?.locked).toBe(false)
    expect(g(wt.path, 'status', '--porcelain')).toBe('')
    await removePrWorktree(work, 12, { discard: true })
  })

  it('starts again over a checkout that was cut short (still locked, half the files)', async () => {
    const sha = commit(fork, 'cut.txt')
    openPr(11, sha)
    // what a killed `git worktree add` leaves: a registered, locked worktree with files missing
    g(work, 'fetch', '-q', origin, `+refs/pull/11/head:refs/sldev/pr/11`)
    g(work, 'worktree', 'add', '-q', '--detach', '--lock', '--reason', 'initializing', wtPath(11), sha)
    rmSync(join(wtPath(11), 'a.txt'))
    const wt = await prWorktree(work, 11, sha)
    expect(wt).toMatchObject({ action: 'created', head: sha })
    expect(existsSync(join(wt.path, 'a.txt'))).toBe(true)
    expect((await listWorktrees(work)).find((w) => w.path === wt.path)?.locked).toBe(false)
    await removePrWorktree(work, 11, { discard: true })
  })

  it('says when there is no such PR', async () => {
    await expect(prWorktree(work, 999)).rejects.toThrow(/no pull request #999/)
    await expect(prWorktree(work, 0)).rejects.toThrow(/Not a pull request number/)
  })

  it('removes without --force (refusing untracked files) and drops the fetched ref', async () => {
    writeFileSync(join(wtPath(7), 'notes.txt'), 'mine\n')
    await expect(removePrWorktree(work, 7)).rejects.toThrow()
    expect(existsSync(wtPath(7))).toBe(true)
    await removePrWorktree(work, 7, { discard: true })
    expect(existsSync(wtPath(7))).toBe(false)
    expect(() => g(work, 'rev-parse', '--verify', '--quiet', 'refs/sldev/pr/7')).toThrow()
    // a folder already gone is just pruned
    const sha = g(fork, 'rev-parse', 'HEAD')
    const wt = await prWorktree(work, 7, sha)
    rmSync(wt.path, { recursive: true, force: true })
    expect((await prWorktree(work, 7, sha)).action).toBe('created')
    await removePrWorktree(work, 7)
    expect(existsSync(wtPath(7))).toBe(false)
  })
})

describe('prChecks', () => {
  const run = (headSha: string, status: string, conclusion: string, createdAt: string, workflowName = 'CI') => ({ databaseId: 1, workflowName, status, conclusion, headSha, createdAt, event: 'pull_request' })

  it('counts only runs on the head commit, not an older one of the PR', () => {
    const runs = parsePrRuns([run('old', 'completed', 'success', '2026-11-20T10:00:00Z'), run('head', 'completed', 'failure', '2026-11-21T10:00:00Z')])
    expect(prChecks(runs, 'head')).toBe('failed')
    expect(prChecks(parsePrRuns([run('old', 'completed', 'success', '2026-11-20T10:00:00Z')]), 'head')).toBe('none')
    expect(prChecks(runs, '')).toBe('none')
  })

  it('passed, running or failed from the newest run of each workflow', () => {
    expect(prChecks(parsePrRuns([run('h', 'completed', 'success', '1'), run('h', 'completed', 'success', '2', 'Lint')]), 'h')).toBe('passed')
    expect(prChecks(parsePrRuns([run('h', 'completed', 'success', '1'), run('h', 'in_progress', '', '2', 'Lint')]), 'h')).toBe('running')
    // a re-run that passed replaces the failure it re-ran
    expect(prChecks(parsePrRuns([run('h', 'completed', 'failure', '1'), run('h', 'completed', 'success', '2')]), 'h')).toBe('passed')
    expect(prChecks(parsePrRuns([run('h', 'in_progress', '', '2'), run('h', 'completed', 'failure', '1', 'Lint')]), 'h')).toBe('failed')
  })

  it('gives each PR its own head\'s checks and drops runs without a commit', () => {
    expect(parsePrRuns('nope')).toEqual([])
    expect(parsePrRuns([{ databaseId: 3 }])).toEqual([])
    const prs = parseOpenPrs([RAW, { ...RAW, number: 131, headRefOid: 'def456', createdAt: '2026-11-22T10:00:00Z' }])
    const out = withChecks(prs, parsePrRuns([run('abc123', 'completed', 'failure', '1')]))
    expect(out.map((p) => [p.number, p.checks])).toEqual([[131, 'none'], [128, 'failed']])
  })

  it('maps to tones, pulsing only while running', () => {
    expect(prChecksSignal('passed')).toMatchObject({ tone: 'done', pulse: false })
    expect(prChecksSignal('failed')).toMatchObject({ tone: 'error', pulse: false })
    expect(prChecksSignal('running')).toMatchObject({ tone: 'working', pulse: true })
    expect(prChecksSignal('none')).toMatchObject({ tone: 'neutral', pulse: false })
  })
})

describe('fieldsWithout', () => {
  const asked = ['number', 'commits', 'closingIssuesReferences']
  it('drops the optional field gh named, else every optional one', () => {
    expect(fieldsWithout('Unknown JSON field: "closingIssuesReferences"\nAvailable fields:', asked)).toEqual(['number', 'commits'])
    expect(fieldsWithout('Unknown JSON field: "somethingElse"', asked)).toEqual(['number'])
    expect(fieldsWithout('unknown json field', asked)).toEqual(['number'])
  })
  it('gives up on other errors, and when nothing optional is left', () => {
    expect(fieldsWithout('HTTP 502', asked)).toBeNull()
    expect(fieldsWithout('Unknown JSON field: "number"', asked)).toBeNull()
    expect(fieldsWithout('Unknown JSON field', ['number', 'title'])).toBeNull()
  })
})
