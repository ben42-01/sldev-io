// Docker D3, review: the Review tab on a project set to run in a real container (docker-container.cjs), mirroring
// wsl-review. A mission in a worktree inside the mount is explained part by part and asked about, the helpers' prompts
// naming their files by container path (fakebin/claude runs in the container and fails on a host path); its branch
// ships through the Ship bar with this computer's git and gh, on clicks only. A PR's Run checks checks it out with the
// host's git inside the mount (.sldev/worktrees/pr-128, a relative .git file), installs and checks in the container,
// reuses the worktree and moves it after a push; the PR Ship bar approves through the host's gh. Editors open the
// project's files here, by their host paths, and an agent task runs in the container.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { project, git } = require('../wsl-distro.cjs')
const { container, noHostPaths } = require('../docker-container.cjs')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-dockr-')))
const ghLog = path.join(root, 'gh-where.log')

module.exports = async (h) => {
  // removed as the app exits, not before: deleting folders the app still watches kept Electron from exiting
  process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }))
  const shop = path.join(root, 'shop')
  const origin = project(shop, {
    'package.json': JSON.stringify({ name: 'shop', scripts: { test: `node -e "console.error('docker=' + require('fs').existsSync('/.dockerenv')); process.exit(1)"` } }, null, 2) + '\n',
    '.npmrc': 'audit=false\nfund=false\noffline=true\n'
  })
  const out = fs.mkdtempSync(path.join(root, 'container-tmp-'))
  const c = await container(h, { project: shop, hostRoot: root, label: 'review', out })
  if (!c) return
  try {
    await review(h, c, shop, origin)
  } finally {
    c.remove()
  }
}

