// A Claude mission in a real container (#66): no loopback to the app, so its hooks and the sldev tools go through the
// mailbox in the project's .sldev/runs/hooks. The container is ubuntu:24.04 with this machine's node and the fake
// claude bind-mounted (no image to pull), the fixture at /workspace and TMPDIR on a folder the app's mapping doesn't
// know: the transcript is out of the app's reach, so the report can only come from the relay. The mission goes
// Needs you → Ready for you with its report, and sldev_status, sldev_remember and sldev_check answer from inside.
// A brief too long for the command line is written into the mailbox and read there by its container path.
// Needs docker and the ubuntu:24.04 image (skipped with a note otherwise); the container is removed at the end.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const pills = (h) =>
  h.js(`Object.fromEntries([...document.querySelectorAll('.mission-card')].map(c => [c.querySelector('.mission-title').textContent, c.querySelector('.mission-head .spill').textContent]))`)

module.exports = async (h) => {
  const fakebin = path.join(__dirname, '..', 'fakebin')
  const realPath = process.env.PATH.split(path.delimiter).filter((d) => path.resolve(d) !== path.resolve(fakebin))
  const find = (name) => realPath.map((d) => path.join(d, name)).find((p) => fs.existsSync(p))
  const real = find('docker')
  const node = find('node')
  try {
    if (!real) throw new Error('no docker on PATH')
    if (!node) throw new Error('no node on PATH')
    execFileSync(real, ['image', 'inspect', 'ubuntu:24.04'], { stdio: 'ignore' })
  } catch (e) {
    h.log(`SKIP container-mission: needs docker, node and the ubuntu:24.04 image (${String(e.message ?? e).split('\n')[0]})`)
    return
  }
  const bin = path.join(h.fixture, '..', 'real-docker')
  fs.mkdirSync(bin, { recursive: true })
  fs.symlinkSync(real, path.join(bin, 'docker'))
  process.env.PATH = bin + path.delimiter + process.env.PATH

  const name = `sldev-e2e-${process.pid}-mission`
  const out = fs.mkdtempSync(path.join(path.dirname(h.fixture), 'container-tmp-'))
  const docker = (...args) => execFileSync(real, args, { encoding: 'utf8' }).trim()
  const st = fs.statSync(h.fixture)
  try {
    docker('run', '-d', '--name', name, '-v', `${h.fixture}:/workspace`, '-v', `${out}:/out`, '-e', 'TMPDIR=/out',
      '-v', `${fs.realpathSync(node)}:/usr/local/bin/node:ro`, '-v', `${path.join(fakebin, 'claude')}:/usr/local/bin/claude:ro`, 'ubuntu:24.04', 'sleep', '600')
    const setting = { kind: 'docker', container: name, mounts: [{ host: h.fixture, inside: '/workspace' }], user: `${st.uid}:${st.gid}` }
    await h.js(`window.api.store.set('projectTargets', ${JSON.stringify({ targets: { [h.fixture]: setting } })})`)
    await h.openFixture({ agentTools: true })
    h.expect((await h.until(() => h.js(`document.querySelector('.project-hint[data-target="docker"]')?.textContent ?? ''`))).includes('Runs in container'), 'the project runs in the container')

    const info = await h.js(`window.api.missions.hookInfo(${JSON.stringify(h.fixture)})`)
    h.expect(info?.settingsPath === '/workspace/.sldev/runs/hooks/claude-hooks.json', `hook info names the container's settings path (${info?.settingsPath ?? info?.noHooks})`)
    h.expect(info?.mcp?.command === 'node' && info.mcp.script === '/workspace/.sldev/runs/hooks/sldev-mcp.cjs', 'and the mailbox MCP script, run with the container\'s node')
    const mailbox = path.join(h.fixture, '.sldev', 'runs', 'hooks')
    h.expect(['hook-relay.cjs', 'sldev-mcp.cjs', 'claude-hooks.json'].every((f) => fs.existsSync(path.join(mailbox, f))), 'the mailbox files are in the project')
    h.expect(!execFileSync('git', ['status', '--porcelain'], { cwd: h.fixture, encoding: 'utf8' }).includes('.sldev'), 'and git-ignored')

    h.key('3', ['control', 'shift'])
    await h.wait(500)
    await h.click('.btn', 'New mission')
    await h.wait(400)
    await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
    await h.setValue('.form textarea', 'Container task WSL_TOOLS')
    await h.wait(200)
    await h.click('.form .btn.primary', 'Launch')

    const pill = (want) => h.until(async () => (await pills(h))['Container task WSL_TOOLS'] === want, 30000)
    h.expect(await pill('Needs you'), 'Notification through the mailbox → Needs you')
    h.expect(await pill('Ready for you'), 'Stop through the mailbox → Ready for you')
    const mission = () => h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title === 'Container task WSL_TOOLS'))`)
    // the report is stored just after the status
    await h.until(async () => !!(await mission())?.report, 5000)
    const m = await mission()
    h.expect(m?.report?.includes('Done! I updated src/app.js:1') && m.reportFrom !== 'terminal', `the report is the agent's, read by the relay in the container (${m?.report})`)
    h.expect(m?.sessionId === 'sess-123', 'the session id came through for resume')
    h.expect(fs.existsSync(path.join(mailbox, `${m.id}.jsonl`)), "the events are in the mission's file in the main checkout's mailbox")
    h.expect(docker('top', name).includes('sleep'), 'the container is still running')

    // the sldev tools, answered through request files
    const replies = JSON.parse(fs.readFileSync(path.join(out, 'wsl-tools.json'), 'utf8'))
    h.expect(replies[0] === 'Status updated.', `sldev_status answers (${replies[0]})`)
    h.expect(replies[1] === 'Saved to the project memory.', `sldev_remember answers (${replies[1]})`)
    const memory = fs.readFileSync(path.join(h.fixture, '.sldev', 'memory.md'), 'utf8')
    h.expect(memory.includes('Learned in WSL') && memory.includes('src/app.js'), 'the note is in memory with the file as the project names it')
    h.expect(/passes|reads fine|ok/i.test(replies[3] ?? ''), `sldev_check reads the draft through the mount (${replies[3]})`)
    h.expect(fs.readdirSync(mailbox).every((f) => !/\.(req|res)\.json$/.test(f)), 'no request or answer left behind')
    await h.wait(500)
    await h.shot('2-ready')

    // a brief over 12,000 characters (#22) goes to a file the container can read: the mailbox, not userData
    const long = 'Long container task\n\n' + 'Read every line of this brief. '.repeat(450)
    await h.click('.btn', 'New mission')
    await h.wait(400)
    await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
    await h.setValue('.form textarea', long)
    await h.wait(200)
    await h.click('.form .btn.primary', 'Launch')
    h.expect(await h.until(async () => (await pills(h))['Long container task'] === 'Ready for you', 30000), 'the long mission starts in the container and finishes')
    const lm = await h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title === 'Long container task'))`)
    h.expect(fs.readFileSync(path.join(mailbox, `${lm.id}.brief.md`), 'utf8').includes(long.trim()), "the brief is in the mission's file in the mailbox")
    const read = fs.readFileSync(path.join(out, 'brief-read.txt'), 'utf8')
    h.expect(read.includes(long.trim()), `the agent read it through its container path (${read.slice(0, 120)})`)
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: h.fixture, encoding: 'utf8' })
    h.expect(!dirty.includes('.sldev/runs'), `and it is git-ignored (${dirty.trim()})`)
    await h.shot('3-long-brief')
  } finally {
    try {
      execFileSync(real, ['rm', '-f', '-v', name], { stdio: 'ignore' })
    } catch {
      // already gone
    }
  }
}
