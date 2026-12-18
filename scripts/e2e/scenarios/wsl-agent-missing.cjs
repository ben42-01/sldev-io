// A WSL project whose distro has no claude, while this computer does (a Windows install): Map this project (a one-click
// start that skips the New mission form) is refused with the reason, before any terminal or mission, instead of failing
// in the agent's terminal. Settings → Agents says claude is not in Ubuntu, and where it checked. Once claude is
// installed in the distro, the same click starts it without a restart.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { distro, project } = require('../wsl-distro.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wsla-'))
const log = path.join(root, 'wsl-calls.log')

module.exports = async (h) => {
  const bin = distro(root, 'Ubuntu')
  fs.rmSync(path.join(bin, 'claude'))
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  project(shop, {})
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const agentRan = (b) => calls().some((c) => c.slice(c.indexOf('sldev') + 1)[0] === b)
  const missions = async () => (await h.js(`window.api.store.get('missions')`))?.missions ?? []
  const banner = () => h.js(`document.querySelector('.error-banner')?.textContent ?? ''`)

  // this computer's claude (the fakebin one, first on the app's PATH) is installed; the distro's isn't
  await h.openFixture({ rootFolder: shop, defaultAgent: 'claude' })
  await h.click('.right-tab[aria-label^="Project Context"]')
  await h.wait(600)
  await h.click('.btn', 'Map this project')
  h.expect(await h.until(async () => (await banner()).includes("Claude Code isn't installed in the WSL distro Ubuntu"), 10000), `Map this project is refused with the reason (${await banner()})`)
  h.expect((await banner()).includes('or pick another agent'), 'and says what to do')
  h.expect((await missions()).length === 0, 'no mission was made')
  h.expect(!agentRan('claude'), 'no claude was started in the distro')
  await h.shot('1-map-refused')

  // Settings checks the open project's distro, and says so
  await h.click('.titlebar-version')
  await h.wait(600)
  await h.js(`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent === 'Agents')?.click()`)
  await h.wait(600)
  const option = await h.js(`[...document.querySelectorAll('.panel-page.settings select option')].find(o => o.value === 'claude')?.textContent ?? ''`)
  h.expect(option.includes('(not in Ubuntu)'), `the default agent list says claude isn't in Ubuntu (${option})`)
  h.expect(await h.js(`document.querySelector('.panel-page.settings').textContent.includes('Checked in the WSL distro Ubuntu')`), 'and the agents say where they were checked')
  await h.shot('2-settings-not-in-distro')

  // installed in the distro: the same click starts it, no restart
  fs.symlinkSync(path.join(__dirname, '..', 'fakebin', 'claude'), path.join(bin, 'claude'))
  await h.click('.right-tab[aria-label^="Project Context"]')
  await h.wait(400)
  await h.click('.btn', 'Map this project')
  h.expect(await h.until(async () => (await missions()).some((m) => m.title === 'Map this project'), 10000), 'once claude is in the distro, Map this project starts')
  h.expect(await h.until(async () => agentRan('claude'), 10000), "and it runs the distro's claude")
  await h.shot('3-map-started')
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log
}
