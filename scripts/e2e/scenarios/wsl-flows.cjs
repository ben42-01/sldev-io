// WSL W3, flows: what is built on missions, on a WSL 2 project, through the fake wsl.exe and the fake distro Ubuntu.
// Write stories without the sldev tools names its stories file by distro path; Board pick-up starts a card in a
// worktree branched from origin's main as fetched in the distro, and its merged PR (asked through the distro's gh) moves
// it to Done; a retro writes its lessons file by distro path. A two-stage recipe's agent writes {out} by distro path and
// its run stage runs in the distro; an eval's attempt, check and judge work in the distro; a repeat commits each pass
// there; a Lead's workers are branched from its branch in the distro and merged there. fakebin/claude and codex fail
// on a host path in a prompt, so every step that names a file proves it is the distro's.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { WSLENV, distro, project, git, ran, noHostPaths } = require('../wsl-distro.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-wslf-'))
const log = path.join(root, 'wsl-calls.log')
const ghLog = path.join(root, 'gh-where.log')
// Codex's session logs: an empty folder, never the real ~/.codex
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-codex-'))

const RECIPE = `name: WSL two
description: Two agent stages, then a check.
stages:
  - id: plan
    agent: claude
    prompt: Plan {intent}. Save it to {out}.
  - id: notes
    needs: [plan]
    agent: claude
    prompt: Read {plan.out}. Save notes to {out}.
  - id: check
    needs: [notes]
    run: echo "where=$WSL_DISTRO_NAME" > where.txt
`
const EVAL = `name: Leave a note
brief: Write down what you change in CHANGES.md.
timeout: 2
checks:
  - run: node -e "if (process.env.WSL_DISTRO_NAME !== 'Ubuntu') process.exit(1); require('fs').statSync('CHANGES.md')"
  - judge: The change is small and focused.
`

