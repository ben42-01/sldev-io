// A project opened in a subfolder of its repository (a monorepo of tools): worktrees hold the whole repo, but the
// factory's stages and a worktree mission work in the project's folder inside them. The repo's top has a test script
// that fails, so a verify stage that ran at the worktree's top (the old bug) fails the run.
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const RECIPE = `name: Sub verify
description: Build, verify with the project's own test, PR.
setup: none
stages:
  - id: build
    agent: codex
    prompt: Build {intent}. Save notes to {out}.
  - id: verify
    needs: [build]
    run: [test]
  - id: pr
    needs: [verify]
    pr: { title: "{intent}" }
`

module.exports = async (h) => {
  const sub = path.join(h.fixture, 'packages', 'app')
  fs.mkdirSync(sub, { recursive: true })
  // the repo's top: a test that fails; the project's own: one that leaves a mark where it ran
  fs.writeFileSync(path.join(h.fixture, 'package.json'), JSON.stringify({ name: 'monorepo', scripts: { test: 'node -e "process.exit(3)"' } }, null, 2))
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ name: 'app', scripts: { test: 'node -e "require(\'fs\').writeFileSync(\'verify-ran-here\', \'1\')"' } }, null, 2))
  fs.writeFileSync(path.join(sub, '.gitignore'), 'verify-ran-here\n')
  execSync('git add -A && git commit -qm "a monorepo with an app in packages/app"', { cwd: h.fixture })
  fs.mkdirSync(path.join(sub, '.sldev', 'factory'), { recursive: true })
  fs.writeFileSync(path.join(sub, '.sldev', 'factory', 'sub.yml'), RECIPE)
  await h.openFixture({ rootFolder: sub })

  // ── a factory run ──
  await h.click('.activitybar button[title^="Factory"]')
  await h.wait(600)
  await h.click('.btn', 'New factory run')
  await h.wait(400)
  await h.setValue('.factory-form select', 'Sub verify', `e.querySelector('option')?.textContent === 'Sub verify (project)'`)
  await h.setValue('.factory-form textarea', 'Add a tray icon')
  await h.wait(200)
  await h.click('.factory-form .btn.primary', 'Start')

  const runs = () => h.js(`window.api.store.get('factoryRuns').then(s => s.runs)`)
  const ok = await h.until(async () => (await runs())[0]?.nodes.pr.status === 'approval' || (await runs())[0]?.nodes.verify.status === 'failed', 60000)
  let run = (await runs())[0]
  h.expect(ok && run.nodes.verify.status === 'done', `verify ran the project's own test and passed (verify: ${run?.nodes.verify.status})`)
  h.expect(run.worktree.sub === 'packages/app', 'the run knows the project is packages/app in its worktree')
  const home = path.join(run.worktree.path, 'packages', 'app')
  h.expect(fs.existsSync(path.join(home, 'verify-ran-here')), 'the check ran in the project folder of the worktree')
  h.expect(run.outDir.startsWith(home), 'the run files are in the project\'s .sldev in the worktree')
  h.expect(fs.existsSync(path.join(run.outDir, 'build.md')), 'the build stage wrote its output there')
  const missions = () => h.js(`window.api.store.get('missions').then(s => s.missions)`)
  const build = (await missions()).find((m) => m.factory?.node === 'build')
  h.expect(!!build && path.resolve(build.cwd) === home, `the build agent started in the project folder (${build?.cwd})`)
  await h.shot('1-run-verified')

  // ── a worktree mission ──
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await h.click('.btn', 'New mission')
  await h.wait(400)
  await h.setValue('.form select', 'codex', `e.querySelector('option[value=codex]')`)
  await h.setValue('.form textarea', 'Sub mission')
  await h.wait(200)
  await h.click('.form .btn.primary', 'Launch')
  h.expect(await h.until(async () => !!(await missions()).find((m) => m.title === 'Sub mission' && m.worktree), 10000), 'the mission got a worktree')
  const m = (await missions()).find((x) => x.title === 'Sub mission')
  h.expect(m.worktree.sub === 'packages/app' && path.resolve(m.cwd) === path.join(m.worktree.path, 'packages', 'app'), `the mission's agent starts in the project folder of its worktree (${m.cwd})`)
  // review reads the diff from the worktree's top, so the agent's file shows (and opens) at its real path
  h.expect(await h.until(() => h.js(`document.querySelector('.mission-card .stats')?.textContent.includes('1 file')`), 15000), 'the mission\'s change is counted')
  await h.shot('2-mission')
}
