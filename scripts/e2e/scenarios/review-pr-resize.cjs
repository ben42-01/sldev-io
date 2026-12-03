// The line under a pull request's ship bar, beyond what review-pr-ship.cjs drags: the row-resize cursor and highlight
// while hovering and dragging, the height kept across a restart and shared with mission tabs (one `shipRunsHeight`),
// the runs list scrolling inside its height, the review below still usable at the smallest and largest list, and no
// divider on a closed PR.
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
  fs.writeFileSync(path.join(fork, 'limiter.js'), 'export const limit = 100\n')
  g(fork, 'add', '-A')
  g(fork, 'commit', '-q', '-m', 'limit')
  const sha = g(fork, 'rev-parse', 'HEAD')
  g(fork, 'push', '-q', '--force', origin, `${sha}:refs/pull/128/head`)
  process.env.FAKE_GH_PR_128_HEAD = sha
  const state = path.join(h.fixture, 'pr-128-state.txt')

  const ship = '[data-testid="pr-ship"]'
  const divider = `${ship} .ship-divider`
  const runs = `${ship} .ship-runs`
  const q = (s) => JSON.stringify(s)
  const runsH = () => h.js(`document.querySelector(${q(runs)})?.getBoundingClientRect().height ?? 0`)
  const hasRuns = () => h.js(`!!document.querySelector(${q(runs)})`)
  const saved = async () => (await h.js(`window.api.settings.get()`)).shipRunsHeight
  const at = (sel) => h.js(`(() => { const b = document.querySelector(${q(sel)}).getBoundingClientRect(); return { x: Math.round(b.x + 400), y: Math.round(b.y + b.height / 2) } })()`)
  /** press, move in steps (calling `during` before letting go), release */
  const drag = async (sel, dy, during) => {
    const p = await at(sel)
    h.mouse({ type: 'mouseMove', x: p.x, y: p.y })
    h.mouse({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 })
    for (let i = 1; i <= 6; i++) {
      h.mouse({ type: 'mouseMove', x: p.x, y: p.y + Math.round((dy * i) / 6), button: 'left', modifiers: ['leftButtonDown'] })
      await h.wait(30)
    }
    if (during) await during()
    h.mouse({ type: 'mouseUp', x: p.x, y: p.y + dy, button: 'left', clickCount: 1 })
    await h.wait(300)
  }
  /** how much of an element is inside the window (and not hidden by an ancestor's overflow), in px */
  const shown = (sel) =>
    h.js(`(() => {
      const el = document.querySelector(${q(sel)}); if (!el) return 0
      const b = el.getBoundingClientRect(); let top = Math.max(b.top, 0), bottom = Math.min(b.bottom, window.innerHeight)
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p); if (s.overflowY === 'visible') continue
        const r = p.getBoundingClientRect(); top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom)
      }
      return Math.max(0, Math.round(bottom - top)) })()`)
  const openPr = async () => {
    if (!(await h.js(`!!document.querySelector(${q(ship)})`))) {
      if (!(await h.js(`!!document.querySelector('.pr-row[data-pr="128"]')`))) await h.click('.wf-section.prs .wf-section-header')
      await h.until(() => h.js(`!!document.querySelector('.pr-row[data-pr="128"]')`), 8000)
      await h.click('.pr-row[data-pr="128"]')
    }
    h.expect(await h.until(() => h.js(`(document.querySelector(${q(ship)})?.textContent ?? '').includes('Passed')`), 10000), 'the PR bar is up with its checks')
    await h.until(() => h.js(`!!document.querySelector('.rc .rc-part')`), 8000)
  }

  await h.openFixture({ rightPanelVisible: true, rightPanelTab: 'workflows', rightPanelWidth: 340, reviewFocus: false })
  await openPr()

  // hover: the divider lights up with a row-resize cursor
  const bg = () => h.js(`getComputedStyle(document.querySelector(${q(divider)}), '::after').backgroundColor`)
  h.mouse({ type: 'mouseMove', x: 5, y: 5 })
  await h.wait(200)
  const idle = await bg()
  const p = await at(divider)
  h.mouse({ type: 'mouseMove', x: p.x, y: p.y })
  await h.wait(300)
  h.expect(await h.js(`document.querySelector(${q(divider)}).matches(':hover')`), 'the pointer is over the divider')
  const lit = await bg()
  h.expect(lit !== idle, `hovering highlights it (${idle} → ${lit})`)

  // while dragging, the whole window keeps the row-resize cursor; it clears on release
  let mid = null
  await drag(divider, 140, async () => {
    mid = await h.js(`({ cls: document.body.classList.contains('resizing-y'), cursor: getComputedStyle(document.querySelector('.rc') ?? document.body).cursor })`)
  })
  h.expect(mid && mid.cls, 'mid-drag the body has resizing-y')
  h.expect(mid && mid.cursor === 'row-resize', `and the diff under the pointer shows row-resize too (${mid && mid.cursor})`)
  h.expect(await h.js(`!document.body.classList.contains('resizing-y')`), 'released, the cursor clears')
  const h1 = await runsH()
  h.expect(h1 > 100, `the drag opened the runs list (${h1})`)

  // ...and when the window loses focus mid-drag
  const p2 = await at(divider)
  h.mouse({ type: 'mouseDown', x: p2.x, y: p2.y, button: 'left', clickCount: 1 })
  h.mouse({ type: 'mouseMove', x: p2.x, y: p2.y + 20, button: 'left', modifiers: ['leftButtonDown'] })
  await h.wait(100)
  const during = await h.js(`document.body.classList.contains('resizing-y')`)
  await h.js(`window.dispatchEvent(new Event('blur'))`)
  await h.wait(100)
  h.expect(during && (await h.js(`!document.body.classList.contains('resizing-y')`)), 'a window blur mid-drag clears the cursor too')
  h.mouse({ type: 'mouseUp', x: p2.x, y: p2.y + 20, button: 'left', clickCount: 1 })
  await h.wait(300)

  // the list scrolls inside its height
  h.expect(await h.js(`getComputedStyle(document.querySelector(${q(runs)})).overflowY === 'auto'`), 'the runs list scrolls inside its height')
  h.expect(Math.abs((await runsH()) - (await saved())) < 2, `the list is the saved height (${await runsH()} / ${await saved()})`)

  // the smallest list: everything still usable
  await drag(divider, SHIP_MIN_TARGET(await runsH()))
  const hMin = await runsH()
  h.expect(hMin >= 56 && hMin < 60, `dragged to just above the close point it stays at the minimum (${hMin})`)
  h.expect(await h.js(`[...document.querySelectorAll(${q(`${ship} .ship-row .btn`)})].every(b => b.getBoundingClientRect().height > 0)`), "the bar's buttons are there at the minimum")
  h.expect((await shown('.rc .rc-part')) > 40, `the walkthrough part is on screen at the minimum (${await shown('.rc .rc-part')} px)`)
  await h.wait(600)
  await h.shot('1-min')

  // the largest list: the bar and the review below still usable
  await drag(divider, 2000)
  const hMax = await runsH()
  h.expect((await saved()) === 520, `dragged far down it keeps the maximum (${await saved()})`)
  h.expect(hMax >= 56 && hMax <= 520, `and on screen it takes only the room the review can spare (${hMax})`)
  h.expect(await h.js(`[...document.querySelectorAll(${q(`${ship} .ship-row .btn`)})].every(b => { const r = b.getBoundingClientRect(); return r.height > 0 && r.bottom <= window.innerHeight })`), "the bar's buttons are on screen at the maximum")
  await h.wait(600)
  await h.shot('2-max')
  const partShown = await shown('.rc .rc-part')
  const footShown = await shown('.rc-foot')
  h.expect(partShown > 40, `the walkthrough part (Looks good, the diff) is still on screen at the maximum (${partShown} px shown)`)
  h.expect(footShown >= 30, `the review's footer is fully on screen at the maximum (${footShown} px shown)`)
  // a drag up starts from the height on screen, not the stored 520 it can't reach: no stretch where nothing happens
  await drag(divider, -40)
  const hUp = await runsH()
  h.expect(hUp < hMax - 30 && hUp > hMax - 50, `dragging up 40 px from there shortens it at once (${hMax} → ${hUp})`)

  // kept across a restart, and the one height every Review tab uses
  await h.js(`window.api.settings.set({ shipRunsHeight: 200 })`)
  await h.reload()
  await openPr()
  h.expect(!(await hasRuns()), 'after a restart the list starts closed')
  await h.click(`${ship} .ship-checks`)
  h.expect(await h.until(async () => Math.abs((await runsH()) - 200) < 2, 3000), `the checks chip opens it at the saved height (${await runsH()})`)
  const before = await saved()
  await h.js(`document.querySelector(${q(divider)}).focus()`)
  h.key('Down')
  h.expect(await h.until(async () => (await saved()) === 220, 2000), `a key step is saved at once (${before} → ${await saved()})`)
  await h.reload()
  await openPr()
  await h.click(`${ship} .ship-checks`)
  h.expect(await h.until(async () => Math.abs((await runsH()) - 220) < 2, 3000), `and survives a restart (${await runsH()})`)

  // a stored height out of range is clamped
  await h.js(`window.api.settings.set({ shipRunsHeight: 5000 })`)
  await h.reload()
  await openPr()
  await h.click(`${ship} .ship-checks`)
  h.expect(await h.until(async () => Math.abs((await runsH()) - hMax) < 2, 3000), `a stored height above the maximum opens at the most there is room for (${await runsH()} / ${hMax})`)
  h.expect((await shown('.rc .rc-part')) > 40, `and the walkthrough part is still on screen (${await shown('.rc .rc-part')} px)`)

  // a closed PR: no divider, no runs list
  fs.writeFileSync(state, 'CLOSED')
  await h.click(`${ship} [aria-label="Refresh the pull request and checks"]`)
  h.expect(await h.until(() => h.js(`!(document.querySelector(${q(ship)})?.textContent ?? '').includes('Squash')`), 8000), 'the bar shows the PR closed')
  h.expect(await h.js(`!document.querySelector(${q(divider)}) && !document.querySelector(${q(runs)})`), 'a closed PR has no divider and no runs list')
  await h.wait(300)
  await h.shot('3-closed')
}

/** the drag that takes the list from `h` down to 58 px: above the close point (28), clamped up to the 56 px minimum */
function SHIP_MIN_TARGET(h) {
  return 58 - h
}

module.exports.env = { FAKE_GH_AUTHED: '1', FAKE_GH_OLD: '1' }
