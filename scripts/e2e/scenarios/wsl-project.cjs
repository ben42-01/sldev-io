// A project in a WSL 2 distro (W1), through the fake wsl.exe: the fake distro `Ubuntu` is a folder under a test root,
// and the app takes <root>/<distro>/<path> as \\wsl.localhost\<distro>\<path> (SLDEV_WSL_ON_LINUX only). It opens with
// the hint, the Git view (status, a new branch, switching, fetch, pull, a worktree added and removed) runs git in the
// distro, a refresh costs at most 2 wsl.exe calls, a script, a task and a terminal run there, a restored runtime panel
// waits for Enter, the Explorer picks up a new file by polling, Clone → Where clones into the distro's home (and a
// cancelled one leaves nothing), and a folder in the WSL 1 distro `Legacy` stays local with the convert hint.
// This checks the wrapping, the path mapping and the batching, not WSL itself (the fake doesn't chroot).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wsl-'))
const log = path.join(root, 'wsl-calls.log')

module.exports = async (h) => {
  const tmp = path.dirname(h.fixture)
  const ID = ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e']
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const text = (sel) => h.js(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`)
  const hint = () => text('.project-hint')
  // the activity buttons toggle: click Explorer only when it isn't showing
  const showExplorer = async () => {
    if (!(await h.js(`!!document.querySelector('.sidebar-root')`))) await h.click('.activity-btn[aria-label="Explorer"]')
    await h.until(() => h.js(`!!document.querySelector('.sidebar-root')`), 3000)
  }

  // the project: a repo with a script, in the distro, tracking a bare remote a teammate pushes to
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  fs.mkdirSync(shop, { recursive: true })
  fs.writeFileSync(path.join(shop, 'package.json'), JSON.stringify({ name: 'shop', scripts: { where: 'echo "distro=$WSL_DISTRO_NAME" > where.txt' } }, null, 2))
  fs.writeFileSync(path.join(shop, '.gitignore'), '*.txt\n')
  git(shop, 'init', '-q', '-b', 'main')
  git(shop, 'add', '.')
  git(shop, ...ID, 'commit', '-qm', 'init')
  const remote = path.join(tmp, 'remote.git')
  const other = path.join(tmp, 'other')
  git(tmp, 'clone', '-q', '--bare', shop, remote)
  git(shop, 'remote', 'add', 'origin', remote)
  git(shop, 'fetch', '-q', 'origin')
  git(shop, 'branch', '-q', '--set-upstream-to=origin/main', 'main')
  git(tmp, 'clone', '-q', remote, other)
  fs.writeFileSync(path.join(other, 'teammate.md'), 'hi\n')
  git(other, 'add', '.')
  git(other, ...ID, 'commit', '-qm', 'teammate')
  git(other, 'push', '-q', 'origin', 'main')
  // a folder in the WSL 1 distro
  const legacy = path.join(root, 'Legacy', 'srv', 'app')
  fs.mkdirSync(legacy, { recursive: true })

  // a git that sits in "Receiving objects" while slow.txt exists, so a clone can be cancelled midway
  const wrap = path.join(tmp, 'gitwrap')
  const slow = path.join(tmp, 'slow.txt')
  fs.mkdirSync(wrap)
  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  fs.writeFileSync(
    path.join(wrap, 'git'),
    `#!/bin/sh\nif [ "$1" = clone ] && [ -f ${JSON.stringify(slow)} ]; then\n  for a; do d="$a"; done\n  mkdir -p "$d" && echo partial > "$d/partial.txt"\n  printf 'Receiving objects:  42%% (21/50)\\r' >&2\n  exec sleep 60\nfi\nexec ${JSON.stringify(realGit)} "$@"\n`,
    { mode: 0o755 }
  )
  process.env.PATH = wrap + path.delimiter + process.env.PATH

  // ── open: the hint ──
  await h.openFixture({ rootFolder: shop, sidebarWidth: 300, activeView: 'explorer' })
  h.expect(await h.until(async () => (await hint()) === 'Runs in WSL · Ubuntu', 8000), `the hint says where it runs (${await hint()})`)
  h.expect(await h.js(`!!document.querySelector(${JSON.stringify(`.tree-row[data-path="${path.join(shop, 'package.json')}"]`)})`), 'the Explorer lists its files')
  h.expect(await h.js(`/WSL distro Ubuntu/.test(document.querySelector('.project-hint')?.title ?? '')`), 'the long form is in its title')
  await h.shot('1-hint')

  // ── Explorer: a new file shows up without fs.watch (polled) ──
  fs.writeFileSync(path.join(shop, 'made-in-distro.md'), 'x\n')
  const started = Date.now()
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.tree-name')].some(e => e.textContent === 'made-in-distro.md')`), 6000, 100), 'a file made in the distro folder appears in the Explorer')
  h.expect(Date.now() - started < 3500, `within about 3 s (${Date.now() - started} ms)`)

  // ── Git view ──
  await h.click('.activity-btn[aria-label="Git"]')
  h.expect(await h.until(() => h.js(`document.querySelector('.git-branch-name')?.textContent === 'main'`), 10000), 'the Git view shows the branch')
  h.expect((await text('.git-upstream-name')) === 'origin/main', 'and its upstream')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('.git-wt-row').length === 1`), 8000), 'one worktree, the main checkout')
  h.expect(calls().some((c) => c.slice(0, 4).join(' ') === '-d Ubuntu --cd /home/ann/shop'), 'git runs in the distro, in the project folder')

  // one refresh: at most 2 wsl.exe calls, whatever the number of worktrees
  const countRefresh = async () => {
    await h.wait(1500)
    const before = calls().length
    await h.click('.sidebar-actions [aria-label="Refresh"]')
    await h.until(() => h.js(`!document.querySelector('[data-testid="git-view"] .loading, .git-view .spinner')`), 5000)
    await h.wait(1500)
    return calls().slice(before)
  }
  let refresh = await countRefresh()
  h.expect(refresh.length >= 1 && refresh.length <= 2, `a refresh makes at most 2 wsl.exe calls (${refresh.length}: ${refresh.map((c) => c.slice(5, 9).join(' ')).join(' | ')})`)

  // fetch and pull
  await h.click('.git-actions .btn', 'Fetch')
  h.expect(await h.until(() => h.js(`document.querySelector('.toast')?.textContent.includes('1 new commit to pull')`), 15000), `fetch brings the teammate's commit (${await text('.toast')})`)
  await h.click('.git-actions .btn', 'Pull')
  h.expect(await h.until(() => fs.existsSync(path.join(shop, 'teammate.md')), 15000), 'pull fast-forwards in the distro')
  await h.shot('2-git-view')

  // a new branch, created and switched to
  await h.click('[data-testid="git-new-branch"]')
  h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="git-branch-name"]')`), 3000), 'the New branch dialog opens')
  await h.setValue('[data-testid="git-branch-name"]', 'feature/wsl')
  await h.wait(300)
  const mark = calls().length
  await h.click('[data-testid="git-create-branch"]')
  h.expect(await h.until(() => h.js(`document.querySelector('.git-branch-row.current')?.dataset.branch === 'feature/wsl'`), 10000), 'the view shows the new branch, current')
  h.expect(git(shop, 'rev-parse', '--abbrev-ref', 'HEAD') === 'feature/wsl', 'git in the distro switched to it')
  h.expect(calls().slice(mark).some((c) => c.slice(0, 4).join(' ') === '-d Ubuntu --cd /home/ann/shop' && c.includes('switch') && c.includes('feature/wsl')), 'the switch ran through wsl.exe in /home/ann/shop')
  await h.click('.git-branch-row[data-branch="main"]')
  h.expect(await h.until(() => h.js(`document.querySelector('.git-branch-row.current')?.dataset.branch === 'main'`), 10000), 'switching back to main from the list')

  // a worktree, added by hand and removed
  await h.click('[aria-label="New worktree"]')
  h.expect(await h.until(() => h.js(`!!document.querySelector('dialog[open] input[name=branch]')`), 3000), 'the New worktree dialog opens')
  await h.setValue('dialog[open] input[name=branch]', 'feature/tree')
  await h.wait(300)
  const wt = path.join(root, 'Ubuntu', 'home', 'ann', '.sldev-worktrees', 'shop', 'feature-tree')
  h.expect((await text('dialog[open]')).includes(path.join('.sldev-worktrees', 'shop', 'feature-tree')), 'it says where the folder goes')
  await h.click('dialog[open] .btn.primary', 'Create worktree')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.git-wt-row')].some(r => r.dataset.path === ${JSON.stringify(wt)})`), 10000), `the worktree is listed with its host path (${wt})`)
  h.expect(fs.existsSync(path.join(wt, 'package.json')) && git(wt, 'branch', '--show-current') === 'feature/tree', 'its folder is in the distro, on the new branch')
  const add = calls().find((c) => c.includes('worktree') && c.includes('add'))
  h.expect(!!add && add.includes('/home/ann/.sldev-worktrees/shop/feature-tree'), `git got the distro path (${add?.slice(-4).join(' ')})`)
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.git-wt-row')].find(r => r.dataset.path === ${JSON.stringify(wt)})?.textContent.includes('feature/tree')`), 5000), 'with its branch')
  refresh = await countRefresh()
  h.expect(refresh.length <= 2, `with a second worktree a refresh is still at most 2 calls (${refresh.length})`)
  await h.shot('3-worktree')
  await h.js(`[...document.querySelectorAll('.git-wt-row')].find(r => r.dataset.path === ${JSON.stringify(wt)})?.querySelector('[aria-label="Remove worktree"]')?.click()`)
  h.expect(await h.until(() => h.js(`document.querySelector('dialog[open]')?.textContent.includes('Remove this worktree')`), 5000), 'remove asks first')
  await h.click('dialog[open] .btn', 'Confirm remove')
  h.expect(await h.until(() => !fs.existsSync(wt), 10000), 'the worktree folder is removed')
  const remove = calls().find((c) => c.includes('worktree') && c.includes('remove'))
  h.expect(!!remove && !remove.includes('--force') && remove.includes('/home/ann/.sldev-worktrees/shop/feature-tree'), 'removed without --force, by its distro path')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('.git-wt-row').length === 1`), 5000), 'and off the list')

  // ── a script from Runtimes, a task and a terminal run in the distro ──
  await h.click('.activity-btn[aria-label="Runtimes"]')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.rt-row .rt-name')].some(e => e.textContent === 'where')`), 10000), 'Runtimes lists the package.json script')
  await h.js(`[...document.querySelectorAll('.rt-row')].find(r => r.querySelector('.rt-name')?.textContent === 'where')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  const where = path.join(shop, 'where.txt')
  h.expect(await h.until(() => fs.existsSync(where) && fs.readFileSync(where, 'utf8').trim() === 'distro=Ubuntu', 20000), `the script ran in the distro (${fs.existsSync(where) ? fs.readFileSync(where, 'utf8').trim() : 'no output'})`)
  await h.shot('4-runtime')

  // a restored runtime panel waits for Enter: nothing runs again on reload
  await h.wait(1000)
  fs.rmSync(where)
  await h.reload()
  await h.wait(3000)
  h.expect(!fs.existsSync(where), 'a restored runtime panel does not run the script again')

  await h.js(`window.api.store.set('tasks', { tasks: [{ id: 'wsl-task', name: 'where task', scope: ${JSON.stringify(shop)}, kind: 'shell', cwd: '', command: 'echo "task=$WSL_DISTRO_NAME" > task.txt', createdAt: Date.now() }] })`)
  await h.reload()
  await h.click('.activity-btn[aria-label="Tasks"]')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('[aria-label="Run"]')].length > 0`), 8000), 'the task is listed')
  await h.click('[aria-label="Run"]')
  h.expect(await h.until(() => fs.existsSync(path.join(shop, 'task.txt')) && fs.readFileSync(path.join(shop, 'task.txt'), 'utf8').trim() === 'task=Ubuntu', 15000), 'the task ran in the distro')

  await showExplorer()
  await h.click('.sidebar-actions [aria-label="New terminal at root"]')
  await h.wait(2500)
  h.type('echo "term=$WSL_DISTRO_NAME" > term.txt\r')
  h.expect(await h.until(() => fs.existsSync(path.join(shop, 'term.txt')) && fs.readFileSync(path.join(shop, 'term.txt'), 'utf8').trim() === 'term=Ubuntu', 10000), 'a terminal at the root is a shell in the distro')

  // ── Clone into WSL ──
  const ubuntuHome = path.join(root, 'Ubuntu', 'root')
  const palette = async (q) => {
    await h.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))`)
    await h.wait(300)
    h.type(q)
    await h.wait(300)
    h.key('Return')
  }
  const openClone = async () => {
    await palette('new project')
    return h.until(() => h.js(`!!document.querySelector('.np-where select')`), 5000)
  }
  h.expect(await openClone(), 'New project → Clone has a Where choice')
  const options = await h.js(`[...document.querySelectorAll('.np-where option')].map(o => o.textContent)`)
  h.expect(options.join() === 'This computer,WSL: Ubuntu,WSL: Ubuntu-22.04', `it lists WSL 2 distros only (${options.join()})`)
  await h.setValue('.np-search', remote)
  const parentValue = () => h.js(`document.querySelector('.np-parent input').value`)
  const localParent = await parentValue()
  await h.setValue('.np-where select', 'Ubuntu')
  h.expect(await h.until(async () => (await parentValue()) === ubuntuHome, 8000), `the parent becomes the distro user's home (${await parentValue()})`)
  // back to this computer: the parent from before comes back, so the select never says this computer while cloning into WSL
  await h.setValue('.np-where select', '')
  h.expect(await h.until(async () => (await parentValue()) === localParent, 3000), `"This computer" puts the local parent back (${await parentValue()})`)
  await h.setValue('.np-where select', 'Ubuntu')
  h.expect(await h.until(async () => (await parentValue()) === ubuntuHome, 8000), 'picking the distro again sets its home again')
  h.expect(await h.until(async () => (await text('.np-name .field-hint')).includes(path.join(ubuntuHome, 'remote')), 3000), 'the hint says where it clones')
  await h.wait(400)
  await h.shot('5-clone-into-wsl')

  // cancelled midway: nothing is left
  fs.writeFileSync(slow, '')
  await h.click('.modal-footer .btn.primary', 'Clone')
  h.expect(await h.until(() => fs.existsSync(path.join(ubuntuHome, 'remote', 'partial.txt')), 8000), 'the slow clone has started in the distro')
  await h.click('.modal-footer .btn', 'Cancel clone')
  h.expect(await h.until(() => !fs.existsSync(path.join(ubuntuHome, 'remote')), 8000), 'cancelling removes the partial folder')
  fs.rmSync(slow)

  await h.click('.modal-footer .btn.primary', 'Clone')
  const cloned = path.join(ubuntuHome, 'remote')
  h.expect(await h.until(() => h.js(`!document.querySelector('.np-repos')`), 15000), 'the dialog closes when the clone is done')
  h.expect(fs.existsSync(path.join(cloned, 'package.json')), 'the repo is cloned into the distro home')
  const clone = calls().find((c) => c.includes('clone'))
  h.expect(!!clone && clone[1] === 'Ubuntu' && clone.includes('/root/remote'), `cloned by the distro's git into /root/remote (${clone?.slice(-3).join(' ')})`)
  h.expect(await h.until(async () => (await h.js(`window.api.settings.get()`)).rootFolder === cloned, 3000), 'and opens as the project')
  await showExplorer()
  h.expect(await h.until(async () => (await hint()) === 'Runs in WSL · Ubuntu', 8000), 'as a WSL project')

  // ── a WSL 1 distro: local, with the fix ──
  await h.js(`window.api.settings.set({ rootFolder: ${JSON.stringify(legacy)} })`)
  await h.reload()
  await showExplorer()
  h.expect(await h.until(async () => (await hint()).includes('wsl --set-version Legacy 2'), 8000), `a WSL 1 folder says how to convert it (${await hint()})`)
  h.expect((await hint()).startsWith('WSL 1 distro: runs on Windows'), 'and that it runs on Windows')
  await h.shot('6-wsl1-hint')

  // ── a local project: no hint ──
  await h.js(`window.api.settings.set({ rootFolder: ${JSON.stringify(h.fixture)} })`)
  await h.reload()
  await showExplorer()
  await h.wait(800)
  h.expect(!(await h.js(`!!document.querySelector('.project-hint')`)), 'a local project has no hint')
  fs.rmSync(root, { recursive: true, force: true })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log
}
