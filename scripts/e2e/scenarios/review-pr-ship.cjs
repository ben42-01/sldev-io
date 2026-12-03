// The ship bar on a pull request's Review tab: checks from its head's Actions runs, and the reviewer's actions, each
// only on a click and asked first. A note on a part becomes an inline comment on its first changed line in one review
// (Request changes, with a summary), Approve posts an approving review, and Merge merges exactly the reviewed commit;
// new commits since block it until the review is refreshed. After a merge the bar offers the next PR to review.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

module.exports = async (h) => {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.com' }
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8' }).trim()
  const tmp = path.dirname(h.fixture)
  const origin = path.join(tmp, 'origin.git')
  const fork = path.join(tmp, 'fork')
  g(tmp, 'init', '-q', '--bare', '-b', 'main', origin)
  g(h.fixture, 'remote', 'add', 'origin', origin)
  g(h.fixture, 'push', '-q', '-u', 'origin', 'main')
  g(tmp, 'clone', '-q', origin, fork)
  g(fork, 'checkout', '-q', '-b', 'rate-limit')
  const push = (text) => {
    fs.writeFileSync(path.join(fork, 'limiter.js'), text)
    g(fork, 'add', '-A')
    g(fork, 'commit', '-q', '-m', text)
    const sha = g(fork, 'rev-parse', 'HEAD')
    g(fork, 'push', '-q', '--force', origin, `${sha}:refs/pull/128/head`)
    process.env.FAKE_GH_PR_128_HEAD = sha
    return sha
  }
  const first = push('export const limit = 100\n')
  const posted = path.join(h.fixture, 'review-128.json')
  const merged = path.join(h.fixture, 'merge-128.txt')

  await h.openFixture({ rightPanelVisible: true, rightPanelTab: 'workflows', rightPanelWidth: 340, reviewFocus: false })
  await h.click('.wf-section.prs .wf-section-header')
  await h.until(() => h.js(`!!document.querySelector('.pr-row[data-pr="128"]')`), 8000)
  await h.click('.pr-row[data-pr="128"]')
  const bar = () => h.js(`document.querySelector('[data-testid="pr-ship"]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await bar()).includes('#128') && (await bar()).includes('Passed'), 10000), `the bar shows the PR and its head's checks (${await bar()})`)
  h.expect((await bar()).includes('Ready to merge') && (await bar()).includes('Review required'), 'and that it is ready to merge, waiting for a review')
  await h.wait(300)
  await h.shot('1-bar')

  // the line under the bar drags up and down, like a mission's: the runs list opens, grows (the diff shrinks), closes
  const runsH = () => h.js(`document.querySelector('[data-testid="pr-ship"] .ship-runs')?.getBoundingClientRect().height ?? 0`)
  const diffH = () => h.js(`document.querySelector('.rc')?.getBoundingClientRect().height ?? 0`)
  const divider = '[data-testid="pr-ship"] .ship-divider'
  const drag = async (sel, dy) => {
    const p = await h.js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(b.x + 400), y: Math.round(b.y + b.height / 2) } })()`)
    h.mouse({ type: 'mouseMove', x: p.x, y: p.y })
    h.mouse({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 })
    for (let i = 1; i <= 6; i++) {
      h.mouse({ type: 'mouseMove', x: p.x, y: p.y + Math.round((dy * i) / 6), button: 'left', modifiers: ['leftButtonDown'] })
      await h.wait(30)
    }
    h.mouse({ type: 'mouseUp', x: p.x, y: p.y + dy, button: 'left', clickCount: 1 })
    await h.wait(300)
  }
  const dblclick = async (sel) => {
    const p = await h.js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(b.x + 400), y: Math.round(b.y + b.height / 2) } })()`)
    h.mouse({ type: 'mouseMove', x: p.x, y: p.y })
    for (const clickCount of [1, 2]) {
      h.mouse({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount })
      h.mouse({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount })
    }
    await h.wait(300)
  }
  h.expect(await h.js(`(() => { const d = document.querySelector(${JSON.stringify(divider)}); return !!d && d.getAttribute('role') === 'separator' && d.getAttribute('aria-orientation') === 'horizontal' })()`), 'an open PR has a horizontal divider under its bar')
  h.expect(await h.js(`getComputedStyle(document.querySelector(${JSON.stringify(divider)})).cursor === 'row-resize'`), 'with a row-resize cursor')
  h.expect(!(await h.js(`!!document.querySelector('[data-testid="pr-ship"] .ship-runs')`)), 'the runs list starts closed')
  await h.until(() => h.js(`!!document.querySelector('.rc .rc-part')`), 8000)
  const d0 = await diffH()
  await drag(divider, 160)
  const h1 = await runsH()
  h.expect(h1 > 120, `dragging it down opens the runs list at the dragged height (${h1})`)
  h.expect(await h.js(`!document.body.classList.contains('resizing-y')`), 'the drag cursor clears when the drag ends')
  const d1 = await diffH()
  h.expect(d1 < d0 - 100, `and leaves less room for the diff (${d0} → ${d1})`)
  const saved = (await h.js(`window.api.settings.get()`)).shipRunsHeight ?? 0
  h.expect(Math.abs(saved - h1) < 2, `the height is kept in shipRunsHeight (${saved})`)
  await h.wait(600)
  await h.shot('1b-runs-open')
  await drag(divider, 160)
  const h2 = await runsH()
  h.expect(h2 > h1 + 120, `dragging further makes it taller (${h1} → ${h2})`)
  await h.wait(600)
  await h.shot('1c-runs-taller')
  await drag(divider, 2000)
  h.expect((await runsH()) <= 520, `never past the maximum (${await runsH()})`)
  h.expect(await h.js(`[...document.querySelectorAll('[data-testid="pr-ship"] .ship-row .btn')].every(b => b.getBoundingClientRect().height > 0)`), "the bar's buttons stay on screen at the maximum")
  await h.wait(600)
  h.expect(await h.js(`(() => { const p = document.querySelector('.rc .rc-part'), m = document.querySelector('.rc-main'); if (!p || !m) return false
    const a = p.getBoundingClientRect(), b = m.getBoundingClientRect(); return Math.min(a.bottom, b.bottom, window.innerHeight) - Math.max(a.top, b.top) > 40 })()`), 'and the walkthrough part (the diff) is still on screen')
  await h.shot('1d-runs-max')
  await drag(divider, -(await runsH()) - 40)
  h.expect(await h.until(() => h.js(`!document.querySelector('[data-testid="pr-ship"] .ship-runs')`), 2000), 'dragged all the way up, the runs list closes')
  await h.wait(600)
  await h.shot('1e-runs-closed')
  await drag(divider, 120)
  h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="pr-ship"] .ship-runs')`), 2000), 'dragged down again, it opens')
  const h3 = await runsH()
  await h.js(`document.querySelector(${JSON.stringify(divider)}).focus()`)
  h.key('Down')
  h.expect(await h.until(async () => (await runsH()) === h3 + 20, 2000), `↓ makes it 20 px taller (${h3} → ${await runsH()})`)
  h.key('Up', ['shift'])
  h.expect(await h.until(async () => (await runsH()) === h3 - 40, 2000), `Shift+↑ 60 px shorter (${await runsH()})`)
  await dblclick(divider)
  h.expect(await h.until(() => h.js(`!document.querySelector('[data-testid="pr-ship"] .ship-runs')`), 2000), 'double-click closes it')
  await dblclick(divider)
  h.expect(await h.until(async () => Math.abs((await runsH()) - (h3 - 40)) < 2, 2000), 'and opens it again at the kept height')
  await h.click('[data-testid="pr-ship"] .ship-checks')
  h.expect(await h.until(() => h.js(`!document.querySelector('[data-testid="pr-ship"] .ship-runs')`), 2000), 'the checks chip still closes it')

  // a note on the part
  await h.until(() => h.js(`!!document.querySelector('.rc .rc-part')`), 8000)
  await h.click('.rc-actions .btn', 'Send back')
  await h.setValue('.rc-form textarea', 'Make the limit configurable per key.')
  await h.click('.rc-form .btn.primary', 'Save note')
  h.expect(await h.until(() => h.js(`document.querySelector('.rc-foot .btn.primary')?.textContent.includes('Post 1 note to #128')`), 3000), 'for a PR, the footer offers to post the notes')
  h.expect(!fs.existsSync(posted), 'nothing is posted yet')

  // Request changes: the note sits on the part's first changed line, the summary on top
  await h.click('.rc-foot .btn.primary', 'Post 1 note')
  h.expect(await h.until(() => h.js(`!!document.querySelector('dialog[open] .post-review-comments li')`), 5000), 'the dialog lists the note as a comment')
  const at = await h.js(`document.querySelector('dialog[open] .post-review-at .mono')?.textContent`)
  h.expect(at === 'limiter.js:1', `on the part's first changed line (${at})`)
  await h.click('dialog[open] .seg button', 'Request changes')
  await h.setValue('dialog[open] .post-review textarea', 'Close, a few things.')
  await h.wait(200)
  await h.shot('2-post-review')
  h.expect(!fs.existsSync(posted), 'still nothing posted before the click')
  await h.click('dialog[open] .btn.primary', 'Request changes with 1 comment')
  h.expect(await h.until(() => fs.existsSync(posted), 8000), 'the click posts one review')
  const r = JSON.parse(fs.readFileSync(posted, 'utf8'))
  h.expect(r.event === 'REQUEST_CHANGES' && r.body === 'Close, a few things.' && r.commit_id === first, `request changes, with the summary, on the reviewed commit (${JSON.stringify({ event: r.event, body: r.body, commit: r.commit_id })})`)
  h.expect(r.comments.length === 1 && r.comments[0].path === 'limiter.js' && r.comments[0].line === 1 && r.comments[0].side === 'RIGHT' && r.comments[0].body === 'Make the limit configurable per key.', `the note as an inline comment (${JSON.stringify(r.comments)})`)
  h.expect(await h.until(() => h.js(`!document.querySelector('dialog[open]')`), 3000), 'the dialog closes')
  fs.rmSync(posted)

  // Approve asks first
  await h.click('[data-testid="pr-ship"] .btn', 'Approve')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Approve #128?'))`), 3000), 'approving asks first')
  h.expect(!fs.existsSync(posted), 'and posts nothing until confirmed')
  await h.click('dialog[open] .btn.primary', 'Approve')
  h.expect(await h.until(() => fs.existsSync(posted) && JSON.parse(fs.readFileSync(posted, 'utf8')).event === 'APPROVE', 8000), 'then posts an approving review')

  // the author pushes again: merge is blocked until the review is refreshed
  const second = push('export const limit = Number(process.env.LIMIT ?? 100)\n')
  await h.click('[data-testid="pr-ship"] .icon-btn[aria-label="Refresh the pull request and checks"]')
  h.expect(await h.until(async () => (await bar()).includes('New commits since you looked'), 8000), `new commits block the merge (${await bar()})`)
  h.expect(await h.js(`[...document.querySelectorAll('[data-testid="pr-ship"] .ship-split .btn')].every(b => b.disabled)`), 'the merge button is off')
  await h.shot('3-moved-on')
  await h.click('.diff-toolbar .icon-btn[aria-label="Refresh"], .diff-panel .icon-btn[aria-label="Refresh"]')
  h.expect(await h.until(async () => (await bar()).includes('Ready to merge'), 10000), `refreshing the review makes it mergeable again (${await bar()})`)

  // merge: asked first, exactly the reviewed commit
  await h.click('[data-testid="pr-ship"] .ship-split .btn', 'Squash & merge')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Merge #128 into main'))`), 3000), 'merging asks first')
  h.expect(!fs.existsSync(merged), 'nothing is merged before the confirm')
  await h.click('dialog[open] .btn.primary', 'Merge')
  h.expect(await h.until(() => fs.existsSync(merged), 8000), 'confirming merges')
  const args = fs.readFileSync(merged, 'utf8')
  h.expect(args.includes('--squash') && args.includes(`--match-head-commit ${second}`), `with the reviewed commit (${args.trim()})`)
  h.expect(await h.until(async () => (await bar()).includes('Merged'), 10000), 'the bar says it is merged')
  // the next PR: #131 is a draft, so nothing else is waiting
  const next = () => h.js(`document.querySelector('[data-testid="pr-next"]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await next()).includes('Nothing else is waiting for you'), 8000), `an empty queue says so (${await next()})`)
  h.expect(await h.js(`!!document.querySelector('[data-testid="pr-next"] .btn.ghost')`), 'and offers to close the tab')
  h.expect(await h.js(`!document.querySelector('[data-testid="pr-ship"] .ship-divider') && !document.querySelector('[data-testid="pr-ship"] .ship-runs')`), 'a merged PR has no divider and no runs list')
  await h.wait(300)
  await h.shot('4-merged')

  // reopen it on the fake GitHub, with #131 ready for review, and merge again: the bar offers #131
  fs.writeFileSync(path.join(h.fixture, 'pr-128-state.txt'), 'OPEN\n')
  fs.rmSync(merged)
  process.env.FAKE_GH_PR_131_DRAFT = 'false'
  fs.writeFileSync(path.join(fork, 'cache.js'), 'export const cache = new Map()\n')
  g(fork, 'add', '-A')
  g(fork, 'commit', '-q', '-m', 'cache')
  process.env.FAKE_GH_PR_131_HEAD = g(fork, 'rev-parse', 'HEAD')
  g(fork, 'push', '-q', '--force', origin, `${process.env.FAKE_GH_PR_131_HEAD}:refs/pull/131/head`)
  await h.click('[data-testid="pr-ship"] .icon-btn[aria-label="Refresh the pull request and checks"]')
  h.expect(await h.until(async () => (await bar()).includes('Ready to merge'), 8000), `open again (${await bar()})`)
  h.expect(!(await h.js(`!!document.querySelector('[data-testid="pr-next"]')`)), 'no offer while it is open')
  await h.click('[data-testid="pr-ship"] .ship-split .btn', 'Squash & merge')
  await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Merge #128 into main'))`), 3000)
  await h.click('dialog[open] .btn.primary', 'Merge')
  h.expect(await h.until(async () => (await next()).includes('Next: #131 Try a new cache'), 10000), `after the merge the bar offers #131 (${await next()})`)
  h.expect(await h.js(`document.activeElement?.classList.contains('ship-next-pr')`), 'focused, so Enter opens it')
  await h.wait(300)
  await h.shot('5-next')
  await h.click('[data-testid="pr-next"] .ship-next-pr')
  const tabs = (t) => h.js(`[...document.querySelectorAll('.dv-tab')].filter(x => x.textContent.includes(${JSON.stringify(t)})).length`)
  h.expect(await h.until(async () => (await tabs('#131 Try a new cache')) === 1, 5000), 'one click opens #131 in its Review tab')
  h.expect(await h.js(`!!document.querySelector('.dv-active-group .dv-active-tab')?.textContent.includes('#131')`), 'and focuses it')
  h.expect((await tabs('#128 Rate limit the API')) === 1, "the merged PR's tab stays")
  await h.wait(500)
  await h.shot('6-opened-next')

  // Close tab on the merged one
  await h.click('.dv-tab', '#128')
  await h.until(() => h.js(`!!document.querySelector('[data-testid="pr-next"] .btn.ghost')`), 5000)
  await h.click('[data-testid="pr-next"] .btn.ghost', 'Close tab')
  h.expect(await h.until(async () => (await tabs('#128 Rate limit the API')) === 0, 3000), 'Close tab closes the merged PR\'s tab')

  for (const n of [128, 131]) await h.js(`window.api.git.removePrWorktree(${JSON.stringify(h.fixture)}, ${n}, { discard: true })`)
  delete process.env.FAKE_GH_PR_128_HEAD
  delete process.env.FAKE_GH_PR_131_HEAD
  delete process.env.FAKE_GH_PR_131_DRAFT
}

// an older gh: the ship bar works without closingIssuesReferences (asked by the Review tab and the PR detail)
module.exports.env = { FAKE_GH_AUTHED: '1', FAKE_GH_OLD: '1' }
