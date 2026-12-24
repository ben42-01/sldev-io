// Settings → Project → "Run in container" against real Docker on the dev box (Linux): three alpine containers, one
// mounting the fixture, one mounting another folder, one with a volume at the same place. Only the first is offered;
// picking it saves name, mapping and user and the project reports `docker`; "This computer" makes it local again.
// A terminal open before the pick keeps running here and says so with a Restart (#73), never restarted on its own.
// Needs a working `docker` (skipped with a note otherwise); the containers are removed at the end.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

module.exports = async (h) => {
  // the real docker, not fakebin's: found on PATH without the fakes, put first through a folder of its own
  const fakebin = path.join(__dirname, '..', 'fakebin')
  const realPath = process.env.PATH.split(path.delimiter).filter((d) => path.resolve(d) !== path.resolve(fakebin))
  const real = realPath.map((d) => path.join(d, 'docker')).find((p) => fs.existsSync(p))
  try {
    if (!real) throw new Error('no docker on PATH')
    execFileSync(real, ['image', 'inspect', 'alpine:latest'], { stdio: 'ignore' })
  } catch (e) {
    h.log(`SKIP container-picker: needs docker and the alpine image (${String(e.message ?? e).split('\n')[0]})`)
    return
  }
  const bin = path.join(h.fixture, '..', 'real-docker')
  fs.mkdirSync(bin, { recursive: true })
  fs.symlinkSync(real, path.join(bin, 'docker'))
  process.env.PATH = bin + path.delimiter + process.env.PATH

  const tag = `sldev-e2e-${process.pid}`
  const names = { pick: `${tag}-dev`, other: `${tag}-other`, vol: `${tag}-vol` }
  const elsewhere = fs.mkdtempSync(path.join(path.dirname(h.fixture), 'elsewhere-'))
  const docker = (...args) => execFileSync(real, args, { encoding: 'utf8' }).trim()
  try {
    docker('run', '-d', '--name', names.pick, '-v', `${h.fixture}:/workspace`, 'alpine:latest', 'sleep', '600')
    docker('run', '-d', '--name', names.other, '-v', `${elsewhere}:/workspace`, 'alpine:latest', 'sleep', '600')
    docker('run', '-d', '--name', names.vol, '--mount', `type=volume,dst=/workspace`, 'alpine:latest', 'sleep', '600')

    await h.openFixture({ activeView: 'explorer' })
    await h.js(`window.api.store.set('projectTargets', { targets: {} })`)
    const target = () => h.js(`window.api.project.target(${JSON.stringify(h.fixture)})`)
    h.expect((await target()).kind === 'local', 'the fixture starts as a local project')
    h.expect(await h.click('button[aria-label="New terminal at root"]'), 'open a terminal at the root before picking')
    h.expect(await h.until(() => h.js(`!!document.querySelector('.terminal-panel .xterm')`)), 'the terminal opens')
    await h.wait(800)

    // Settings (the version button opens them at About); the Project section is first
    h.expect(await h.click('.titlebar-version'), 'open Settings')
    h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="container-picker"] select')`)), 'Settings → Project shows Run in container')
    const options = () => h.js(`[...document.querySelectorAll('[data-testid="container-picker"] option')].map((o) => o.value)`)
    h.expect(await h.until(async () => (await options()).includes(names.pick), 15000), 'the container mounting the folder is offered')
    const offered = await options()
    h.expect(!offered.includes(names.other), 'a container mounting another folder is not offered')
    h.expect(!offered.includes(names.vol), 'a container with a volume at the same place is not offered')
    h.expect(offered[0] === '', 'This computer comes first')
    await h.js(`document.getElementById('settings-project')?.scrollIntoView({ block: 'start' })`)
    await h.wait(500)
    await h.shot('1-picker-local')

    h.expect(await h.setValue('[data-testid="container-picker"] select', names.pick), 'pick the container')
    h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="container-mapping"]')`)), 'the mapping shows under the field')
    const saved = (await h.js(`window.api.store.get('projectTargets')`)).targets[h.fixture]
    const st = fs.statSync(h.fixture)
    h.expect(saved?.container === names.pick, `the setting names the container (${JSON.stringify(saved)})`)
    h.expect(JSON.stringify(saved?.mounts) === JSON.stringify([{ host: h.fixture, inside: '/workspace' }]), 'the setting maps the folder to /workspace')
    h.expect(saved?.user === `${st.uid}:${st.gid}`, `no user in the image: the folder owner's uid:gid (${saved?.user})`)
    const t = await target()
    h.expect(t.kind === 'docker' && t.container === names.pick && t.running === true, `project:target reports docker (${JSON.stringify(t)})`)
    const mapping = await h.js(`document.querySelector('[data-testid="container-mapping"]').textContent`)
    h.expect(mapping.includes('/workspace') && mapping.includes(`${st.uid}:${st.gid}`), 'the hint shows the mapping and the user')
    h.expect((await h.until(() => h.js(`document.querySelector('.project-hint[data-target="docker"]')?.textContent ?? ''`))).includes('Runs in container'), 'the Explorer hint says it runs in the container')
    await h.wait(500)
    await h.shot('2-picked')

    // the terminal opened before the pick: still on this computer, marked, not restarted
    const before = docker('top', names.pick).split('\n').length
    const strip = () => h.js(`document.querySelector('[data-testid="terminal-moved"]')?.textContent ?? ''`)
    const showTerminal = () => h.js(`[...document.querySelectorAll('.dv-tab')].find((t) => !/settings/i.test(t.textContent))?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`)
    await showTerminal()
    const text = await h.until(async () => (await strip()) || false)
    h.expect(String(text).includes('Started on this computer') && String(text).includes(`now runs in the container ${names.pick}`), `the open terminal says where it started (${text})`)
    h.expect(docker('top', names.pick).split('\n').length === before, 'nothing was started in the container without a click')
    await h.wait(500)
    await h.shot('2b-terminal-moved')
    h.expect(await h.click('[data-testid="terminal-moved"] button', 'Restart'), 'Restart the terminal')
    h.expect(await h.until(() => h.js(`!document.querySelector('[data-testid="terminal-moved"]')`)), 'the strip goes once it runs in the container')
    h.expect(await h.until(() => docker('top', names.pick).split('\n').length > before, 15000), 'the restarted shell runs in the container')
    await h.wait(500)
    await h.shot('2c-terminal-restarted')
    h.expect(await h.click('.titlebar-version'), 'back to Settings')
    await h.wait(500)

    const pwd = await h.js(`window.api.project.ready(${JSON.stringify(h.fixture)}).then(() => 'ok', (e) => String(e))`)
    h.expect(pwd === 'ok', `the container counts as ready (${pwd})`)

    h.expect(await h.setValue('[data-testid="container-picker"] select', ''), 'choose This computer')
    h.expect(await h.until(async () => (await target()).kind === 'local'), 'project:target is local again')
    h.expect(!(await h.js(`window.api.store.get('projectTargets')`)).targets[h.fixture], 'the setting is gone')
    h.expect(await h.until(() => h.js(`!document.querySelector('.project-hint[data-target="docker"]')`)), 'the Explorer hint is gone')
    await showTerminal()
    const back = await h.until(async () => (await strip()) || false)
    h.expect(String(back).includes(`Started in the container ${names.pick}`) && String(back).includes('now runs on this computer'), `the restarted terminal says it runs in the container (${back})`)
    await h.wait(500)
    await h.shot('3-local-again')
  } finally {
    for (const n of Object.values(names)) {
      try {
        execFileSync(real, ['rm', '-f', '-v', n], { stdio: 'ignore' })
      } catch {
        // already gone
      }
    }
  }
}
