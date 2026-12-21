// Docker D3, missions: what wsl-missions checks for a distro, on a project set to run in a real container
// (docker-container.cjs); container-mission covers the mailbox, long briefs and usage. A Claude mission in a worktree
// inside the mount starts in the container with the mailbox's settings and goes Needs you → Ready for you; its prompt
// names memory by container path, and its sldev tools (recall, check) answer with container paths, drafts going to the
// main checkout's. A Codex mission is tracked from its terminal. A restart resumes the Claude mission in the container
// with --resume, never sending the prompt again. A stopped container refuses a new mission with the reason and Start
// (nothing runs here instead), its card says Container stopped (not Ended), and its Start lets it go on.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { container, noHostPaths } = require('../docker-container.cjs')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-dockm-')))
// Codex's session logs: an empty folder, never the real ~/.codex
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-codex-'))

module.exports = async (h) => {
  // removed as the app exits, not before: deleting folders the app still watches kept Electron from exiting
  process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }))
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const shop = path.join(root, 'shop')
  fs.mkdirSync(path.join(shop, 'src'), { recursive: true })
  fs.mkdirSync(path.join(shop, '.sldev'), { recursive: true })
  fs.writeFileSync(path.join(shop, 'src', 'app.js'), "console.log('hi')\n")
  fs.writeFileSync(path.join(shop, '.sldev', 'memory.md'), '# Project memory\n\n- 2026-12-01: The shop builds with npm run build; the container has node. · files: src/app.js\n')
  fs.writeFileSync(path.join(shop, '.gitignore'), '.sldev/runs/\n.sldev/drafts/\n')
  git(shop, 'init', '-q', '-b', 'main')
  git(shop, 'add', '.')
  git(shop, '-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', 'commit', '-qm', 'init')
  const out = fs.mkdtempSync(path.join(root, 'container-tmp-'))
  const c = await container(h, { project: shop, hostRoot: root, label: 'missions', out })
  if (!c) return
  try {
    await missions(h, c, shop, out)
  } finally {
    c.remove()
  }
}

