// WSL W4: a cold distro (the first start after `wsl --shutdown` or a reboot), through the fake wsl.exe's cold switch
// (FAKE_WSL_COLD: while the file exists the PATH read doesn't answer) with the drive root at `/` and the waits shortened
// (SLDEV_WSL_PATH_TIMEOUT_MS, SLDEV_WSL_COLD_START_MS). The project hint says the distro may still be starting; a Claude
// mission launched then says it is waiting for the distro, and once the distro answers it starts the distro's claude
// with the WSL hook settings and goes to Ready for you. In a second distro kept cold past the limit the mission is
// refused with the reason in the form, no worktree is made, and once warm the same Launch works without a restart.
// A decoy `claude` first on the app's PATH (a Windows install the distro would see through appendWindowsPath) fails
// if run: an agent started without the distro's own PATH would find it. The /c/ drive mapping of the app's files is
// checked in test/wslW4.test.ts (here the app's files are Linux paths).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { distro, project, git } = require('../wsl-distro.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wslc-'))
const log = path.join(root, 'wsl-calls.log')
const cold = path.join(root, 'cold')
const decoyRan = path.join(root, 'decoy-ran')

module.exports = async (h) => {
  distro(root, 'Ubuntu')
  distro(root, 'Ubuntu-22.04')
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  project(shop, {})
  const cafe = path.join(root, 'Ubuntu-22.04', 'home', 'bo', 'cafe')
  project(cafe, {})
  const decoy = path.join(root, 'windows-npm')
  fs.mkdirSync(decoy)
  fs.writeFileSync(path.join(decoy, 'claude'), `#!/bin/sh\necho "the Windows claude ran" > ${JSON.stringify(decoyRan)}\nexit 1\n`, { mode: 0o755 })
  process.env.PATH = decoy + path.delimiter + process.env.PATH

  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const agentCall = (bin, from = 0) => calls().slice(from).map((c) => c.slice(c.indexOf('sldev') + 1)).find((a) => a[0] === bin)
  const hint = () => h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)
  const pills = () =>
    h.js(`Object.fromEntries([...document.querySelectorAll('.mission-card')].map(c => [c.querySelector('.mission-title').textContent, c.querySelector('.mission-head .spill').textContent]))`)
  const launchText = () => h.js(`document.querySelector('.form .btn.primary')?.textContent ?? ''`)
  const toastText = () => h.js(`document.querySelector('.toast')?.textContent ?? ''`)
  const formError = () => h.js(`document.querySelector('.form .form-error')?.textContent ?? ''`)
  const worktrees = (dir) => git(dir, 'worktree', 'list').split('\n').filter(Boolean).length
  const openForm = async (prompt) => {
    await h.click('.btn', 'New mission')
    h.expect(await h.until(() => h.js(`!!document.querySelector('.form select option[value=claude]')`), 4000), 'the New mission form offers claude')
    await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
    await h.setValue('.form textarea', prompt)
    h.expect(await h.until(() => h.js(`document.querySelector('.form').textContent.includes('new worktree from')`), 6000), 'the form will start it in a new worktree')
    await h.wait(300)
  }

  // ── a cold distro: the hint says it may still be starting ──
  fs.writeFileSync(cold, '')
  await h.openFixture({ rootFolder: shop, sidebarWidth: 300, activeView: 'explorer' })
  h.expect(await h.until(async () => (await hint()).includes('may still be starting'), 10000), `the hint says the distro may still be starting (${await hint()})`)
  await h.wait(300)
  await h.shot('1-hint-starting')

  // ── a mission waits for it, then starts the distro's claude ──
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await openForm('Cold start check')
  let mark = calls().length
  await h.click('.form .btn.primary', 'Launch')
  h.expect(await h.until(async () => (await launchText()).includes('Waiting for Ubuntu to start…'), 8000), `Launch says it waits for the distro (${await launchText()})`)
  h.expect((await toastText()).includes('Waiting for Ubuntu to start…'), `and so does the toast (${await toastText()})`)
  h.expect(!agentCall('claude', mark), 'no agent started while the distro is cold')
  await h.shot('2-waiting-for-distro')
  fs.rmSync(cold)
  const status = (title, want, ms = 15000) => h.until(async () => (await pills())[title] === want, ms)
  h.expect(await status('Cold start check', 'Ready for you', 20000), 'once the distro answers the mission runs to Ready for you')
  const argv = agentCall('claude', mark)
  const settings = argv && argv[argv.indexOf('--settings') + 1]
  h.expect(settings === path.join(h.userData, 'claude-hooks-wsl-ubuntu.json'), `--settings names the WSL hook settings (${settings})`)
  h.expect(!(argv ?? []).some((a) => a.includes('/mnt/')), 'nothing in its argv names a guessed /mnt/ drive path')
  h.expect(!fs.existsSync(decoyRan), "the Windows claude never ran: the distro's own did")
  h.expect(!(await toastText()).includes('Waiting for'), 'the waiting toast is gone')
  h.expect(await h.until(async () => (await hint()) === 'Runs in WSL · Ubuntu', 8000), `the hint dropped its note once the distro answered (${await hint()})`)
  await h.wait(300)
  await h.shot('3-started-after-wait')

  // ── a distro that doesn't answer in time: refused, nothing made, and it works once warm ──
  process.env.SLDEV_WSL_COLD_START_MS = '4000'
  fs.writeFileSync(cold, '')
  await h.js(`window.api.settings.set({ rootFolder: ${JSON.stringify(cafe)} })`)
  await h.reload()
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await openForm('Too cold')
  mark = calls().length
  const before = worktrees(cafe)
  await h.click('.form .btn.primary', 'Launch')
  h.expect(await h.until(async () => (await formError()).includes("Ubuntu-22.04 didn't answer within 4 s"), 15000), `the form says why it didn't start (${await formError()})`)
  h.expect((await formError()).includes('Try again in a moment'), 'and what to do')
  h.expect(worktrees(cafe) === before, `no worktree was made (${worktrees(cafe)} vs ${before})`)
  h.expect(!agentCall('claude', mark), 'no agent was started')
  h.expect(!fs.existsSync(decoyRan), 'the Windows claude never ran')
  await h.wait(300)
  await h.shot('4-refused')
  fs.rmSync(cold)
  await h.click('.form .btn.primary', 'Launch')
  h.expect(await status('Too cold', 'Ready for you', 20000), 'once warm, the same Launch works without a restart')
  const again = agentCall('claude', mark)
  h.expect(!!again && again[again.indexOf('--settings') + 1] === path.join(h.userData, 'claude-hooks-wsl-ubuntu-22.04.json'), 'with that distro’s hook settings')
  h.expect(!fs.existsSync(decoyRan), 'and the Windows claude still never ran')
  await h.wait(300)
  await h.shot('5-works-after-refusal')
  // the agents' terminals may still write there
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log,
  FAKE_WSL_COLD: cold,
  FAKE_WSL_DRIVE_ROOT: '/',
  SLDEV_WSL_PATH_TIMEOUT_MS: '1500',
  SLDEV_WSL_COLD_START_MS: '30000'
}
