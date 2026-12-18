// The board tracked in GitHub issues (docs/github-tracker.md, G1), on the fake gh's issue file: linking creates the
// labels and brings the agent: issues in as cards, with their order ("Blocked by:"). A label a person changes on GitHub
// moves the card; Approve on the board is the one way the app writes the ready label, never on its own. Pick-up then
// labels the issue working → review, comments the PR, and the PR's merge moves the card to Done, which frees the card
// blocked by it. A card blocked by an open issue that isn't on the board keeps waiting.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const issue = (number, title, labels, body = '') => ({ number, title, body, url: `https://github.com/acme/shop/issues/${number}`, labels, state: 'OPEN', comments: [] })

module.exports = async (h) => {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@e', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@e' }
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8' }).trim()
  const origin = path.join(path.dirname(h.fixture), 'origin.git')
  g(path.dirname(h.fixture), 'init', '-q', '--bare', '-b', 'main', origin)
  g(h.fixture, 'remote', 'add', 'origin', origin)
  g(h.fixture, 'push', '-q', '-u', 'origin', 'main')
  g(h.fixture, 'remote', 'set-head', 'origin', 'main')

  const file = path.join(path.dirname(h.fixture), 'issues.json')
  const log = path.join(path.dirname(h.fixture), 'gh.log')
  fs.writeFileSync(file, JSON.stringify({
    labels: ['bug'],
    issues: [
      issue(1, 'Add a health check', ['agent:ready']),
      issue(2, 'Show the version on the health check', ['agent:ready', 'bug'], 'Needs the endpoint.\n\nBlocked by: #1'),
      issue(3, 'Rate limit the API', ['agent:proposed']),
      issue(4, 'Move to the new router', ['agent:ready'], 'Blocked by: #9'),
      issue(5, 'Fix the README typo', ['agent:proposed']),
      issue(9, 'Decide on a router', []),
      issue(10, 'Not for agents', ['question'])
    ]
  }))
  const db = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const edit = (f) => { const d = db(); f(d); fs.writeFileSync(file, JSON.stringify(d, null, 2)) }
  const labelsOf = (n) => db().issues.find((i) => i.number === n).labels
  process.env.FAKE_GH_ISSUES = file
  process.env.FAKE_GH_LOG = log

  await h.openFixture({ rightPanelVisible: false })
  const cards = (column) => h.js(`[...document.querySelectorAll('.board-column[data-column="${column}"] .board-card .board-title')].map(t => t.textContent)`)
  const card = (title) => `[...document.querySelectorAll('.board-card')].find(c => c.querySelector('.board-title')?.textContent === ${JSON.stringify(title)})`
  const stored = async (n) => (await h.js(`window.api.store.get('board')`)).items.find((i) => i.issue?.number === n)
  const boardMenu = async (item) => {
    await h.click('.board-head-actions .btn', 'Board')
    await h.wait(200)
    return h.click('.ctx-menu .ctx-item', item)
  }

  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 3000)

  // link: the dialog says what is written and what never is
  await boardMenu('Track in GitHub issues')
  h.expect(await h.until(() => h.js(`document.querySelector('dialog[open]')?.textContent.includes('only you set it')`), 3000), 'the dialog says only the person sets agent:ready')
  await h.wait(500)
  await h.shot('1-link')
  await h.click('dialog[open] .btn.primary', 'Track in GitHub issues')
  h.expect(await h.until(() => ['agent:proposed', 'agent:ready', 'agent:working', 'agent:review', 'agent:blocked'].every((l) => db().labels.includes(l)), 5000), 'the missing labels are created')
  h.expect(await h.until(async () => (await cards('ready')).length === 3 && (await cards('proposed')).length === 2, 8000), 'the agent: issues come in: 3 in Agent ready, 2 in Proposed')
  h.expect(!(await cards('ready')).includes('Not for agents') && !(await cards('backlog')).includes('Not for agents'), 'issues without an agent: label stay off the board')
  const c1 = await h.until(() => stored(1), 3000)
  const c2 = await h.until(() => stored(2), 3000)
  h.expect(c2.blockedBy?.join() === String(c1.key) && c2.labels.join() === 'bug', `"Blocked by: #1" is the card's order, status labels aren't card labels (${JSON.stringify(c2.blockedBy)}, ${c2.labels})`)
  h.expect((await stored(4)).waitsOn?.join() === '9', '#4 waits on open issue #9, which is not on the board')
  h.expect(await h.js(`${card('Move to the new router')}.textContent.includes('Waits for issue #9')`), 'and the card says so')
  h.expect(await h.js(`document.querySelector('.board-panel .mc-head').textContent.includes('tracked in GitHub issues')`), 'the board says it is tracked')

  // Pick-up settings show the label names, renamable
  await h.click('.board-page .btn', 'at a time')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('dialog[open] .board-tracker-labels input').length === 5`), 3000), 'Pick-up settings list the five labels')
  await h.wait(500)
  await h.shot('1b-labels')
  await h.click('dialog[open] .btn.ghost', 'Cancel')

  // a person relabels #3 ready on GitHub and renames #1: the board follows, writing nothing back
  edit((d) => {
    const i3 = d.issues.find((i) => i.number === 3)
    i3.labels = ['agent:ready']
    d.issues.find((i) => i.number === 1).title = 'Add a /health endpoint'
  })
  await boardMenu('Read GitHub issues now')
  h.expect(await h.until(async () => (await cards('ready')).includes('Rate limit the API') && (await cards('ready')).includes('Add a /health endpoint'), 5000), 'a label changed on GitHub moves the card, an edited title follows')

  // Approve on the board is the person's move: the one time the app writes agent:ready
  await h.js(`${card('Fix the README typo')}.querySelector('.board-card-foot .btn').click()`)
  h.expect(await h.until(() => labelsOf(5).includes('agent:ready') && !labelsOf(5).includes('agent:proposed'), 15000), 'approving #5 labels its issue agent:ready')
  await h.wait(1000)
  const readyWrites = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('issue edit') && l.includes('--add-label agent:ready'))
  h.expect(readyWrites.length === 1 && readyWrites[0].startsWith('issue edit 5 '), `the app wrote agent:ready only for the approved card (${JSON.stringify(readyWrites)})`)
  await h.shot('2-linked')

  // pick-up: #1 starts, its issue goes working, then review with the PR commented
  await h.click('.board-page .chip-check input')
  h.expect(await h.until(() => labelsOf(1).includes('agent:working') && !labelsOf(1).includes('agent:ready'), 15000), '#1 picked up: its issue says agent:working')
  h.expect(await h.until(async () => (await cards('review')).includes('Add a /health endpoint'), 30000), '#1 finishes into Review')
  h.expect(await h.until(() => labelsOf(1).includes('agent:review') && !labelsOf(1).includes('agent:working'), 15000), 'its issue says agent:review')
  h.expect(await h.until(() => db().issues.find((i) => i.number === 1).comments.some((c) => c.includes('#21')), 15000), 'and gets one comment with the pull request')
  h.expect((await cards('ready')).includes('Show the version on the health check'), '#2 waits for #1 (and wait until Done)')
  await h.shot('3-review')

  // the PR merges: GitHub closes the issue, the card goes to Done, and #2 (no longer blocked) is picked up; #4 still waits
  const m1 = await h.js(`window.api.store.get('missions').then(s => s.missions.find(m => m.title.includes('/health endpoint')))`)
  fs.writeFileSync(path.join(h.fixture, `pr-state-${m1.worktree.branch.replace(/\//g, '-')}.txt`), 'MERGED')
  edit((d) => { d.issues.find((i) => i.number === 1).state = 'CLOSED' })
  await boardMenu('Check pull requests now')
  h.expect(await h.until(async () => (await cards('done')).includes('Add a /health endpoint'), 10000), "#1's merged PR moves it to Done")
  // the fake agent is quick: by the next tick #2 may already be in Review, and the label follows the column it is in
  h.expect(await h.until(() => labelsOf(2).some((l) => l === 'agent:working' || l === 'agent:review') && !labelsOf(2).includes('agent:ready'), 20000), `then #2 is picked up and its label moves on (${labelsOf(2)})`)
  h.expect((await cards('ready')).includes('Move to the new router'), '#4 still waits for issue #9')
  h.expect(db().issues.find((i) => i.number === 1).comments.length === 1, 'one comment, not one per poll')
  h.expect(!fs.readFileSync(log, 'utf8').split('\n').some((l) => /^issue (close|edit \d+ --(title|body))/.test(l)), 'the app never closed or edited an issue')
  await h.shot('4-next')
  delete process.env.FAKE_GH_ISSUES
  delete process.env.FAKE_GH_LOG
}

module.exports.env = { FAKE_GH_AUTHED: '1' }
