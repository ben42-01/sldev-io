// WSL W3, review: the Review tab on a WSL 2 project, through the fake wsl.exe and the fake distro Ubuntu. A mission in
// a distro worktree is explained part by part and asked about, with the helpers' prompts naming their files by distro
// path (fakebin/claude writes them under the distro's root, and fails on a host path); its branch ships through the
// distro's gh. A PR's Run checks checks it out in the distro, reuses the worktree on a second run and moves it after a
// push; the PR Ship bar approves through the distro's gh, and with gh gone from the distro every gh surface says so.
// Editors open WSL files in VS Code's WSL remote, and an agent task names the alias installed in the distro.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { WSLENV, distro, removeGh, project, git, calls, ran, noHostPaths } = require('../wsl-distro.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wslr-'))
const log = path.join(root, 'wsl-calls.log')
const ghLog = path.join(root, 'gh-where.log')

module.exports = async (h) => {
  const bin = distro(root, 'Ubuntu', { 'cursor-agent': '#!/bin/sh\necho "fake cursor-agent: $*"\nsleep 20\n' })
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  const origin = project(shop, {
    'package.json': JSON.stringify({ name: 'shop', scripts: { test: `node -e "console.error('distro=' + process.env.WSL_DISTRO_NAME); process.exit(1)"` } }, null, 2) + '\n',
    '.npmrc': 'audit=false\nfund=false\noffline=true\n'
  })
  const ghCalls = () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter(Boolean) : [])
  const missions = async () => (await h.js(`window.api.store.get('missions')`))?.missions ?? []

  await h.openFixture({ rootFolder: shop, rightPanelVisible: true, sidebarVisible: true })
  h.expect(await h.until(async () => (await h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)) === 'Runs in WSL · Ubuntu', 8000), 'a WSL project')

  // ── a mission in a distro worktree: Explain the change, Ask why ──
  const wt = await h.js(`window.api.git.addWorktree(${JSON.stringify(shop)}, 'friendlier', 'main')`)
  h.expect(!!wt?.path && wt.path.startsWith(path.join(root, 'Ubuntu', 'home', 'ann', '.sldev-worktrees')), `the mission's worktree is in the distro (${wt?.path})`)
  fs.writeFileSync(path.join(wt.path, 'src/app.js'), "console.log('hello there, friend')\n")
  fs.writeFileSync(path.join(wt.path, 'src/helper.js'), 'export function makeGreeterFactory(name) {\n  return () => `hi ${name}`\n}\n')
  const base = git(shop, 'rev-parse', 'HEAD')
  const now = Date.now()
  await h.js(`window.api.store.set('missions', { missions: [${JSON.stringify({
    id: 'm-wslr', title: 'Friendlier greeting', prompt: 'Make the greeting friendlier', brief: 'Make the greeting friendlier',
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
  h.expect(!!walk && /as JSON to \/home\/ann\/shop\/\.sldev\/runs\/review-\S+\/walkthrough-\S+\.json/.test(walk.prompt), `its prompt names the walkthrough file by its distro path (${/as JSON to (\S+)/.exec(walk?.prompt ?? '')?.[1]})`)
  h.expect(ran(log, 'claude').some((c) => c.slice(0, 2).join(' ') === '-d Ubuntu'), 'the helper ran in the distro')
  await h.wait(400)
  await h.shot('1-walkthrough')

  await h.js(`[...document.querySelectorAll('.rc-part-item .rc-part-title')].find(t => t.textContent === 'A helper for later')?.click()`)
  await h.wait(300)
  await h.click('.rc-actions .btn', 'Ask why')
  await h.setValue('.rc-form input', 'Does anything call this?')
  await h.click('.rc-form .btn.primary', 'Ask')
  h.expect(await h.until(() => h.js(`document.querySelector('.rc-a')?.textContent.includes('nothing calls it') ?? false`), 30000), 'the answer shows under the part')
  const ask = (await missions()).find((m) => m.explains && m.prompt.startsWith('Question about'))
  h.expect(!!ask && /as Markdown to \/home\/ann\/shop\/\.sldev\/runs\/review-\S+\/ask-\S+\.md/.test(ask.prompt), 'its prompt names the answer file by its distro path')
  await h.wait(300)
  await h.shot('2-ask-why')

  // ── the Ship bar: commit, push and PR, merge, all through the distro ──
  const ship = path.join(root, 'ship')
  fs.mkdirSync(ship)
  fs.writeFileSync(path.join(ship, 'pr.json'), '[]')
  process.env.FAKE_GH_SHIP = ship
  // from here: the project's gh calls (the setup check at the start asks this computer's gh, as it should)
  const shipFrom = ghCalls().length
  h.expect(await h.until(() => h.js(`document.querySelector('.ship .btn.primary')?.textContent.includes('Commit first') ?? false`), 10000), 'uncommitted work: commit first')
  await h.click('.ship .btn.primary', 'Commit first')
  await h.until(() => h.js(`!!document.querySelector('.diff-commit input')`), 3000)
  await h.click('.diff-commit .btn.primary', 'Commit all')
  h.expect(await h.until(() => h.js(`document.querySelector('.ship .btn.primary')?.textContent.includes('Push & open PR') ?? false`), 10000), 'committed: Push & open PR')
  await h.click('.ship .btn.primary', 'Push & open PR')
  h.expect(await h.until(() => git(origin, 'branch', '--list').includes('friendlier'), 10000), 'the branch is pushed to origin from the distro')
  const sha = git(wt.path, 'rev-parse', 'HEAD')
  fs.writeFileSync(path.join(ship, 'pr.json'), JSON.stringify([{ number: 12, title: 'Friendlier greeting', state: 'OPEN', url: 'https://github.com/acme/shop/pull/12', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '', baseRefName: 'main', headRefOid: sha }]))
  fs.writeFileSync(path.join(ship, 'runs.json'), JSON.stringify([{ databaseId: 801, displayTitle: 'Friendlier greeting', workflowName: 'CI', status: 'completed', conclusion: 'success', headBranch: wt.branch, event: 'pull_request', createdAt: new Date().toISOString(), url: 'u', number: 9, headSha: sha }]))
  await h.click('.ship [aria-label="Refresh the pull request and checks"]')
  h.expect(await h.until(() => h.js(`document.querySelector('.ship-why.ready')?.textContent.includes('Ready to merge') ?? false`), 10000), 'the runs list read through the distro: ready to merge')
  await h.click('.ship-split .btn.primary', 'Squash & merge')
  await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Merge #12'))`), 3000)
  await h.click('dialog[open] .btn.primary', 'Merge')
  h.expect(await h.until(() => fs.existsSync(path.join(ship, 'merge.txt')), 10000), 'gh pr merge ran')
  const merged = fs.existsSync(path.join(ship, 'merge.txt')) ? fs.readFileSync(path.join(ship, 'merge.txt'), 'utf8') : ''
  h.expect(merged.includes(`--match-head-commit ${sha}`), `pinned to the reviewed commit (${merged.trim()})`)
  const shipGh = ghCalls().slice(shipFrom)
  h.expect(['pr create', 'run list', 'pr merge'].every((c) => shipGh.some((l) => l.startsWith(`Ubuntu ${c}`))) && shipGh.every((l) => l.startsWith('Ubuntu ')), `push, PR, runs and merge ran gh in the distro (${shipGh.map((l) => l.split(' ').slice(0, 3).join(' ')).join('; ')})`)
  h.expect(ran(log, 'git', 'commit').length > 0 && ran(log, 'git', 'push').length > 0, 'the commit and the push ran in the distro')
  await h.wait(400)
  await h.shot('3-shipped')
  delete process.env.FAKE_GH_SHIP

  // ── a pull request: Run checks checks it out in the distro, reuses it, moves it ──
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
  const prWt = path.join(root, 'Ubuntu', 'home', 'ann', '.sldev-worktrees', 'shop', 'pr-128')
  await h.wait(1500)
  h.expect(!fs.existsSync(prWt), 'opening it checks nothing out')
  const checks = () => h.js(`window.api.store.get('prReviews').then((f) => f?.reviews?.find((r) => r.number === 128)?.review?.checks ?? null)`)
  const runChecks = async (after) => {
    await h.js(`[...document.querySelectorAll('[data-testid="review-checks"] button')].find((b) => /Run (checks|again)/.test(b.textContent))?.click()`)
    return h.until(async () => {
      const c = await checks()
      return c?.status === 'done' && c.at > after && c
    }, 120000, 500)
  }
  const one = await runChecks(0)
  h.expect(!!one && one.path === prWt && one.head === first, `the first Run checks made the PR's worktree in the distro (${one?.path} ${one?.head})`)
  const test = one?.results?.find((r) => r.name === 'test')
  h.expect(!!test && test.tail.includes('distro=Ubuntu'), `the check ran in the distro (${test?.tail})`)
  h.expect(!!one?.setup?.ok && calls(log).some((c) => c.slice(0, 2).join(' ') === '-d Ubuntu' && c.join(' ').includes('npm install')), `its setup ran in the distro (${JSON.stringify(one?.setup)})`)
  h.expect(ran(log, 'git', 'fetch').some((c) => c.join(' ').includes('+refs/pull/128/head')), 'the PR head was fetched in the distro')
  const adds = () => ran(log, 'git', 'worktree', 'add').filter((c) => c.join(' ').includes('pr-128')).length
  h.expect(adds() === 1, 'one worktree add')
  await h.wait(400)
  await h.shot('4-pr-checks')
  const two = await runChecks(one.at)
  h.expect(!!two && two.path === prWt && adds() === 1, `a second run at the same head reuses it, no "already exists" (${two?.status} ${adds()} adds)`)
  const second = push('module.exports = (n) => n <= 10\n')
  await h.reload()
  await h.until(() => h.js(`!!document.querySelector('[data-testid="review-checks"]')`), 12000)
  const three = await runChecks(two.at)
  h.expect(!!three && three.head === second && adds() === 1 && git(prWt, 'rev-parse', 'HEAD') === second, `after a push it moves to the new head (${three?.head})`)
  await h.reload()
  const found = await h.js(`window.api.git.findPrWorktree(${JSON.stringify(shop)}, 128)`)
  h.expect(found?.path === prWt && found.head === second, `after a reload it is found again (${JSON.stringify(found)})`)

  // ── the PR Ship bar: Approve through the distro's gh ──
  const bar = () => h.js(`document.querySelector('[data-testid="pr-ship"]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await bar()).includes('#128'), 12000), `the PR Ship bar (${await bar()})`)
  const before = ghCalls().length
  await h.click('[data-testid="pr-ship"] .btn', 'Approve')
  await h.until(() => h.js(`[...document.querySelectorAll('dialog[open]')].some(d => d.textContent.includes('Approve #128?'))`), 3000)
  await h.click('dialog[open] .btn.primary', 'Approve')
  h.expect(await h.until(() => fs.existsSync(path.join(shop, 'review-128.json')), 10000), 'the approving review was posted')
  h.expect(ghCalls().slice(before).some((l) => l.startsWith('Ubuntu api --method POST repos/{owner}/{repo}/pulls/128/reviews')), 'through the distro’s gh')
  h.expect(JSON.parse(fs.readFileSync(path.join(shop, 'review-128.json'), 'utf8')).event === 'APPROVE', 'it read the review file the app wrote')
  await h.wait(300)
  await h.shot('5-pr-approved')

  // ── no gh in the distro: every gh surface says so, and nothing hangs ──
  removeGh(bin)
  const missing = "The GitHub CLI (gh) isn't installed in the WSL distro Ubuntu."
  await h.reload()
  h.expect(await h.until(async () => (await bar()).includes(missing), 15000), `the PR Ship bar says gh isn't installed in the distro (${await bar()})`)
  const list = await h.js(`window.api.gh.prs(${JSON.stringify(shop)}).catch(e => ({ error: String(e) }))`)
  h.expect(String(list?.error ?? '').includes(missing), `the PR list says so too (${list?.error})`)
  const started = Date.now()
  const prShip = await h.js(`window.api.gh.prShip(${JSON.stringify(shop)}, 128)`)
  h.expect(prShip.error === missing && Date.now() - started < 10000, `quickly (${Date.now() - started} ms)`)
  const post = await h.js(`window.api.gh.postReview(${JSON.stringify(shop)}, 128, { event: 'COMMENT', body: 'hi', comments: [], commit_id: ${JSON.stringify(second)} }).then(() => 'posted', e => String(e))`)
  h.expect(post.includes(missing), `Post review says so (${post})`)
  await h.wait(300)
  await h.shot('6-no-gh')

  // ── editors: VS Code opens WSL files in its WSL remote; terminal editors get the distro path ──
  const localBin = path.join(root, 'local-bin')
  fs.mkdirSync(localBin)
  fs.writeFileSync(path.join(localBin, 'nvim'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  process.env.PATH = localBin + path.delimiter + process.env.PATH
  const editors = await h.js(`window.api.editors.list()`)
  h.expect(editors.some((e) => e.id === 'vscode') && editors.some((e) => e.id === 'nvim'), `VS Code and Neovim are detected (${editors.map((e) => e.id)})`)
  const codeLog = path.join(process.env.SLDEV_E2E_TMP, 'code.log')
  const codeCalls = () => (fs.existsSync(codeLog) ? fs.readFileSync(codeLog, 'utf8').split('\n').filter(Boolean) : [])
  await h.js(`window.api.editors.open('vscode', ${JSON.stringify(path.join(shop, 'src', 'app.js'))}, 3)`)
  h.expect(await h.until(() => codeCalls().includes('--remote wsl+Ubuntu -g /home/ann/shop/src/app.js:3:1'), 5000), `code --remote wsl+Ubuntu -g <distro path>:3:1 (${codeCalls().pop()})`)
  await h.js(`window.api.editors.open('vscode', ${JSON.stringify(path.join(h.fixture, 'src', 'app.js'))}, 3)`)
  h.expect(await h.until(() => codeCalls().includes(`-g ${path.join(h.fixture, 'src', 'app.js')}:3:1`), 5000), `a local file opens as before (${codeCalls().pop()})`)
  await h.js(`window.api.editors.diff('vscode', ${JSON.stringify(wt.path)}, ${JSON.stringify(base)}, 'src/app.js')`)
  const distroWt = wt.path.slice(path.join(root, 'Ubuntu').length)
  h.expect(await h.until(() => codeCalls().some((l) => l.startsWith(`--remote wsl+Ubuntu --diff ${distroWt}/.sldev/runs/editor-diff/`) && l.endsWith(` ${distroWt}/src/app.js`)), 5000), `the diff's both sides are distro paths (${codeCalls().pop()})`)
  const goto = await h.js(`window.api.editors.terminalGoto('nvim', ${JSON.stringify(path.join(shop, 'src', 'app.js'))}, 3)`)
  h.expect(goto === 'nvim +3 /home/ann/shop/src/app.js', `a terminal editor gets the distro path (${goto})`)
  // quoted for the distro's sh, whatever the window's shell: nothing in a repo file's name may expand there
  const nasty = await h.js(`window.api.editors.terminalGoto('nvim', ${JSON.stringify(path.join(shop, 'src', '$(touch pwned).js'))}, 3, 'cmd')`)
  h.expect(nasty === "nvim +3 '/home/ann/shop/src/$(touch pwned).js'", `a file name with $(…) stays a name (${nasty})`)

  // ── an agent task names, and runs, the alias installed in the distro ──
  await h.js(`window.api.store.set('tasks', { tasks: [{ id: 'wsl-agent-task', name: 'Cursor says hi', scope: ${JSON.stringify(shop)}, kind: 'agent', prompt: 'Say hi', agent: { agent: 'cursor' }, createdAt: Date.now() }] })`)
  await h.js(`window.api.layout.save(null)`)
  await h.reload()
  if (!(await h.js(`!!document.querySelector('[aria-label="New task"]')`))) await h.click('.activity-btn[aria-label="Tasks"]')
  await h.wait(500)
  await h.shot('7-tasks')
  h.expect(await h.until(() => h.js(`document.querySelector('.rt-row')?.title.startsWith('cursor-agent ') ?? false`), 10000), `the task shows the distro's alias (${await h.js(`document.querySelector('.rt-row')?.title`)})`)
  const mark = calls(log).length
  await h.js(`document.querySelector('.rt-row')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  h.expect(await h.until(() => calls(log).slice(mark).some((c) => c.slice(0, 2).join(' ') === '-d Ubuntu' && c.includes('cursor-agent')), 10000), 'and runs it in the distro')
  await h.wait(500)
  await h.shot('8-agent-task')

  await noHostPaths(h, root, 'wsl-review')
  fs.rmSync(root, { recursive: true, force: true })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log,
  FAKE_GH_AUTHED: '1',
  FAKE_GH_WHERE_LOG: ghLog,
  WSLENV
}