async function review(h, c, shop, origin) {
  const ghCalls = () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter(Boolean) : [])
  const missions = async () => (await h.js(`window.api.store.get('missions')`))?.missions ?? []
  const worktrees = path.join(shop, '.sldev', 'worktrees')

  await h.openFixture({ rootFolder: shop, rightPanelVisible: true, sidebarVisible: true })
  h.expect(await h.until(async () => (await h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)).includes('Runs in container'), 8000), 'a container project')

  // ── a mission in a worktree inside the mount: Explain the change, Ask why ──
  const wt = await h.js(`window.api.git.addWorktree(${JSON.stringify(shop)}, 'friendlier', 'main')`)
  h.expect(!!wt?.path && wt.path.startsWith(worktrees + path.sep), `the mission's worktree is inside the mount (${wt?.path})`)
  fs.writeFileSync(path.join(wt.path, 'src/app.js'), "console.log('hello there, friend')\n")
  fs.writeFileSync(path.join(wt.path, 'src/helper.js'), 'export function makeGreeterFactory(name) {\n  return () => `hi ${name}`\n}\n')
  const base = git(shop, 'rev-parse', 'HEAD')
  const now = Date.now()
  await h.js(`window.api.store.set('missions', { missions: [${JSON.stringify({
    id: 'm-dockr', title: 'Friendlier greeting', prompt: 'Make the greeting friendlier', brief: 'Make the greeting friendlier',
    root: shop, cwd: wt.path, worktree: wt, baseCommit: base, options: { agent: 'claude' }, status: 'ended', createdAt: now - 60000, updatedAt: now - 1000
  })}] })`)
  await h.reload()
  h.key('3', ['control', 'shift'])
  await h.wait(600)
  await h.js(`document.querySelector('.mission-card [aria-label="Review changes"]')?.click()`)
  h.expect(await h.until(() => h.js(`!!document.querySelector('.rc .rc-part')`), 10000), 'the Review tab opens on the walkthrough')
  await h.click('.rc-explain .btn.primary', 'Explain the change')
  const parts = () => h.js(`[...document.querySelectorAll('.rc-part-item:not(.noise) .rc-part-title')].map(t => t.textContent)`)
  h.expect(await h.until(async () => (await parts()).includes('The asked change'), 30000), `the agent's walkthrough shows (${await parts()})`)
  const walk = (await missions()).find((m) => m.explains && m.prompt.startsWith('Walkthrough:'))
  h.expect(!!walk && /as JSON to \/workspace\/\S*\.sldev\/runs\/review-\S+\/walkthrough-\S+\.json/.test(walk.prompt), `its prompt names the walkthrough file by its container path (${/as JSON to (\S+)/.exec(walk?.prompt ?? '')?.[1]})`)
  h.expect(c.execs('claude').length > 0, 'the helper ran in the container')
  await h.wait(400)
  await h.shot('1-walkthrough')

  await h.js(`[...document.querySelectorAll('.rc-part-item .rc-part-title')].find(t => t.textContent === 'A helper for later')?.click()`)
  await h.wait(300)
  await h.click('.rc-actions .btn', 'Ask why')
  await h.setValue('.rc-form input', 'Does anything call this?')
  await h.click('.rc-form .btn.primary', 'Ask')
  h.expect(await h.until(() => h.js(`document.querySelector('.rc-a')?.textContent.includes('nothing calls it') ?? false`), 30000), 'the answer shows under the part')
  const ask = (await missions()).find((m) => m.explains && m.prompt.startsWith('Question about'))
  h.expect(!!ask && /as Markdown to \/workspace\/\S*\.sldev\/runs\/review-\S+\/ask-\S+\.md/.test(ask.prompt), `its prompt names the answer file by its container path (${/as Markdown to (\S+)/.exec(ask?.prompt ?? '')?.[1]})`)
  await h.wait(300)
  await h.shot('2-ask-why')

  // ── the Ship bar: commit, push and PR, merge: this computer's git and gh, each on a click ──
  const ship = path.join(root, 'ship')
  fs.mkdirSync(ship)
  fs.writeFileSync(path.join(ship, 'pr.json'), '[]')
  process.env.FAKE_GH_SHIP = ship
  h.expect(await h.until(() => h.js(`document.querySelector('.ship .btn.primary')?.textContent.includes('Commit first') ?? false`), 10000), 'uncommitted work: commit first')
  await h.click('.ship .btn.primary', 'Commit first')
  await h.until(() => h.js(`!!document.querySelector('.diff-commit input')`), 3000)
  await h.click('.diff-commit .btn.primary', 'Commit all')
  h.expect(await h.until(() => h.js(`document.querySelector('.ship .btn.primary')?.textContent.includes('Push & open PR') ?? false`), 10000), 'committed: Push & open PR')
  h.expect(!git(origin, 'branch', '--list').includes('friendlier'), 'nothing is pushed before the click')
  await h.click('.ship .btn.primary', 'Push & open PR')
  h.expect(await h.until(() => git(origin, 'branch', '--list').includes('friendlier'), 10000), 'the click pushes the branch to origin')
  const sha = git(wt.path, 'rev-parse', 'HEAD')
  fs.writeFileSync(path.join(ship, 'pr.json'), JSON.stringify([{ number: 12, title: 'Friendlier greeting', state: 'OPEN', url: 'https://github.com/acme/shop/pull/12', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '', baseRefName: 'main', headRefOid: sha }]))
  fs.writeFileSync(path.join(ship, 'runs.json'), JSON.stringify([{ databaseId: 801, displayTitle: 'Friendlier greeting', workflowName: 'CI', status: 'completed', conclusion: 'success', headBranch: wt.branch, event: 'pull_request', createdAt: new Date().toISOString(), url: 'u', number: 9, headSha: sha }]))
  await h.click('.ship [aria-label="Refresh the pull request and checks"]')
  h.expect(await h.until(() => h.js(`document.querySelector('.ship-why.ready')?.textContent.includes('Ready to merge') ?? false`), 10000), 'the runs list read: ready to merge')
  await h.click('.ship-split .btn.primary', 'Squash & merge')
  await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Merge #12'))`), 3000)
  await h.click('dialog[open] .btn.primary', 'Merge')
  h.expect(await h.until(() => fs.existsSync(path.join(ship, 'merge.txt')), 10000), 'gh pr merge ran')
  const merged = fs.existsSync(path.join(ship, 'merge.txt')) ? fs.readFileSync(path.join(ship, 'merge.txt'), 'utf8') : ''
  h.expect(merged.includes(`--match-head-commit ${sha}`), `pinned to the reviewed commit (${merged.trim()})`)
  const shipGh = ghCalls()
  h.expect(['pr create', 'run list', 'pr merge'].every((cmd) => shipGh.some((l) => l.startsWith(`host ${cmd}`))), `push, PR, runs and merge ran gh on this computer (${shipGh.map((l) => l.split(' ').slice(0, 3).join(' ')).join('; ')})`)
  await h.wait(400)
  await h.shot('3-shipped')
  delete process.env.FAKE_GH_SHIP

  // ── a pull request: Run checks checks it out inside the mount, installs and checks in the container ──
  const fork = path.join(root, 'fork')
  git(root, 'clone', '-q', origin, fork)
  git(fork, 'checkout', '-q', '-b', 'rate-limit')
  const push = (text) => {
    fs.writeFileSync(path.join(fork, 'src/limiter.js'), text)
    git(fork, 'add', '-A')
    git(fork, 'commit', '-q', '-m', text)
    const head = git(fork, 'rev-parse', 'HEAD')
    git(fork, 'push', '-q', '--force', origin, `${head}:refs/pull/128/head`)
    process.env.FAKE_GH_PR_128_HEAD = head
    return head
  }
  const first = push('module.exports = (n) => n <= 11\n')
  const lay = {
    grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ['diff-pr-128'], activeView: 'diff-pr-128', id: '1' }, size: 1000 }], size: 700 }, width: 1000, height: 700, orientation: 'HORIZONTAL' },
    panels: { 'diff-pr-128': { id: 'diff-pr-128', contentComponent: 'diff', title: 'Review: #128', params: { target: { kind: 'pr', number: 128, root: shop } } } },
    activeGroup: '1'
  }
  await h.js(`window.api.layout.save(${JSON.stringify(lay)})`)
  await h.reload()
  h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="review-checks"]')`), 12000), 'the PR opens in a Review tab')
  const prWt = path.join(worktrees, 'pr-128')
  await h.wait(1500)
  h.expect(!fs.existsSync(prWt), 'opening it checks nothing out')
  const checks = () => h.js(`window.api.store.get('prReviews').then((f) => f?.reviews?.find((r) => r.number === 128)?.review?.checks ?? null)`)
  const runChecks = async (after) => {
    await h.js(`[...document.querySelectorAll('[data-testid="review-checks"] button')].find((b) => /Run (checks|again)/.test(b.textContent))?.click()`)
    return h.until(async () => {
      const r = await checks()
      return r?.status === 'done' && r.at > after && r
    }, 120000, 500)
  }
  const one = await runChecks(0)
  h.expect(!!one && one.path === prWt && one.head === first, `the first Run checks made the PR's worktree inside the mount (${one?.path} ${one?.head})`)
  h.expect(fs.existsSync(path.join(prWt, '.git')) && /^gitdir: \.\.\//.test(fs.readFileSync(path.join(prWt, '.git'), 'utf8')), "its .git file is relative, so the container's git finds the repository")
  const test = one?.results?.find((r) => r.name === 'test')
  h.expect(!!test && test.tail.includes('docker=true'), `the check ran in the container (${test?.tail})`)
  h.expect(!!one?.setup?.ok && c.calls().some((l) => l.startsWith('exec ') && l.includes(`-w /workspace/.sldev/worktrees/pr-128 `) && l.includes('npm install')), `its setup ran in the container (${JSON.stringify(one?.setup)})`)
  h.expect(!c.execs('git').length, 'the PR was fetched and checked out by this computer’s git, never through docker exec')
  await h.wait(400)
  await h.shot('4-pr-checks')
  const two = await runChecks(one.at)
  h.expect(!!two && two.path === prWt, `a second run at the same head reuses it (${two?.status})`)
  const second = push('module.exports = (n) => n <= 10\n')
  await h.reload()
  await h.until(() => h.js(`!!document.querySelector('[data-testid="review-checks"]')`), 12000)
  const three = await runChecks(two.at)
  h.expect(!!three && three.head === second && git(prWt, 'rev-parse', 'HEAD') === second, `after a push it moves to the new head (${three?.head})`)
  await h.reload()
  const found = await h.js(`window.api.git.findPrWorktree(${JSON.stringify(shop)}, 128)`)
  h.expect(found?.path === prWt && found.head === second, `after a reload it is found again (${JSON.stringify(found)})`)

  // ── the PR Ship bar: Approve through this computer's gh ──
  const bar = () => h.js(`document.querySelector('[data-testid="pr-ship"]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await bar()).includes('#128'), 12000), `the PR Ship bar (${await bar()})`)
  const before = ghCalls().length
  await h.click('[data-testid="pr-ship"] .btn', 'Approve')
  await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Approve #128?'))`), 3000)
  await h.click('dialog[open] .btn.primary', 'Approve')
  h.expect(await h.until(() => fs.existsSync(path.join(shop, 'review-128.json')), 10000), 'the approving review was posted')
  h.expect(ghCalls().slice(before).some((l) => l.startsWith('host api --method POST repos/{owner}/{repo}/pulls/128/reviews')), 'through this computer’s gh')
  await h.wait(300)
  await h.shot('5-pr-approved')

  // ── editors: the project's files open here, by their host paths ──
  const codeLog = path.join(process.env.SLDEV_E2E_TMP, 'code.log')
  const codeCalls = () => (fs.existsSync(codeLog) ? fs.readFileSync(codeLog, 'utf8').split('\n').filter(Boolean) : [])
  await h.js(`window.api.editors.open('vscode', ${JSON.stringify(path.join(shop, 'src', 'app.js'))}, 3)`)
  h.expect(await h.until(() => codeCalls().includes(`-g ${path.join(shop, 'src', 'app.js')}:3:1`), 5000), `code -g <host path>:3:1 (${codeCalls().pop()})`)

  // ── an agent task runs in the container ──
  await h.js(`window.api.store.set('tasks', { tasks: [{ id: 'docker-agent-task', name: 'Claude says hi', scope: ${JSON.stringify(shop)}, kind: 'agent', prompt: 'Say hi', agent: { agent: 'claude' }, createdAt: Date.now() }] })`)
  await h.js(`window.api.layout.save(null)`)
  await h.reload()
  if (!(await h.js(`!!document.querySelector('[aria-label="New task"]')`))) await h.click('.activity-btn[aria-label="Tasks"]')
  await h.wait(500)
  const mark = c.execs('claude').length
  await h.js(`document.querySelector('.rt-row')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  h.expect(await h.until(() => c.execs('claude').length > mark, 10000), 'the task runs claude in the container')
  await h.wait(800)
  await h.shot('6-agent-task')

  await noHostPaths(h, root, 'docker-review')
}

module.exports.env = {
  FAKE_GH_AUTHED: '1',
  FAKE_GH_WHERE_LOG: ghLog
}
