// Suggested issues and "Lessons and suggestions" (docs/github-tracker.md, G3). With Build's closing step on, a fake
// Claude mission saves a lesson and suggests six issues through sldev_suggest_issue on a board linked to the fake gh:
// three land as issues with only agent:proposed and a footer naming the mission, a duplicate of an open issue and a
// second identical one are refused, and the sixth hits the cap. Nothing ever writes agent:ready. The board shows each
// suggestion with where it came from. The work came from a spec, so the agent's spec edit waits in the spec as parts to
// take in, and the spec, whose issues are all closed, offers Done. Then, unlinked and without the sldev tools, a recipe's
// lessons stage writes its JSON file: the lesson goes to memory, the new suggestion becomes a Proposed card from the
// run, and the one already on the board is refused.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const issue = (number, title, labels, state = 'OPEN') => ({ number, title, body: '', url: `https://github.com/acme/shop/issues/${number}`, labels, state, comments: [] })

const RECIPE = `name: E2E lessons
description: Build, then look back.
stages:
  - id: build
    agent: claude
    prompt: Build {intent}
  - id: lessons
    agent: claude
    lessons: true
`

module.exports = async (h) => {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@e', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@e' }
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8' }).trim()
  const specFile = path.join(h.fixture, '.sldev', 'specs', 'auth-tokens.md')
  fs.mkdirSync(path.dirname(specFile), { recursive: true })
  fs.writeFileSync(specFile, '---\nstatus: building\nissues: [5]\n---\n\n# Auth tokens\n\n## Goal\n\nEvery request carries a checked token.\n\n## Phases\n\n1. The check.\n')
  fs.mkdirSync(path.join(h.fixture, '.sldev', 'factory'), { recursive: true })
  fs.writeFileSync(path.join(h.fixture, '.sldev', 'factory', 'lessons.yml'), RECIPE)
  g(h.fixture, 'add', '-A')
  g(h.fixture, 'commit', '-qm', 'spec and recipe')
  const origin = path.join(path.dirname(h.fixture), 'origin.git')
  g(path.dirname(h.fixture), 'init', '-q', '--bare', '-b', 'main', origin)
  g(h.fixture, 'remote', 'add', 'origin', origin)
  g(h.fixture, 'push', '-q', '-u', 'origin', 'main')
  g(h.fixture, 'remote', 'set-head', 'origin', 'main')

  const file = path.join(path.dirname(h.fixture), 'issues.json')
  const log = path.join(path.dirname(h.fixture), 'gh.log')
  fs.writeFileSync(file, JSON.stringify({ labels: ['bug'], issues: [issue(1, 'Fix the flaky login test', ['bug']), issue(5, 'Check the token', [], 'CLOSED')] }))
  const db = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const replies = path.join(os.tmpdir(), 'sldev-suggest-replies.json')
  fs.rmSync(replies, { force: true })
  process.env.FAKE_GH_ISSUES = file
  process.env.FAKE_GH_LOG = log

  await h.openFixture({ rightPanelVisible: false })
  const boardMenu = async (item) => {
    await h.click('.board-head-actions .btn', 'Board')
    await h.wait(200)
    return h.click('.ctx-menu .ctx-item', item)
  }
  const openBoard = async () => {
    await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
    await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 3000)
  }
  const proposed = () => h.js(`[...document.querySelectorAll('.board-column[data-column="proposed"] .board-card')].map(c => [c.querySelector('.board-title').textContent, c.querySelector('[data-testid="board-origin"]')?.textContent ?? ''])`)

  await openBoard()
  await boardMenu('Track in GitHub issues')
  await h.until(() => h.js(`!!document.querySelector('dialog[open]')`), 3000)
  await h.click('dialog[open] .btn.primary', 'Track in GitHub issues')
  h.expect(await h.until(() => db().labels.includes('agent:proposed'), 5000), 'the board is linked to the fake issues')

  // Settings → Agents: Build missions end with Lessons and suggestions
  await h.click('.titlebar-version')
  await h.until(() => h.js(`!!document.querySelector('[data-testid="lessons-settings"]')`), 4000)
  await h.js(`[...document.querySelectorAll('[data-testid="lessons-settings"] label')].find(l => l.textContent === 'Build').querySelector('input').click()`)
  h.expect(await h.until(async () => (await h.js(`window.api.settings.get()`)).lessonsKinds?.includes('build'), 3000), 'the setting turns the step on for Build')
  await h.js(`document.querySelector('[data-testid="lessons-settings"]').scrollIntoView({ block: 'center' })`)
  await h.wait(400)
  await h.shot('1-settings')

  // a Build mission from a card of the spec: the closing lines and the tools
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await h.click('.btn', 'New mission')
  await h.wait(400)
  await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
  await h.setValue('.form textarea', 'Check the token on every request SUGGEST_MANY\n\nSpec: .sldev/specs/auth-tokens.md#goal')
  await h.wait(200)
  await h.click('.form .btn.primary', 'Launch')
  const mission = () => h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.prompt.includes('SUGGEST_MANY')))`)
  const m = await h.until(mission, 8000)
  h.expect(m && m.prompt.includes('Lessons and suggestions') && m.prompt.includes('sldev_suggest_issue') && m.prompt.includes('came from the spec'), 'the Build mission ends with the closing step, the tools and the spec it came from')
  const suggested = () => db().issues.filter((i) => i.body.includes('Suggested by claude'))
  h.expect(await h.until(() => suggested().length === 3, 20000), `three suggestions became issues (${suggested().map((i) => i.title).join(', ')})`)
  const r = await h.until(() => (fs.existsSync(replies) ? JSON.parse(fs.readFileSync(replies, 'utf8')) : null), 10000)
  h.expect(r && /issue #\d+, labelled agent:proposed/.test(r[0]), `the first is created as proposed (${r?.[0]})`)
  h.expect(r && /Issue #1 already says this/.test(r[1]), `a duplicate of an open issue is refused (${r?.[1]})`)
  h.expect(r && /already says this \("Guard against an empty token"\)/.test(r[2]), `the second identical one is refused (${r?.[2]})`)
  h.expect(r && /already made 3 suggestions/.test(r[5]), `the fourth new one hits the cap (${r?.[5]})`)
  h.expect(suggested().every((i) => i.labels.join() === 'agent:proposed'), 'each has only agent:proposed')
  const guard = suggested().find((i) => i.title === 'Guard against an empty token')
  h.expect(guard?.body.includes('during mission "Check the token on every request SUGGEST_MANY"') && guard.body.includes('<!-- sldev:suggested mission='), 'its footer names the mission')
  h.expect(suggested().find((i) => i.title === 'Cache the config file')?.body.includes('Blocked by: #1'), 'blockedBy becomes the Blocked by line')
  const readyWrites = fs.readFileSync(log, 'utf8').split('\n').filter((l) => /^issue (edit|create) /.test(l) && /--(add-)?label agent:ready/.test(l))
  h.expect(!readyWrites.length, `nothing wrote agent:ready (${JSON.stringify(readyWrites)})`)
  h.expect(await h.until(() => fs.readFileSync(path.join(h.fixture, '.sldev', 'memory.md'), 'utf8').includes('token check lives in src/auth.js'), 5000), 'the lesson is in the project memory')
  h.expect(await h.until(async () => (await mission()).suggested?.length === 3, 4000), 'the mission keeps what it suggested')

  // the board brings them into Proposed, each saying where it came from
  await openBoard()
  await boardMenu('Read GitHub issues now')
  h.expect(await h.until(async () => (await proposed()).length === 3, 8000), 'the three suggestions are cards in Proposed')
  h.expect((await proposed()).every(([, o]) => o.includes('Suggested by claude') && o.includes('Check the token on every request')), `each card says which mission suggested it (${JSON.stringify(await proposed())})`)
  h.expect((await h.js(`document.querySelectorAll('.board-column[data-column="ready"] .board-card').length`)) === 0, 'none is in Agent ready')
  await h.wait(400)
  await h.shot('2-board')

  // the spec: the agent's edit waits as parts, and its closed issues offer Done
  await h.click('.activitybar button[title^="Notes"]')
  h.expect(await h.until(() => h.js(`document.querySelector('[data-testid="spec-row"]')?.textContent.includes('edit proposed')`), 15000), 'the spec row says an edit is proposed')
  h.expect(await h.until(() => h.js(`document.querySelector('[data-testid="spec-row"]')?.textContent.includes('all finished')`), 8000), 'and that everything it was split into is finished')
  await h.shot('3-spec-row')
  await h.click('[data-testid="spec-row"]')
  h.expect(await h.until(() => h.js(`document.querySelector('[data-testid="spec-parts"]')?.textContent.includes('proposed edit, from "Check the token')`), 6000), "the agent's edit shows in the spec as parts to take in")
  h.expect(!fs.readFileSync(specFile, 'utf8').includes('checked in src/auth.js'), 'the spec is unchanged until a part is taken in')
  h.expect(await h.until(() => h.js(`!!document.querySelector('[data-testid="spec-done"]')`), 6000), 'the spec offers Mark done')
  await h.wait(400)
  await h.shot('4-spec')
  await h.click('.spec-part .btn', 'Take in')
  await h.click('[data-testid="spec-done"]')
  h.expect(await h.until(() => /status: done/.test(fs.readFileSync(specFile, 'utf8')) && fs.readFileSync(specFile, 'utf8').includes('checked in src/auth.js'), 6000), 'Mark done sets status: done, and the taken part is in the spec')

  // unlinked, without the sldev tools: a recipe's lessons stage writes its JSON file
  await openBoard()
  await boardMenu('Stop tracking GitHub issues')
  await h.wait(300)
  await h.click('.titlebar-version')
  await h.until(() => h.js(`!!document.querySelector('[data-testid="lessons-settings"]')`), 4000)
  await h.js(`[...document.querySelectorAll('.panel-page.settings label.check')].find(l => l.textContent.startsWith('Give Claude Code and Codex missions the sldev tools')).querySelector('input').click()`)
  h.expect(await h.until(async () => (await h.js(`window.api.settings.get()`)).agentTools === false, 3000), 'the sldev tools are off')
  await h.click('.activitybar button[title^="Factory"]')
  await h.wait(600)
  await h.click('.btn', 'New factory run')
  await h.wait(400)
  await h.setValue('.factory-form select', 'E2E lessons', `e.querySelector('option')?.textContent === 'E2E lessons (project)'`)
  await h.setValue('.factory-form textarea', 'the token check')
  await h.wait(200)
  await h.click('.factory-form .btn.primary', 'Start')
  const runs = () => h.js(`window.api.store.get('factoryRuns').then(s => s.runs)`)
  h.expect(await h.until(async () => (await runs())[0]?.status === 'done', 40000), 'the run with its lessons stage finishes')
  const stage = (await h.js(`window.api.store.get('missions')`)).missions.find((x) => x.factory?.node === 'lessons')
  h.expect(stage?.prompt.includes('change no project files') && stage.prompt.includes('as JSON') && !stage.prompt.includes('sldev_suggest_issue'), 'the lessons stage is told to write its JSON file')
  await openBoard()
  h.expect(await h.until(async () => (await proposed()).some(([t]) => t === 'Speed up the worktree setup'), 10000), "the stage's new suggestion is a Proposed card")
  const cards = await proposed()
  h.expect(cards.find(([t]) => t === 'Speed up the worktree setup')[1].includes('run "E2E lessons", lessons'), `it says which run and stage suggested it (${cards.find(([t]) => t === 'Speed up the worktree setup')[1]})`)
  h.expect(cards.filter(([t]) => t === 'Guard against an empty token').length === 1, 'the one already on the board is refused')
  h.expect(db().issues.filter((i) => i.body.includes('Suggested by')).length === 3, 'unlinked, nothing more goes to GitHub')
  h.expect(fs.readFileSync(path.join(h.fixture, '.sldev', 'memory.md'), 'utf8').split('token check lives in src/auth.js').length === 3, 'the stage\'s lesson is in the memory too')
  await h.wait(400)
  await h.shot('5-run-card')
  delete process.env.FAKE_GH_ISSUES
  delete process.env.FAKE_GH_LOG
}

module.exports.env = { FAKE_GH_AUTHED: '1' }
