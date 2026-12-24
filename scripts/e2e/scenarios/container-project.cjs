// A project set to run in a container (the projectTargets store), with fakebin/docker: the hint says where it runs,
// a stopped container refuses the terminal with the reason and Start (nothing runs here instead), Start starts it and
// the terminal comes up through docker exec, while git keeps running on this computer.
const fs = require('fs')
const path = require('path')

module.exports = async (h) => {
  const log = path.join(h.fixture, '..', 'docker.log')
  process.env.FAKE_DOCKER_LOG = log
  // shop-web-1 starts stopped
  fs.writeFileSync(`${log}.stopped`, 'aaaaaaaaaaaa\n')
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
  const setting = { kind: 'docker', container: 'shop-web-1', mounts: [{ host: h.fixture, inside: '/workspace' }], user: '1000:1000' }
  await h.js(`window.api.store.set('projectTargets', ${JSON.stringify({ targets: { [h.fixture]: setting } })})`)
  await h.openFixture({ activeView: 'explorer' })

  const hint = () => h.js(`document.querySelector('.project-hint[data-target="docker"]')?.textContent ?? ''`)
  h.expect((await h.until(async () => (await hint()).includes("isn't running"))) !== false, 'the hint says the container is stopped')
  h.expect(await h.js(`!!document.querySelector('.project-hint button[aria-label="Start the container shop-web-1"]')`), 'the hint offers Start')
  await h.shot('1-hint-stopped')

  h.expect(await h.click('button[aria-label="New terminal at root"]'), 'open a terminal at the root')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.terminal-blocked-strip')`)), 'the terminal says the container is stopped')
  h.expect(!/exec -i/.test(read()), 'nothing was run with docker exec while stopped')
  await h.wait(500)
  await h.shot('2-terminal-stopped')

  // git is the app's own: it stays on this computer, never through docker
  const before = read()
  const st = await h.js(`window.api.git.status(${JSON.stringify(h.fixture)}).then((s) => !!s, (e) => String(e))`)
  h.expect(st === true, `git status runs here (${st})`)
  h.expect(!read().slice(before.length).includes('git'), 'git never went through docker')

  h.expect(await h.click('.terminal-blocked-strip button', 'Start'), 'Start in the terminal')
  h.expect(await h.until(() => read().includes('start aaaaaaaaaaaa')), 'Start runs docker start with the container id')
  h.expect(await h.until(() => /exec -i -t -u 1000:1000 -w \/workspace .*shop-web-1/.test(read())), 'the terminal starts through docker exec -it in /workspace as the user')
  h.expect(await h.until(() => h.js(`!document.querySelector('.terminal-blocked-strip')`)), 'the strip goes once it started')
  h.expect((await h.until(async () => (await hint()).includes('Runs in container'))) !== false, 'the hint says it runs in the container')
  await h.wait(500)
  await h.shot('3-running')
}
