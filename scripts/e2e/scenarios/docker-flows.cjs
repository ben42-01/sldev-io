// Docker D3, flows: what is built on missions, on a project set to run in a real container (docker-container.cjs),
// mirroring wsl-flows. Write stories without the sldev tools names its stories file by container path; Board pick-up
// starts a card in a worktree inside the mount (.sldev/worktrees), branched from origin's main as fetched by the host's
// git, and its merged PR (asked through the host's gh) moves it to Done; a retro writes its lessons file by container
// path. A two-stage recipe's agents write {out} by container path and its run stage runs in the container; an eval's
// attempt, check and judge work in the container; a repeat commits each pass; a Lead's workers are branched from its
// branch and merged. Git and gh are the app's, on this computer (never `docker exec … git`); agents, run stages and
// checks run in the container. fakebin/claude and codex fail on a host path in a prompt (FAKE_HOST_ROOT).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { project, git } = require('../wsl-distro.cjs')
const { container, noHostPaths } = require('../docker-container.cjs')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-dockf-')))
const ghLog = path.join(root, 'gh-where.log')
// Codex's session logs: an empty folder, never the real ~/.codex
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sldev-e2e-codex-'))

const RECIPE = `name: Docker two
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
    run: test -f /.dockerenv && echo "where=container" > where.txt
`
const EVAL = `name: Leave a note
brief: Write down what you change in CHANGES.md.
timeout: 2
checks:
  - run: node -e "require('fs').statSync('/.dockerenv'); require('fs').statSync('CHANGES.md')"
  - judge: The change is small and focused.
`

module.exports = async (h) => {
  // removed as the app exits, not before: deleting folders the app still watches kept Electron from exiting
  process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }))
  const shop = path.join(root, 'shop')
  const origin = project(shop, {
    '.sldev/factory/docker.yml': RECIPE,
    '.sldev/evals/note.yml': EVAL,
    '.sldev/agents/qa.md': '---\nname: QA\ndescription: Tries the change like a user\nagent: codex\n---\nYou are QA: you try the change like a user would.\n'
  })
  const out = fs.mkdtempSync(path.join(root, 'container-tmp-'))
  const c = await container(h, { project: shop, hostRoot: root, label: 'flows', out })
  if (!c) return
  try {
    await flows(h, c, shop, origin)
  } finally {
    c.remove()
  }
}

