// Specs (docs/github-tracker.md, G2): a spec made in the Notes view lives in .sldev/specs of the project. A fake agent
// drafts it and refines it; its version comes in as sections to take in or skip, never over what the person typed. Agreed,
// it is split into three ordered issues on the fake gh, created only on the click and only as agent:proposed, each with
// its "Blocked by:" order and "Spec:" line; the spec records them. The issues come onto the board in Proposed, and the
// card a person approves starts with a brief that points at its spec section by path and line. A note can become a spec.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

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
  fs.writeFileSync(file, JSON.stringify({ labels: ['bug'], issues: [] }))
  const db = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  process.env.FAKE_GH_ISSUES = file
  process.env.FAKE_GH_LOG = log
  const specFile = path.join(h.fixture, '.sldev', 'specs', 'health-endpoint.md')
  const spec = () => (fs.existsSync(specFile) ? fs.readFileSync(specFile, 'utf8') : '')

  await h.openFixture({ rightPanelVisible: false })
  const boardMenu = async (item) => {
    await h.click('.board-head-actions .btn', 'Board')
    await h.wait(200)
    return h.click('.ctx-menu .ctx-item', item)
  }
  // link the board to the fake repository's issues first, so Split makes GitHub issues
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 3000)
  await boardMenu('Track in GitHub issues')
  await h.until(() => h.js(`!!document.querySelector('dialog[open]')`), 3000)
  await h.click('dialog[open] .btn.primary', 'Track in GitHub issues')
  h.expect(await h.until(() => db().labels.includes('agent:proposed'), 5000), 'the board is linked to the fake issues')

  // a new spec from the Notes view: a file in .sldev/specs with front matter and the suggested headings
  await h.click('.activitybar button[title^="Notes"]')
  await h.wait(500)
  h.expect(await h.js(`document.querySelector('.view-scroll').textContent.includes('No specs yet')`), 'the Notes view has a Specs section')
  await h.click('button[aria-label="New spec"]')
  await h.until(() => h.js(`!!document.querySelector('.note-new input')`), 3000)
  await h.setValue('.note-new input', 'Health endpoint')
  await h.js(`document.querySelector('.note-new input').form.requestSubmit()`)
  h.expect(await h.until(() => spec().startsWith('---\nstatus: draft\n---') && spec().includes('## Open questions'), 4000), 'the spec is a file in .sldev/specs with its status and headings')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.note-toolbar select[aria-label="Spec status"]')`), 4000), 'it opens in the note editor with the spec toolbar')
  h.expect(await h.until(() => h.js(`document.querySelector('[data-testid="spec-row"]')?.textContent.includes('Draft')`), 4000), 'and is listed with its status')
  h.expect(await h.js(`document.querySelector('.note-toolbar button[aria-label="Split into issues"]').disabled`), 'Split waits for an agreed spec')

  // Draft: the fake agent writes its version; it comes in as sections, and Take all takes them in
  await h.click('.note-toolbar button[aria-label="Draft the spec with an agent"]')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('[data-testid="spec-part"]').length >= 3`), 15000), "the agent's draft shows as sections to take in")
  const draftMissions = (await h.js(`window.api.store.get('missions')`)).missions
  h.expect(draftMissions.some((m) => m.explains?.mission === 'spec:.sldev/specs/health-endpoint.md' && m.options.print), 'Draft runs as a print-mode helper, off the boards')
  h.expect(!spec().includes('load balancer'), 'nothing is written to the spec until a part is taken in')
  await h.wait(400)
  await h.shot('1-draft-parts')
  await h.click('[data-testid="spec-parts"] .btn', 'Take all')
  h.expect(await h.until(() => spec().includes('The load balancer can tell') && spec().includes('1. The endpoint.'), 4000), 'Take all writes the sections into the spec')
  h.expect(!spec().includes('<!-- What should be true'), 'the hints it replaced are gone')

  // Refine: one section taken in, the other skipped; the person's own line typed meanwhile stays
  await h.click('.note-toolbar button[aria-label="Refine the spec with an agent"]')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('[data-testid="spec-part"]').length === 2`), 15000), 'the refinement shows two sections: a new Decisions and a changed Open questions')
  await h.click('[data-testid="spec-part"] .btn', 'Take in')
  await h.wait(300)
  await h.click('[data-testid="spec-part"] .btn.ghost', 'Skip')
  h.expect(await h.until(() => spec().includes('## Decisions') && !spec().includes('(needs you)'), 4000), 'the taken part is in, the skipped one is not')
  await h.click('.spec-parts .icon-btn[aria-label="Close the agent\'s version"]')

  // Agreed, then Split: three ordered items to edit, created as issues on the click
  await h.setValue('.note-toolbar select[aria-label="Spec status"]', 'agreed')
  h.expect(await h.until(() => /status: agreed/.test(spec()), 4000), 'the status goes into the front matter')
  await h.click('.note-toolbar button[aria-label="Split into issues"]')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('[data-testid="split-item"]').length === 3`), 15000), 'the split proposes three items')
  h.expect(db().issues.length === 0, 'nothing is created before the click')
  await h.setValue('.spec-item-title', 'Add GET /health', `e.getAttribute('aria-label') === 'Title of item 1'`)
  await h.wait(400)
  await h.shot('2-split')
  await h.click('[data-testid="spec-split"] .btn.primary', 'Create 3 issues')
  h.expect(await h.until(() => db().issues.length === 3, 8000), 'three issues are created')
  const [i1, i2, i3] = db().issues
  h.expect(db().issues.every((i) => i.labels.join() === 'agent:proposed'), `each only as agent:proposed (${db().issues.map((i) => i.labels).join(' | ')})`)
  h.expect(i1.title === 'Add GET /health', 'with the title as edited')
  h.expect(!/Blocked by/.test(i1.body) && i2.body.includes(`Blocked by: #${i1.number}`) && i3.body.includes(`Blocked by: #${i1.number}, #${i2.number}`), 'in order: the edited first one still orders the rest')
  h.expect(i1.body.endsWith('Spec: .sldev/specs/health-endpoint.md#phases') && i2.body.endsWith('Spec: .sldev/specs/health-endpoint.md#model'), 'each points at its spec section')
  h.expect(await h.until(() => spec().includes('status: building') && spec().includes(`issues: [${i1.number}, ${i2.number}, ${i3.number}]`), 4000), 'the spec records its issues and is building')
  h.expect(!fs.readFileSync(log, 'utf8').split('\n').some((l) => /^issue (create|edit) /.test(l) && /--(add-)?label agent:ready/.test(l)), 'agent:ready is never written')

  // the issues come onto the board in Proposed; approving the first starts it with a brief pointing at its section
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  const proposed = () => h.js(`[...document.querySelectorAll('.board-column[data-column="proposed"] .board-card .board-title')].map(t => t.textContent)`)
  h.expect(await h.until(async () => (await proposed()).length === 3, 10000), 'the three issues are on the board in Proposed')
  await h.js(`[...document.querySelectorAll('.board-card')].find(c => c.querySelector('.board-title')?.textContent === 'Add GET /health').querySelector('.board-card-foot .btn').click()`)
  await h.click('.board-page .chip-check input')
  const started = await h.until(async () => (await h.js(`window.api.store.get('missions')`)).missions.find((m) => m.title.includes('Add GET /health')), 20000)
  const line = String(fs.readFileSync(specFile, 'utf8').split('\n').findIndex((l) => l === '## Phases') + 1)
  h.expect(started && started.prompt.includes(`read the section "Phases" of ${specFile} (line ${line})`), `the card's brief points at the spec section by path and line (${started && started.prompt.slice(-300)})`)
  h.expect(started && !started.prompt.includes('1. The endpoint. Done when'), 'and does not paste it')
  await h.wait(500)
  await h.shot('3-board')

  // a note becomes a spec: moved into .sldev/specs, the note goes to the trash
  const note = await h.js(`window.api.notes.create(${JSON.stringify(h.fixture)}, 'Rate limits')`)
  await h.js(`window.api.notes.write(${JSON.stringify(note)}, '# Rate limits\\n\\nLimit /api/login.')`)
  // the Notes view lists again when it opens: close it if it is still showing, then open it
  if (await h.js(`!!document.querySelector('.view-filter input[placeholder="Filter notes"]')`)) await h.click('.activitybar button[title^="Notes"]')
  await h.wait(200)
  await h.click('.activitybar button[title^="Notes"]')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.note-row:not(.spec-row)')].some(r => r.textContent.includes('Rate limits'))`), 4000), 'the note is listed')
  await h.js(`[...document.querySelectorAll('.note-row')].find(r => r.textContent.includes('Rate limits') && !r.classList.contains('spec-row')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))`)
  await h.wait(200)
  await h.click('.ctx-menu .ctx-item', 'Make it a spec')
  const moved = path.join(h.fixture, '.sldev', 'specs', 'rate-limits.md')
  h.expect(await h.until(() => fs.existsSync(moved) && fs.readFileSync(moved, 'utf8').includes('Limit /api/login.'), 4000), 'Make it a spec moves the note into .sldev/specs')
  h.expect(await h.until(() => !fs.existsSync(note), 4000), 'and the note is gone')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('[data-testid="spec-row"]').length === 2`), 4000), 'both specs are listed')
  await h.wait(400)
  await h.shot('4-specs-list')
  delete process.env.FAKE_GH_ISSUES
  delete process.env.FAKE_GH_LOG
}

module.exports.env = { FAKE_GH_AUTHED: '1' }