async function missions(h, c, shop, out) {
  const pills = () =>
    h.js(`Object.fromEntries([...document.querySelectorAll('.mission-card')].map(c => [c.querySelector('.mission-title').textContent, c.querySelector('.mission-head .spill').textContent]))`)
  const mission = (title) => h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title === ${JSON.stringify(title)}))`)
  const launch = async (agent, prompt, { worktree } = {}) => {
    await h.click('.btn', 'New mission')
    h.expect(await h.until(() => h.js(`!!document.querySelector('.form select option[value=${agent}]')`), 4000), `the New mission form offers ${agent}`)
    await h.setValue('.form select', agent, `e.querySelector('option[value=${agent}]')`)
    await h.setValue('.form textarea', prompt)
    if (worktree) h.expect(await h.until(() => h.js(`document.querySelector('.form').textContent.includes('new worktree from')`), 6000), 'the form will start it in a new worktree')
    await h.wait(300)
    await h.click('.form .btn.primary', 'Launch')
  }
  /** the docker exec line that started `bin` in the container, after the first `from` calls */
  const agentCall = (bin, from = 0) => c.calls().slice(from).find((l) => l.startsWith('exec ') && l.includes(` ${c.name} ${bin} `))

  await h.openFixture({ rootFolder: shop, sidebarWidth: 300, activeView: 'explorer', agentTools: true })
  h.expect(await h.until(async () => (await h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)).includes('Runs in container'), 8000), 'a container project')
  h.key('3', ['control', 'shift'])
  await h.wait(500)

  // ── a Claude mission in a worktree inside the mount ──
  let mark = c.calls().length
  await launch('claude', 'Claude in a container WSL_TOOLS', { worktree: true })
  const claude = (want) => h.until(async () => (await pills())['Claude in a container WSL_TOOLS'] === want, 20000)
  h.expect(await claude('Needs you'), 'claude: the permission hook → Needs you')
  h.expect(await claude('Ready for you'), 'claude: the Stop hook → Ready for you')
  const line = agentCall('claude', mark) ?? ''
  h.expect(line.includes('--settings /workspace/.sldev/runs/hooks/claude-hooks.json'), `--settings names the mailbox's settings by container path (${line.slice(0, 160)})`)
  h.expect(/ -w \/workspace\/\.sldev\/worktrees\/\S+ /.test(line), 'it runs in its worktree, inside the mount')
  const m = await h.until(async () => {
    const x = await mission('Claude in a container WSL_TOOLS')
    return x?.report ? x : null
  }, 5000)
  h.expect(!!m?.worktree && m.worktree.path.startsWith(path.join(shop, '.sldev', 'worktrees') + path.sep), `the mission's worktree is inside the mount (${m?.worktree?.path})`)
  h.expect(m?.prompt?.includes('/workspace/.sldev/memory.md'), 'the prompt names the memory file by its container path')
  h.expect(!!m?.report && m.reportFrom !== 'terminal', `the report is the agent's (${m?.report})`)
  const tools = JSON.parse(fs.readFileSync(path.join(out, 'wsl-tools.json'), 'utf8'))
  h.log('tools: ' + JSON.stringify(tools))
  h.expect(tools[0] === 'Status updated.', `sldev_status answers (${tools[0]})`)
  h.expect(tools[2].includes('/workspace/.sldev/memory.md'), `sldev_recall names files by their container paths (${tools[2].split('\n')[0]})`)
  h.expect(/^\/workspace\/\S+\/\.sldev\/drafts\/mission-wsl-check\.md: OK/.test(tools[3]), `sldev_check reads a file by its container path (${tools[3].split('\n')[0]})`)
  h.expect(tools[3].includes('reads drafts from /workspace/.sldev/drafts'), `and where drafts go: the main checkout's (${tools[3].split('\n').pop()})`)
  await h.wait(300)
  await h.shot('1-claude-mission')

  // ── Codex: tracked from its terminal ──
  mark = c.calls().length
  await launch('codex', 'Codex in a container')
  const codex = (want, ms) => h.until(async () => (await pills())['Codex in a container'] === want, ms)
  h.expect(await codex('Working', 10000), 'codex: output → Working')
  h.expect(await codex('Ready for you', 15000), 'codex: quiet → Ready for you')
  h.expect(await codex('Needs you', 15000), 'codex: its approval prompt → Needs you')
  h.expect(!!agentCall('codex', mark), 'codex runs in the container')
  h.expect(await h.until(async () => (await mission('Codex in a container'))?.reportFrom === 'terminal', 6000), 'codex: its terminal is the report')
  await h.shot('2-codex-needs-you')

  // ── restart: the Claude mission resumes in the container ──
  mark = c.calls().length
  await h.reload()
  await h.wait(1500)
  const clickAt = async (find) => {
    const box = await h.js(`(() => { const el = ${find}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    if (box) for (const type of ['mouseDown', 'mouseUp']) h.mouse({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    return !!box
  }
  h.expect(await clickAt(`[...document.querySelectorAll('.dv-tab')].find(t => t.textContent.includes('Claude in a container'))`), 'the mission panel is restored')
  await h.wait(800)
  await clickAt(`[...document.querySelectorAll('.terminal-mount')].find(e => e.offsetParent && e.getBoundingClientRect().width > 50)`)
  await h.wait(300)
  h.key('Return')
  h.expect(await h.until(() => !!agentCall('claude', mark), 10000), 'the restored mission panel starts claude again in the container')
  const resumed = agentCall('claude', mark) ?? ''
  h.expect(resumed.includes('--resume sess-123'), `it resumes the session (${resumed.slice(0, 200)})`)
  h.expect(resumed.includes('--settings /workspace/.sldev/runs/hooks/claude-hooks.json'), 'with the mailbox settings')
  h.expect(!resumed.includes('WSL_TOOLS'), 'and the prompt is not sent again')
  await h.wait(500)
  await h.shot('3-resumed')

  // ── a stopped container: a new mission waits with the reason and Start, nothing runs here ──
  c.docker('stop', '-t', '0', c.name)
  await h.reload()
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  mark = c.calls().length
  await launch('claude', 'Claude after a stop')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.terminal-blocked-strip')`), 10000), 'the mission terminal says the container is stopped')
  h.expect(!agentCall('claude', mark), 'nothing was started while it was stopped')
  await h.wait(400)
  // #87: its card says it waits on the container (not Ended) and offers the same Start
  h.expect(await h.until(async () => (await pills())['Claude after a stop'] === 'Container stopped', 5000), `the card says the container is stopped (${(await pills())['Claude after a stop']})`)
  await h.shot('4-stopped')
  h.expect(await h.click('.mission-container-start button', 'Start'), 'Start on the mission card')
  h.expect(await h.until(() => !!agentCall('claude', mark), 20000), 'once started, the mission starts claude in the container')
  h.expect(await h.until(async () => (await pills())['Claude after a stop'] === 'Ready for you', 30000), 'and it finishes')
  await h.wait(300)
  await h.shot('5-started')

  await noHostPaths(h, root, 'docker-missions')
}

module.exports.env = {
  CODEX_HOME: codexHome
}