module.exports = async (h) => {
  distro(root, 'Ubuntu')
  const shop = path.join(root, 'Ubuntu', 'home', 'ann', 'shop')
  const origin = project(shop, {
    '.sldev/factory/wsl.yml': RECIPE,
    '.sldev/evals/note.yml': EVAL,
    '.sldev/agents/qa.md': '---\nname: QA\ndescription: Tries the change like a user\nagent: codex\n---\nYou are QA: you try the change like a user would.\n'
  })
  // origin moves on after the clone: a card must start from what the fetch brings, not the local main
  const other = path.join(root, 'other')
  git(root, 'clone', '-q', origin, other)
  fs.writeFileSync(path.join(other, 'README.md'), '# shop\n')
  git(other, 'add', '-A')
  git(other, 'commit', '-qm', 'readme')
  git(other, 'push', '-q', 'origin', 'main')
  const fetched = git(origin, 'rev-parse', 'main')
  const store = (k) => h.js(`window.api.store.get('${k}')`)
  const missions = async () => (await store('missions'))?.missions ?? []
  const inDistro = (p) => !!p && p.startsWith(path.join(root, 'Ubuntu') + path.sep)

  await h.openFixture({ rootFolder: shop, rightPanelVisible: false, agentTools: false })
  h.expect(await h.until(async () => (await h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)) === 'Runs in WSL · Ubuntu', 8000), 'a WSL project')

  // ── Write stories without the sldev tools: a stories file, named by its distro path ──
  const cards = (column) => h.js(`[...document.querySelectorAll('.board-column[data-column="${column}"] .board-card .board-title')].map(t => t.textContent)`)
  const card = (title) => `[...document.querySelectorAll('.board-card')].find(c => c.querySelector('.board-title')?.textContent === ${JSON.stringify(title)})`
  const menuOf = async (title, item) => {
    await h.js(`${card(title)}.querySelector('.icon-btn[aria-label="More"]').click()`)
    await h.wait(200)
    await h.click('.ctx-menu .ctx-item', item)
  }
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 4000)
  await h.click('.board-head-actions .btn.primary', 'Write stories')
  await h.until(() => h.js(`!!document.querySelector('dialog[open] .board-form textarea')`), 3000)
  await h.setValue('dialog[open] .board-form textarea', 'Teams: create a team, invite people, owners remove members.')
  await h.until(() => h.js(`document.querySelector('dialog[open] .btn.primary')?.disabled === false`), 2000)
  await h.click('dialog[open] .btn.primary', 'Write stories')
  h.expect(await h.until(async () => (await cards('proposed')).length === 3, 20000), `the stories land in Proposed (${await cards('proposed')})`)
  const stories = (await missions()).find((m) => m.kind?.id === 'stories')
  h.expect(!!stories && /JSON array to \/home\/ann\/shop\/\.sldev\/runs\/stories-\S+\/stories\.json/.test(stories.prompt), `the stories file is named by its distro path (${/JSON array to (\S+)/.exec(stories?.prompt ?? '')?.[1]})`)
  await h.wait(300)
  await h.shot('1-stories')

  // ── pick-up: one card, branched from origin's main as fetched in the distro, to Review, then Done on its merged PR ──
  await h.js(`[...${card('Create a team')}.querySelectorAll('.board-card-foot .btn')].find(b => b.textContent.includes('Approve')).click()`)
  await h.until(async () => (await cards('ready')).includes('Create a team'), 3000)
  await h.click('.board-page .chip-check input')
  h.expect(await h.until(async () => (await cards('review')).includes('Create a team'), 40000), 'pick-up starts the card and it reaches Review')
  await h.click('.board-page .chip-check input')
  const item = (await store('board')).items.find((i) => i.title === 'Create a team')
  const m1 = (await missions()).find((m) => m.id === item?.started?.id)
  h.expect(!!m1?.worktree && inDistro(m1.worktree.path), `it worked in a worktree in the distro (${m1?.worktree?.path})`)
  h.expect(item?.started?.base === fetched, `branched from origin's main as fetched (${item?.started?.base?.slice(0, 7)} vs ${fetched.slice(0, 7)})`)
  h.expect(ran(log, 'git', 'fetch').length > 0, 'the fetch ran in the distro')
  fs.writeFileSync(path.join(shop, 'pr-state.txt'), 'MERGED')
  await h.click('.board-head-actions .btn', 'Board')
  await h.wait(200)
  await h.click('.ctx-menu .ctx-item', 'Check pull requests now')
  h.expect(await h.until(async () => (await cards('done')).includes('Create a team'), 15000), 'its merged PR, asked through the distro’s gh, moves it to Done')
  const ghLines = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter((l) => l.includes('pr list --head')) : []
  h.expect(ghLines.length > 0 && ghLines.every((l) => l.startsWith('Ubuntu ')), `gh ran in the distro (${ghLines.length} PR lookups)`)
  await h.wait(300)
  await h.shot('2-pickup-done')

  // a retro without the tools: its lessons file by distro path, the lesson in the project memory
  await menuOf('Create a team', 'Retro')
  const retro = await h.until(async () => (await missions()).find((m) => m.kind?.id === 'retro'), 6000)
  h.expect(!!retro && /JSON array to \/home\/ann\/\S+\/\.sldev\/runs\/retro-\S+\/lessons\.json/.test(retro.prompt), `the lessons file is named by its distro path (${/JSON array to (\S+)/.exec(retro?.prompt ?? '')?.[1]})`)
  const memory = path.join(shop, '.sldev', 'memory.md')
  h.expect(await h.until(() => fs.existsSync(memory) && fs.readFileSync(memory, 'utf8').includes('Teams live in src/teams.js'), 20000), 'its lesson is in .sldev/memory.md')

  // ── Factory: an agent stage writing {out}, a run stage in the distro, each committed ──
  await h.click('.activitybar button[title^="Factory"]')
  await h.wait(600)
  await h.click('.btn', 'New factory run')
  await h.wait(400)
  await h.setValue('.factory-form select', 'WSL two', `e.querySelector('option')?.textContent === 'WSL two (project)' || [...e.options].some(o => o.textContent === 'WSL two (project)')`)
  await h.js(`(() => { const s = document.querySelector('.factory-form select'); const o = [...s.options].find(o => o.textContent === 'WSL two (project)'); if (o) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })) } })()`)
  await h.setValue('.factory-form textarea', 'Add dark mode')
  await h.wait(300)
  await h.click('.factory-form .btn.primary', 'Start')
  const runs = async () => (await store('factoryRuns'))?.runs ?? []
  const fdone = await h.until(async () => {
    const r = (await runs())[0]
    return r && r.nodes?.check?.status === 'done' && r
  }, 60000, 500)
  h.expect(!!fdone, `the run's stages finish (${JSON.stringify(Object.fromEntries(Object.entries((await runs())[0]?.nodes ?? {}).map(([k, v]) => [k, v.status])))})`)
  const run = (await runs())[0]
  const plan = (await missions()).find((m) => m.factory?.run === run?.id && m.factory.node === 'plan')
  h.expect(!!plan && /Save it to \/home\/ann\/\.sldev-worktrees\/shop\/\S+\/\.sldev\/runs\/\S+\/plan\.md\./.test(plan.prompt), `{out} is a distro path (${/Save it to (\S+)/.exec(plan?.prompt ?? '')?.[1]})`)
  h.expect(!!run && fs.existsSync(path.join(run.outDir, 'plan.md')), 'the agent wrote it, and the run reads it')
  // {<node>.out}: the next stage is told where the plan is by its distro path (a host path makes fake claude exit 3)
  const notes = (await missions()).find((m) => m.factory?.run === run?.id && m.factory.node === 'notes')
  h.expect(!!notes && /^Read \/home\/ann\/\.sldev-worktrees\/shop\/\S+\/\.sldev\/runs\/\S+\/plan\.md\. Save notes to \/home\/ann\/\S+\/notes\.md\./.test(notes.prompt), `{plan.out} is a distro path (${notes?.prompt.split('\n')[0]})`)
  h.expect(!!run && fs.existsSync(path.join(run.outDir, 'notes.md')), 'the second agent stage wrote its {out}')
  h.expect(!!run && inDistro(run.worktree.path) && fs.existsSync(path.join(run.worktree.path, 'where.txt')) && fs.readFileSync(path.join(run.worktree.path, 'where.txt'), 'utf8').trim() === 'where=Ubuntu', 'the run stage ran in the distro')
  h.expect(!!run && /factory\(plan\)/.test(git(run.worktree.path, 'log', '--oneline')), 'each stage is committed in the run’s worktree')
  h.expect(ran(log, 'git', 'commit').length > 0, 'the commits ran in the distro')
  await h.wait(300)
  await h.shot('3-factory')

  // ── Evals: the attempt, its check and the judge, in the distro ──
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Mission Control"]')
  await h.until(() => h.js(`!!document.querySelector('.mc')`), 3000)
  await h.click('.mc-tab', 'Evals')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('.evals-file').length === 1`), 4000), 'the eval file is listed')
  await h.click('.evals-page .btn.primary', 'Run evals')
  await h.until(() => h.js(`document.querySelector('dialog[open] .modal-title')?.textContent === 'Run evals'`), 3000)
  for (let i = 0; i < 3 && (await h.js(`document.querySelectorAll('dialog[open] .evals-contestant').length`)) > 1; i++) await h.js(`[...document.querySelectorAll('dialog[open] .evals-contestant .icon-btn[aria-label="Remove"]')].pop()?.click()`)
  await h.setValue('dialog[open] .evals-contestant select', 'claude')
  await h.wait(300)
  await h.click('dialog[open] .btn.primary', 'Run')
  const evalRun = async () => (await store('evals'))?.runs?.[0]
  h.expect(await h.until(async () => !!(await evalRun())?.finishedAt, 120000), 'the attempt finishes')
  const attempt = (await evalRun())?.attempts?.[0]
  h.expect(attempt?.status === 'passed' && inDistro(attempt.worktree?.path), `it passed, in a worktree in the distro (${attempt?.status} ${JSON.stringify(attempt?.checks)} ${attempt?.worktree?.path})`)
  h.expect(attempt?.checks?.[0]?.ok === true, 'its check ran in the distro (it checks $WSL_DISTRO_NAME)')
  const judge = (await missions()).find((m) => m.eval?.judge)
  h.expect(!!judge && /\/home\/ann\/\.sldev-worktrees\/shop\/\S+\/\.sldev\/runs\/\S+\/judge-\S+\.md/.test(judge.prompt) && attempt?.checks?.[1]?.label === 'judge' && attempt.checks[1].ok, 'the judge’s verdict file is a distro path, and its verdict is read')
  await h.wait(300)
  await h.shot('4-evals')

  // ── Repeat: two passes, each committed in the distro worktree ──
  // the activity button toggles: the Factory view may still be open from the run above
  if (!(await h.js(`!!document.querySelector('.icon-btn[aria-label="New automation"]')`))) await h.click('.activitybar button[title^="Factory"]')
  await h.wait(600)
  await h.click('.icon-btn[aria-label="New automation"]')
  await h.wait(300)
  await h.setValue('.automation-form input', 'Polish UI')
  await h.click('.automation-form .seg button', 'Repeat')
  await h.wait(200)
  await h.setValue('.automation-form input[type=number]', '2')
  await h.setValue('.automation-form textarea', 'Polish the sidebar spacing')
  await h.wait(200)
  await h.click('.automation-form .btn.primary', 'Create')
  const loop = async () => ((await store('automations'))?.automations ?? []).find((a) => a.name === 'Polish UI')
  h.expect(await h.until(async () => (await loop())?.repeat?.state === 'finished', 90000, 500), 'the loop ends after pass 2')
  const a = await loop()
  const ms = await missions()
  const passes = (a?.repeat?.passes ?? []).map((p) => ms.find((m) => m.id === p.mission))
  h.expect(passes.length === 2 && !!passes[0]?.worktree && inDistro(passes[0].cwd) && passes[1]?.cwd === passes[0].cwd, `two passes in one worktree in the distro (${passes[0]?.cwd})`)
  const plog = passes[0] ? git(passes[0].cwd, 'log', '--format=%s', '-2') : ''
  h.expect(plog === 'Polish UI: pass 2\nPolish UI: pass 1', `each pass is committed there (${JSON.stringify(plog)})`)

  // ── Lead: workers branched from its branch in the distro, merged there ──
  await h.js(`window.api.settings.set({ agentTools: true })`)
  await h.reload()
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 4000)
  await h.js(`[...${card('Invite people by email')}.querySelectorAll('.board-card-foot .btn')].find(b => b.textContent.includes('Approve'))?.click()`)
  await h.until(async () => (await cards('ready')).includes('Invite people by email'), 3000)
  await menuOf('Invite people by email', 'Start with a Lead')
  const lead = await h.until(async () => (await missions()).find((m) => m.kind?.id === 'lead'), 10000)
  h.expect(!!lead?.worktree && inDistro(lead.worktree.path), `the Lead works in a worktree in the distro (${lead?.worktree?.path})`)
  const workers = async () => (await missions()).filter((m) => m.delegate?.lead === lead?.id)
  h.expect(await h.until(async () => (await workers()).length === 2, 30000), 'it delegates two workers')
  const ws = await workers()
  h.expect(ws.length === 2 && ws.every((w) => inDistro(w.worktree?.path) && w.worktree.base === lead?.worktree?.branch), "each in a distro worktree branched from the Lead's branch")
  h.expect(await h.until(async () => (await workers()).every((w) => w.delegate?.merged), 120000), 'both are integrated')
  h.expect(!!lead?.worktree && fs.existsSync(path.join(lead.worktree.path, 'CHANGES.md')) && fs.existsSync(path.join(lead.worktree.path, 'CODEX.md')), "the Lead's branch has both workers' work")
  h.expect(ran(log, 'git', 'merge').length >= 2, `the merges ran in the distro (${ran(log, 'git', 'merge').length})`)
  const done = await h.until(async () => (await missions()).find((m) => m.id === lead?.id && m.report), 30000)
  h.expect(!!done && done.report.includes('passed'), `the integrate check passed in the distro (${done?.report ?? ''})`)
  await h.wait(300)
  await h.shot('5-lead')

  // ── everything: no host path in a prompt, the work in the distro ──
  await noHostPaths(h, root, 'wsl-flows')
  const commits = ran(log, 'git', 'commit')
  h.expect(commits.length > 0 && commits.every((c) => c.slice(0, 2).join(' ') === '-d Ubuntu'), `every commit ran in the distro (${commits.length})`)
  h.expect(!ran(log, 'git', 'push').length, 'nothing was pushed')
  fs.rmSync(root, { recursive: true, force: true })
}

module.exports.env = {
  SLDEV_WSL_ON_LINUX: '1',
  SLDEV_WSL_EXE: path.join(__dirname, '..', 'fakebin', 'wsl.exe'),
  SLDEV_E2E_WSL_ROOT: root,
  FAKE_WSL_LOG: log,
  FAKE_GH_WHERE_LOG: ghLog,
  CODEX_HOME: codexHome,
  WSLENV
}