async function flows(h, c, shop, origin) {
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
  const inMount = (p) => !!p && p.startsWith(path.join(shop, '.sldev', 'worktrees') + path.sep)

  await h.openFixture({ rootFolder: shop, rightPanelVisible: false, agentTools: false })
  h.expect(await h.until(async () => (await h.js(`document.querySelector('.project-hint')?.textContent ?? ''`)).includes('Runs in container'), 8000), 'a container project')

  // ── Write stories without the sldev tools: a stories file, named by its container path ──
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
  h.expect(!!stories && /JSON array to \/workspace\/\.sldev\/runs\/stories-\S+\/stories\.json/.test(stories.prompt), `the stories file is named by its container path (${/JSON array to (\S+)/.exec(stories?.prompt ?? '')?.[1]})`)
  h.expect(c.execs('claude').length > 0, 'the agent ran in the container')
  await h.wait(300)
  await h.shot('1-stories')

  // ── pick-up: one card, in a worktree inside the mount branched from origin's main as fetched, to Review, then Done ──
  await h.js(`[...${card('Create a team')}.querySelectorAll('.board-card-foot .btn')].find(b => b.textContent.includes('Approve')).click()`)
  await h.until(async () => (await cards('ready')).includes('Create a team'), 3000)
  await h.click('.board-page .chip-check input')
  h.expect(await h.until(async () => (await cards('review')).includes('Create a team'), 40000), 'pick-up starts the card and it reaches Review')
  await h.click('.board-page .chip-check input')
  const item = (await store('board')).items.find((i) => i.title === 'Create a team')
  const m1 = (await missions()).find((m) => m.id === item?.started?.id)
  h.expect(!!m1?.worktree && inMount(m1.worktree.path), `it worked in a worktree inside the mount (${m1?.worktree?.path})`)
  h.expect(!!m1?.worktree && /^gitdir: \.\.\//.test(fs.readFileSync(path.join(m1.worktree.path, '.git'), 'utf8')), "the worktree's .git file is relative")
  h.expect(item?.started?.base === fetched, `branched from origin's main as fetched (${item?.started?.base?.slice(0, 7)} vs ${fetched.slice(0, 7)})`)
  fs.writeFileSync(path.join(shop, 'pr-state.txt'), 'MERGED')
  await h.click('.board-head-actions .btn', 'Board')
  await h.wait(200)
  await h.click('.ctx-menu .ctx-item', 'Check pull requests now')
  h.expect(await h.until(async () => (await cards('done')).includes('Create a team'), 15000), 'its merged PR, asked through the host’s gh, moves it to Done')
  const ghLines = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter((l) => l.includes('pr list --head')) : []
  h.expect(ghLines.length > 0 && ghLines.every((l) => l.startsWith('host ')), `gh ran on this computer (${ghLines.length} PR lookups)`)
  await h.wait(300)
  await h.shot('2-pickup-done')

  // a retro without the tools: its lessons file by container path, the lesson in the project memory
  await menuOf('Create a team', 'Retro')
  const retro = await h.until(async () => (await missions()).find((m) => m.kind?.id === 'retro'), 6000)
  h.expect(!!retro && /JSON array to \/workspace\/\S*\.sldev\/runs\/retro-\S+\/lessons\.json/.test(retro.prompt), `the lessons file is named by its container path (${/JSON array to (\S+)/.exec(retro?.prompt ?? '')?.[1]})`)
  const memory = path.join(shop, '.sldev', 'memory.md')
  h.expect(await h.until(() => fs.existsSync(memory) && fs.readFileSync(memory, 'utf8').includes('Teams live in src/teams.js'), 20000), 'its lesson is in .sldev/memory.md')

  // ── Factory: agent stages writing {out}, a run stage in the container, each committed ──
  await h.click('.activitybar button[title^="Factory"]')
  await h.wait(600)
  await h.click('.btn', 'New factory run')
  await h.wait(400)
  await h.js(`(() => { const s = document.querySelector('.factory-form select'); const o = [...s.options].find(o => o.textContent === 'Docker two (project)'); if (o) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })) } })()`)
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
  h.expect(!!plan && /Save it to \/workspace\/\.sldev\/worktrees\/\S+\/\.sldev\/runs\/\S+\/plan\.md\./.test(plan.prompt), `{out} is a container path (${/Save it to (\S+)/.exec(plan?.prompt ?? '')?.[1]})`)
  h.expect(!!run && fs.existsSync(path.join(run.outDir, 'plan.md')), 'the agent wrote it, and the run reads it')
  const notes = (await missions()).find((m) => m.factory?.run === run?.id && m.factory.node === 'notes')
  h.expect(!!notes && /^Read \/workspace\/\.sldev\/worktrees\/\S+\/plan\.md\. Save notes to \/workspace\/\S+\/notes\.md\./.test(notes.prompt), `{plan.out} is a container path (${notes?.prompt.split('\n')[0]})`)
  h.expect(!!run && fs.existsSync(path.join(run.outDir, 'notes.md')), 'the second agent stage wrote its {out}')
  const where = run ? path.join(run.worktree.path, 'where.txt') : ''
  h.expect(!!run && inMount(run.worktree.path) && fs.existsSync(where) && fs.readFileSync(where, 'utf8').trim() === 'where=container', 'the run stage ran in the container')
  h.expect(!!run && /factory\(plan\)/.test(git(run.worktree.path, 'log', '--oneline')), 'each stage is committed in the run’s worktree')
  await h.wait(300)
  await h.shot('3-factory')

  // ── Evals: the attempt, its check and the judge, in the container ──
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
  h.expect(attempt?.status === 'passed' && inMount(attempt.worktree?.path), `it passed, in a worktree inside the mount (${attempt?.status} ${JSON.stringify(attempt?.checks)} ${attempt?.worktree?.path})`)
  h.expect(attempt?.checks?.[0]?.ok === true, 'its check ran in the container (it needs /.dockerenv)')
  const judge = (await missions()).find((m) => m.eval?.judge)
  h.expect(!!judge && /\/workspace\/\.sldev\/worktrees\/\S+\/\.sldev\/runs\/\S+\/judge-\S+\.md/.test(judge.prompt) && attempt?.checks?.[1]?.label === 'judge' && attempt.checks[1].ok, 'the judge’s verdict file is a container path, and its verdict is read')
  await h.wait(300)
  await h.shot('4-evals')

  // ── Repeat: two passes, each committed in the worktree ──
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
  h.expect(passes.length === 2 && !!passes[0]?.worktree && inMount(passes[0].cwd) && passes[1]?.cwd === passes[0].cwd, `two passes in one worktree inside the mount (${passes[0]?.cwd})`)
  const plog = passes[0] ? git(passes[0].cwd, 'log', '--format=%s', '-2') : ''
  h.expect(plog === 'Polish UI: pass 2\nPolish UI: pass 1', `each pass is committed there (${JSON.stringify(plog)})`)

  // ── Lead: workers branched from its branch, merged into it, the check in the container ──
  await h.js(`window.api.settings.set({ agentTools: true })`)
  await h.reload()
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-column').length === 6`), 4000)
  await h.js(`[...${card('Invite people by email')}.querySelectorAll('.board-card-foot .btn')].find(b => b.textContent.includes('Approve'))?.click()`)
  await h.until(async () => (await cards('ready')).includes('Invite people by email'), 3000)
  await menuOf('Invite people by email', 'Start with a Lead')
  const lead = await h.until(async () => (await missions()).find((m) => m.kind?.id === 'lead'), 10000)
  h.expect(!!lead?.worktree && inMount(lead.worktree.path), `the Lead works in a worktree inside the mount (${lead?.worktree?.path})`)
  const workers = async () => (await missions()).filter((m) => m.delegate?.lead === lead?.id)
  h.expect(await h.until(async () => (await workers()).length === 2, 30000), 'it delegates two workers')
  const ws = await workers()
  h.expect(ws.length === 2 && ws.every((w) => inMount(w.worktree?.path) && w.worktree.base === lead?.worktree?.branch), `each in a worktree inside the mount branched from the Lead's branch (${ws.map((w) => w.worktree?.path).join(', ')})`)
  h.expect(await h.until(async () => (await workers()).every((w) => w.delegate?.merged), 120000), 'both are integrated')
  h.expect(!!lead?.worktree && fs.existsSync(path.join(lead.worktree.path, 'CHANGES.md')) && fs.existsSync(path.join(lead.worktree.path, 'CODEX.md')), "the Lead's branch has both workers' work")
  const done = await h.until(async () => (await missions()).find((m) => m.id === lead?.id && m.report), 30000)
  h.expect(!!done && done.report.includes('passed'), `the integrate check passed in the container (${done?.report ?? ''})`)
  h.expect(c.execs('codex').length > 0, 'the codex worker ran in the container')
  await h.wait(300)
  await h.shot('5-lead')

  // ── everything: no host path in a prompt, the app's git and gh here, nothing pushed ──
  await noHostPaths(h, root, 'docker-flows')
  h.expect(!c.execs('git').length && !c.execs('gh').length, `git and gh never went through docker exec (${c.execs('git').length + c.execs('gh').length})`)
  h.expect(c.execs('sh').length + c.execs('bash').length > 0, 'typed commands (run stage, checks) went through docker exec')
  const heads = git(shop, 'ls-remote', '--heads', 'origin').split('\n').filter(Boolean)
  h.expect(heads.length === 1 && heads[0].startsWith(fetched), `nothing was pushed (${heads.length} heads on origin)`)
}

module.exports.env = {
  FAKE_GH_WHERE_LOG: ghLog,
  CODEX_HOME: codexHome
}
