// A Claude mission in a real container (#66): no loopback to the app, so its hooks and the sldev tools go through the
// mailbox in the project's .sldev/runs/hooks. The container is ubuntu:24.04 with this machine's node and the fake
// claude bind-mounted (no image to pull), the fixture at /workspace and TMPDIR on a folder the app's mapping doesn't
// know: the transcript is out of the app's reach, so the report can only come from the relay. The mission goes
// Needs you → Ready for you with its report, and sldev_status, sldev_remember and sldev_check answer from inside.
// A brief too long for the command line is written into the mailbox and read there by its container path.
// The agents offered are the container's only (#16), and usage counts the transcript read there through docker exec.
// The late-reply re-read (missions:lastReply) reads that transcript through docker exec as well (#85).
// A container user that can't write the mailbox gets no hooks and the reason, with the fix (#81).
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

    // #16: the agents offered are the container's (only the fake claude is in it), never this computer's
    const bins = ['claude', 'codex', 'cursor-agent', 'opencode', 'gemini', 'copilot']
    const inside = await h.js(`window.api.agents.installed(${JSON.stringify(bins)}, ${JSON.stringify(h.fixture)})`)
    h.expect(JSON.stringify(inside) === '["claude"]', `only the container's agents are installed (${JSON.stringify(inside)})`)

    h.key('3', ['control', 'shift'])
    await h.wait(500)
    await h.click('.btn', 'New mission')
    await h.wait(400)
    const codexOption = await h.until(() => h.js(`document.querySelector('.form select option[value=codex]')?.textContent ?? ''`).then((t) => (t.includes('not in the container') ? t : '')), 5000)
    h.expect(!!codexOption, `the form says codex isn't in the container (${codexOption})`)
    await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
    await h.setValue('.form textarea', 'Container task WSL_TOOLS WITH_USAGE')
    await h.wait(200)
    await h.click('.form .btn.primary', 'Launch')

    const pill = (want) => h.until(async () => (await pills(h))['Container task WSL_TOOLS WITH_USAGE'] === want, 30000)
    h.expect(await pill('Needs you'), 'Notification through the mailbox → Needs you')
    h.expect(await pill('Ready for you'), 'Stop through the mailbox → Ready for you')
    const mission = () => h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title === 'Container task WSL_TOOLS WITH_USAGE'))`)
    // the report is stored just after the status
    await h.until(async () => !!(await mission())?.report, 5000)
    const m = await mission()
    h.expect(m?.report?.includes('Done! I updated src/app.js:1') && m.reportFrom !== 'terminal', `the report is the agent's, read by the relay in the container (${m?.report})`)
    h.expect(m?.sessionId === 'sess-123', 'the session id came through for resume')
    h.expect(fs.existsSync(path.join(mailbox, `${m.id}.jsonl`)), "the events are in the mission's file in the main checkout's mailbox")
    h.expect(docker('top', name).includes('sleep'), 'the container is still running')

    // #16: the transcript is in the container (/out isn't mapped): usage reads it there, through docker exec
    h.expect(m?.transcriptPath?.startsWith('/out/'), `the transcript is the container's (${m?.transcriptPath})`)
    const req = (p) => JSON.stringify([{ id: 'u', agent: 'claude', cwd: h.fixture, from: m.createdAt, to: m.updatedAt, transcriptPath: p }])
    const usage = await h.js(`window.api.usage.tokens(${req(m.transcriptPath)})`)
    h.expect(usage?.u?.input === 12000 && usage.u.output === 3000 && usage.u.cacheRead === 30000, `usage counts the container transcript's tokens (${JSON.stringify(usage?.u)})`)
    const none = await h.js(`window.api.usage.tokens(${req('/out/never-written.jsonl')})`)
    h.expect(none?.u === 'unavailable', `a transcript out of reach is not available (${JSON.stringify(none?.u)})`)
    // #85: the late-reply re-read reads the container's transcript through docker exec too
    const late = await h.js(`window.api.missions.lastReply(${JSON.stringify(m.transcriptPath)}, ${JSON.stringify(h.fixture)})`)
    h.expect(late?.startsWith('Done! I updated src/app.js:1'), `the late reply is read in the container (${late})`)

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

    // #81: a container user that can't write the mailbox (the folder is the host user's, mode 755) gets no hooks, with why
    const stranger = { ...setting, user: '4242:4242' }
    await h.js(`window.api.store.set('projectTargets', ${JSON.stringify({ targets: { [h.fixture]: stranger } })})`)
    const denied = await h.js(`window.api.missions.hookInfo(${JSON.stringify(h.fixture)})`)
    h.expect(!denied?.settingsPath && /user 4242:4242 can't write \/workspace\/\.sldev\/runs\/hooks/.test(denied?.noHooks ?? '') && denied.noHooks.includes(`${st.uid}:${st.gid}`), `a user that can't write the mailbox gets no hooks, with the fix (${denied?.noHooks})`)
    await h.js(`window.api.store.set('projectTargets', ${JSON.stringify({ targets: { [h.fixture]: setting } })})`)
    const again = await h.js(`window.api.missions.hookInfo(${JSON.stringify(h.fixture)})`)
    h.expect(!!again?.settingsPath && !again.noHooks, 'and the folder\'s owner gets them again')
  } finally {
    try {
      execFileSync(real, ['rm', '-f', '-v', name], { stdio: 'ignore' })
    } catch {
      // already gone
    }
  }
}
