// Missions in a WSL 2 distro (W2), through the fake wsl.exe. The fake distros' agents (claude, codex, gemini) are on the
// distro's PATH only, set by its .bashrc that `bash -lic` reads, and opencode is on the app's PATH only, so availability
// is per target. A Claude mission on the `shop` project starts in the distro with --settings naming the WSL hook
// settings, whose hook command runs the app's executable as node with the relay; it goes Needs you → Ready for you with
// its report read from the transcript path the hooks named as a distro path. Its sldev tools answer for distro paths, a
// Codex mission is tracked from its terminal, a restart resumes the Claude mission with --resume, a project in a distro
// without interop (FAKE_WSL_INTEROP=0) gets neither hooks nor tools and says why, and Start from scratch → Where: Ubuntu
// creates the project in the distro's home. Off Windows the "exe at /mnt/c" is the host path and interop is the fake
// running it: this checks the plumbing, not WSL.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wslm-'))
const log = path.join(root, 'wsl-calls.log')

module.exports = async (h) => {
  const ID = ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e']
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const hint = () => h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)
  const fakebin = path.join(__dirname, '..', 'fakebin')
  const node = execFileSync('sh', ['-c', 'command -v node']).toString().trim()

  // each distro: its own bin folder with the agents, on the PATH its .bashrc sets (the app's PATH doesn't cross)
  const distro = (name) => {
    const bin = path.join(root, name, 'opt', 'agents', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    for (const a of ['claude', 'codex']) fs.symlinkSync(path.join(fakebin, a), path.join(bin, a))
    fs.symlinkSync(node, path.join(bin, 'node'))
    fs.writeFileSync(path.join(bin, 'distro-bot'), '#!/bin/sh\necho "fake distro bot: $*"\nsleep 30\n', { mode: 0o755 })
    const home = path.join(root, name, 'root')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    // not the dev box's PATH: what's installed there (a real gemini…) isn't in the distro
    fs.writeFileSync(path.join(home, '.bashrc'), `export PATH=${bin}:/usr/local/bin:/usr/bin:/bin\n`)
  }
  distro('Ubuntu')
  distro('Ubuntu-22.04')
  // opencode on this computer only; a custom agent, distro-bot, in the distros only
  const localBin = path.join(root, 'local-bin')
  fs.mkdirSync(localBin)
  fs.writeFileSync(path.join(localBin, 'opencode'), '#!/bin/sh\necho "fake opencode"\n', { mode: 0o755 })
  process.env.PATH = localBin + path.delimiter + process.env.PATH
  const customAgents = [{ id: 'distro-bot', name: 'Distro Bot', command: 'distro-bot {prompt}' }]

  const project = (dir) => {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.sldev'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), "console.log('hi')\n")
    fs.writeFileSync(path.join(dir, '.sldev', 'memory.md'), '# Project memory\n\n- 2026-12-01: The shop builds with npm run build; the distro has node. · files: src/app.js\n')
    fs.writeFileSync(path.join(dir, '.gitignore'), '.sldev/runs/\n.sldev/drafts/\n')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'add', '.')
    git(dir, ...ID, 'commit', '-qm', 'init')
  }
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  project(shop)

  const pills = () =>
    h.js(`Object.fromEntries([...document.querySelectorAll('.mission-card')].map(c => [c.querySelector('.mission-title').textContent, c.querySelector('.mission-head .spill').textContent]))`)
  const mission = (title) => h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title === ${JSON.stringify(title)}))`)
  const launch = async (agent, prompt, { worktree } = {}) => {
    await h.click('.btn', 'New mission')
    h.expect(await h.until(() => h.js(`!!document.querySelector('.form select option[value=${agent}]')`), 4000), `the New mission form offers ${agent}`)
    await h.setValue('.form select', agent, `e.querySelector('option[value=${agent}]')`)
    await h.setValue('.form textarea', prompt)
    // the form knows the folder is a repository only once it checked: wait for it, so the mission gets its worktree
    if (worktree) h.expect(await h.until(() => h.js(`document.querySelector('.form').textContent.includes('new worktree from')`), 6000), 'the form will start it in a new worktree')
    await h.wait(300)
    await h.click('.form .btn.primary', 'Launch')
  }
  // the wsl.exe call that started an agent: its argv after `sldev`
  const agentCall = (bin, from = 0) => calls().slice(from).map((c) => c.slice(c.indexOf('sldev') + 1)).find((a) => a[0] === bin)

  // ── open: the PATH read also says interop is on, in one call ──
  await h.openFixture({ rootFolder: shop, sidebarWidth: 300, activeView: 'explorer', agentTools: true, customAgents })
  h.expect(await h.until(async () => (await hint()) === 'Runs in WSL · Ubuntu', 8000), `a WSL project (${await hint()})`)
  const reads = calls().filter((c) => c.join(' ').includes('WSLInterop'))
  h.expect(reads.length === 1 && reads[0].includes('-lic'), `interop is read in the one PATH read (${reads.length} calls)`)
  h.expect(!calls().some((c) => c.includes('cmd.exe')), 'no extra wsl.exe call to test interop')

  // ── availability per target ──
  const bins = ['claude', 'codex', 'distro-bot', 'opencode']
  const before = calls().length
  const inDistro = await h.js(`window.api.agents.installed(${JSON.stringify(bins)}, ${JSON.stringify(shop)})`)
  h.expect(calls().length - before === 1, `one wsl.exe call checks every agent (${calls().length - before})`)
  h.expect(inDistro.join() === 'claude,codex,distro-bot', `the distro has claude, codex, distro-bot (${inDistro.join()})`)
  const here = await h.js(`window.api.agents.installed(${JSON.stringify(bins)})`)
  h.expect(here.includes('opencode') && !here.includes('distro-bot'), `this computer has opencode, not distro-bot (${here.join()})`)

  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await h.click('.btn', 'New mission')
  const option = (id) => h.js(`document.querySelector('.form select option[value=${id}]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await option('distro-bot')) === 'Distro Bot' && (await option('opencode')).includes('(not installed)'), 6000), `the form lists the distro's agents (distro-bot: ${await option('distro-bot')}, opencode: ${await option('opencode')})`)
  await h.setValue('.form select', 'opencode', `e.querySelector('option[value=opencode]')`)
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.form .hint')].some(e => e.textContent.includes("isn't installed in the WSL distro Ubuntu"))`), 3000), '"not installed" names the distro')
  await h.wait(300)
  await h.shot('1-new-mission-wsl-agents')
  await h.click('.form .btn', 'Cancel')
  await h.wait(300)

  // ── a Claude mission in the distro ──
  let mark = calls().length
  await launch('claude', 'Claude in WSL WSL_TOOLS', { worktree: true })
  const claude = (want) => h.until(async () => (await pills())['Claude in WSL WSL_TOOLS'] === want, 15000)
  h.expect(await claude('Needs you'), 'claude: the permission hook → Needs you')
  h.expect(await claude('Ready for you'), 'claude: the Stop hook → Ready for you')
  const argv = agentCall('claude', mark)
  const settings = argv && argv[argv.indexOf('--settings') + 1]
  h.expect(!!settings && settings === path.join(h.userData, 'claude-hooks-wsl-ubuntu.json'), `--settings names the WSL hook settings (${settings})`)
  const hooksFile = JSON.parse(fs.readFileSync(path.join(h.userData, 'claude-hooks-wsl-ubuntu.json'), 'utf8'))
  const cmd = hooksFile.hooks.Stop[0].hooks[0].command
  h.expect(cmd.includes('w=ELECTRON_RUN_AS_NODE:SLDEV_HOOK_PORT:SLDEV_HOOK_TOKEN:SLDEV_MISSION_ID;') && cmd.includes('ELECTRON_RUN_AS_NODE=1 WSLENV=$w ') && cmd.includes("hook-relay.cjs' Stop"), `the hook command runs the app's executable with the relay (${cmd.slice(0, 90)}…)`)
  const mcp = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers.sldev
  h.expect(mcp.env.WSLENV === 'ELECTRON_RUN_AS_NODE' && mcp.env.ELECTRON_RUN_AS_NODE === '1', 'the MCP server starts the executable with ELECTRON_RUN_AS_NODE crossing via WSLENV')
  const prompt = argv[argv.length - 1]
  h.expect(prompt.includes('/home/ann/shop/.sldev/memory.md') && !prompt.includes(root), 'the prompt names the memory file by its distro path')
  const m = await h.until(async () => {
    const x = await mission('Claude in WSL WSL_TOOLS')
    return x?.report && x?.transcriptPath ? x : null
  }, 5000)
  h.expect(m?.report === 'Done! I updated src/app.js:1 and added NOTES.md.', `the report comes from the transcript (${m?.report})`)
  h.expect(!!m?.transcriptPath && m.transcriptPath.startsWith(path.join(root, 'Ubuntu')), `the transcript path the hooks named in the distro is stored as a host path (${m?.transcriptPath})`)
  const tools = JSON.parse(fs.readFileSync(path.join(root, 'Ubuntu', 'root', '.tmp', 'wsl-tools.json'), 'utf8'))
  h.log('tools: ' + JSON.stringify(tools))
  h.expect(tools[0] === 'Status updated.', `sldev_status answers (${tools[0]})`)
  h.expect(tools[1] === 'Saved to the project memory.', `sldev_remember answers (${tools[1]})`)
  h.expect(/Learned in WSL.*files: src\/app\.js/.test(fs.readFileSync(path.join(shop, '.sldev', 'memory.md'), 'utf8')), 'the note keeps the file the agent named by its distro path, relative')
  h.expect(tools[2].includes('/home/ann/shop/.sldev/memory.md') && !tools[2].includes(root), `sldev_recall names files by their distro paths (${tools[2].split('\n')[0]})`)
  h.expect(/^\/home\/ann\/\S+\/\.sldev\/drafts\/mission-wsl-check\.md: OK/.test(tools[3]) && !tools[3].includes(root), `sldev_check reads a file by its distro path (${tools[3].split('\n')[0]})`)
  // in a worktree, it says where the app reads drafts, as the distro sees it
  h.expect(!!m?.worktree, 'the Claude mission runs in its worktree')
  h.expect(tools[3].includes('reads drafts from /home/ann/shop/.sldev/drafts'), `and where drafts go (${tools[3].split('\n').pop()})`)
  await h.click('.mission-title', 'Claude in WSL WSL_TOOLS')
  const dialog = () => h.js(`document.querySelector('dialog[open]')?.textContent ?? ''`)
  h.expect(await h.until(async () => (await dialog()).includes('its hooks report every prompt'), 3000), 'the details say its status comes from its hooks')
  await h.wait(300)
  await h.shot('2-claude-mission-wsl')
  h.key('Escape')
  await h.wait(300)

  // ── Codex: tracked from its terminal ──
  mark = calls().length
  await launch('codex', 'Codex in WSL')
  const codex = (want, ms) => h.until(async () => (await pills())['Codex in WSL'] === want, ms)
  h.expect(await codex('Working', 8000), 'codex: output → Working')
  h.expect(await codex('Ready for you', 15000), 'codex: quiet → Ready for you')
  h.expect(await codex('Needs you', 15000), 'codex: its approval prompt → Needs you')
  const cargv = agentCall('codex', mark)
  h.expect(!!cargv && cargv.some((a) => a.includes('mcp_servers.sldev')), 'codex gets the sldev MCP server too')
  h.expect(await h.until(async () => (await mission('Codex in WSL'))?.reportFrom === 'terminal', 6000), 'codex: its terminal is the report')
  await h.shot('3-codex-needs-you-wsl')

  // ── restart: the Claude mission resumes in the distro with the WSL settings ──
  mark = calls().length
  await h.reload()
  await h.wait(1500)
  // the restored panel waits for Enter: click into it and press it
  const clickAt = async (find) => {
    const box = await h.js(`(() => { const el = ${find}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    if (box) for (const type of ['mouseDown', 'mouseUp']) h.mouse({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    return !!box
  }
  h.expect(await clickAt(`[...document.querySelectorAll('.dv-tab')].find(t => t.textContent.includes('Claude in WSL'))`), 'the mission panel is restored')
  await h.wait(800)
  await clickAt(`[...document.querySelectorAll('.terminal-mount')].find(e => e.offsetParent && e.getBoundingClientRect().width > 50)`)
  await h.wait(300)
  await h.shot('3b-restored-panel')
  h.key('Return')
  h.expect(await h.until(() => !!agentCall('claude', mark), 10000), 'the restored mission panel starts claude again in the distro')
  const resumed = agentCall('claude', mark) ?? []
  h.expect(resumed.includes('--resume') && resumed[resumed.indexOf('--resume') + 1] === 'sess-123', `it resumes the session (${resumed.slice(0, 5).join(' ')})`)
  h.expect(resumed[resumed.indexOf('--settings') + 1] === settings, 'with the WSL settings path')
  h.expect(!resumed.some((a) => a.includes('WSL_TOOLS')), 'and the prompt is not sent again')

  // ── a distro without interop: no hooks, no tools, and the hint says why ──
  process.env.FAKE_WSL_INTEROP = '0'
  const cafe = path.join(root, 'Ubuntu-22.04', 'home', 'bo', 'cafe')
  project(cafe)
  await h.js(`window.api.settings.set({ rootFolder: ${JSON.stringify(cafe)} })`)
  await h.reload()
  if (!(await h.js(`!!document.querySelector('.sidebar-root')`))) await h.click('.activity-btn[aria-label="Explorer"]')
  h.expect(await h.until(async () => (await hint()).includes('interop off'), 10000), `the hint says interop is off (${await hint()})`)
  h.expect((await hint()).includes('wsl --shutdown') && (await hint()).includes('[interop] enabled=true'), 'and how to turn it on')
  await h.shot('4-interop-off-hint')
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  mark = calls().length
  await launch('claude', 'Claude without interop')
  const noInterop = (want, ms) => h.until(async () => (await pills())['Claude without interop'] === want, ms)
  h.expect(await noInterop('Working', 10000), 'claude without hooks: output → Working')
  h.expect(await noInterop('Ready for you', 15000), 'quiet → Ready for you, from the terminal')
  const nargv = agentCall('claude', mark) ?? []
  h.expect(nargv.length > 0 && !nargv.includes('--settings') && !nargv.includes('--mcp-config'), `claude starts with neither --settings nor MCP (${nargv.slice(0, 3).join(' ')})`)
  const nm = await mission('Claude without interop')
  h.expect(!!nm?.noHooks && nm.noHooks.includes('interop is off'), 'the mission records why it has no hooks')
  await h.click('.mission-title', 'Claude without interop')
  h.expect(await h.until(async () => (await dialog()).includes("doesn't report its status here: WSL interop is off in Ubuntu-22.04"), 3000), 'the details say why and how to turn it on')
  await h.wait(300)
  await h.shot('5-interop-off-details')
  h.key('Escape')
  delete process.env.FAKE_WSL_INTEROP

  // ── Start from scratch → Where: Ubuntu ──
  await h.js(`window.api.settings.set({ rootFolder: ${JSON.stringify(shop)} })`)
  await h.reload()
  await h.click('.titlebar-project')
  await h.wait(300)
  await h.click('.ctx-item', 'New project…')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.np-choices')`), 4000), 'New project opens')
  await h.click('.np-choice', 'Start from scratch')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.np-describe') && !!document.querySelector('.np-where select')`), 4000), 'Start from scratch has a Where choice')
  await h.setValue('.np-describe', 'A tiny adder library in Node.js')
  await h.setValue('.np-where select', 'Ubuntu')
  const ubuntuHome = path.join(root, 'Ubuntu', 'root')
  h.expect(await h.until(() => h.js(`document.querySelector('.np-parent input').value === ${JSON.stringify(ubuntuHome)}`), 8000), "the parent becomes the distro user's home")
  await h.setValue('.np-name input', 'adder')
  const dest = path.join(ubuntuHome, 'adder')
  h.expect(await h.until(() => h.js(`(document.querySelector('.np-name .field-hint')?.textContent ?? '').includes(${JSON.stringify(dest)})`), 3000), 'it says where it goes')
  h.expect(await h.until(() => h.js(`!document.querySelector('.modal-footer .btn.primary').disabled`), 3000), 'Create and start is enabled')
  await h.wait(400)
  await h.shot('6-scratch-where-wsl')
  mark = calls().length
  await h.click('.modal-footer .btn.primary')
  h.expect(await h.until(async () => (await h.js(`window.api.settings.get()`)).rootFolder === dest, 8000), 'the new folder in the distro opens as the project')
  h.expect(await h.until(() => !!agentCall('claude', mark), 10000), 'the New project mission starts claude')
  const started = calls().slice(mark).find((c) => c.includes('claude'))
  h.expect(!!started && started.slice(0, 4).join(' ') === '-d Ubuntu --cd /root/adder', `in the distro, in /root/adder (${started?.slice(0, 4).join(' ')})`)
  h.expect(await h.until(() => fs.existsSync(path.join(dest, 'package.json')), 15000), 'the agent set the project up there')
  fs.rmSync(root, { recursive: true, force: true })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log
}
