// Work started from the phone, with the fake Telegram: /run (pick a recipe, say what, Start), a stage's approval, /board
// (approve, start, a card rewritten since it was shown) and /spec. Everything that runs without permission prompts is
// refused until Settings → Phone allows it, and a pull request always waits at the desk.
const fs = require('fs')
const path = require('path')
const { fakeTelegram, TOKEN } = require('../telegram.cjs')

const PORT = 47812
const { say, tap, sent, sentSince, server } = fakeTelegram(PORT)

const RECIPE = `name: Phone recipe
description: A plan you approve, then the build.
setup: false
stages:
  - id: plan
    agent: claude
    prompt: Plan {intent}. Save it to {out}.
    gate: approve
  - id: build
    needs: [plan]
    agent: claude
    prompt: Build {intent}
  - id: pr
    needs: [build]
    pr: { title: "{intent}" }
`

module.exports = async (h) => {
  fs.mkdirSync(path.join(h.fixture, '.sldev', 'factory'), { recursive: true })
  fs.writeFileSync(path.join(h.fixture, '.sldev', 'factory', 'phone.yml'), RECIPE)
  const at = Date.now()
  const card = (key, title, column, extra = {}) => ({ id: `card-${key}`, root: h.fixture, key, title, body: `Details of ${title}.`, column, labels: [], priority: 'normal', createdAt: at, updatedAt: at, order: key, ...extra })
  const recipeWork = { type: 'recipe', recipe: 'Phone recipe', intent: '' }
  await h.js(`window.api.store.set('board', ${JSON.stringify({ items: [card(1, 'Export orders', 'proposed'), card(2, 'Recipe card', 'ready', { work: recipeWork }), card(3, 'Waits for one', 'ready', { blockedBy: [1] })], settings: [], jobs: [] })})`)
  const phone = { telegram: true, ntfy: false, webhook: false, events: {}, awayMinutes: 0, quiet: null, level: 'operate', paused: false }
  await h.openFixture({ phone })
  await h.js(`window.api.phone.setSecret('telegram', ${JSON.stringify(TOKEN)})`)
  await h.until(() => h.js(`window.api.phone.status().then((s) => s.telegram.polling)`), 6000)
  say(`/pair ${await h.js(`window.api.phone.pairCode()`)}`)
  h.expect(await h.until(() => sent.some((s) => s.text.startsWith('Paired with')), 8000), 'paired')

  const button = (msg, text) => (msg?.reply_markup?.inline_keyboard ?? []).flat().find((b) => b.text.startsWith(text))
  const answerTo = async (act, find, ms = 10000) => {
    const from = sent.length
    act()
    return h.until(() => sentSince(from).find(find), ms, 150)
  }
  const press = (msg, text) => () => tap(button(msg, text).callback_data, msg.message_id)
  const runs = () => h.js(`window.api.store.get('factoryRuns').then((s) => s?.runs ?? [])`)
  const items = async () => (await h.js(`window.api.store.get('board')`)).items
  const off = (s) => s.text.includes('Work without permission prompts')

  // ── off by default ──
  h.expect(!!(await answerTo(() => say('/run'), off)), '/run is refused until work without prompts is allowed')
  h.expect(!!(await answerTo(() => say('/spec Export orders as CSV'), off)), 'so is /spec')
  let list = await answerTo(() => say('/board'), (s) => s.text.startsWith('Board of project'))
  h.expect(list?.text.includes('1. #1 Export orders · Proposed') && list.text.includes('2. #2 Recipe card · Agent ready'), '/board lists the cards, those to approve first')
  const recipeCard = await answerTo(press(list, '2'), (s) => s.text.startsWith('#2 Recipe card'))
  h.expect(off(recipeCard) && !button(recipeCard, 'Start now'), 'a card that runs a recipe has no Start button yet, and says why')
  const waits = await answerTo(() => say('/board 3'), (s) => s.text.startsWith('#3 Waits for one'))
  h.expect(waits?.text.includes('It waits for #1') && !button(waits, 'Start now'), 'a card that waits for another says so and has no Start button')

  // ── the board: an ordinary card needs no switch ──
  const first = await answerTo(press(list, '1'), (s) => s.text.startsWith('#1 Export orders'))
  h.expect(first?.text.includes('Details of Export orders.') && first.text.includes('Pick-up is off'), 'a card shows its text and what approving it does')
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.until(() => h.js(`document.querySelectorAll('.board-card').length === 3`), 4000)
  // approve, then the same tap again
  const approved = await answerTo(press(first, 'Approve'), (s) => s.text.startsWith('Approved.'))
  h.expect(!!approved && !!button(approved, 'Start now'), 'Approve moves it to Agent ready and offers Start now')
  h.expect(await h.until(async () => (await items()).find((i) => i.key === 1).column === 'ready', 4000), 'the card is in Agent ready')
  h.expect(!!(await answerTo(press(first, 'Approve'), (s) => s.text.includes('expired'))), 'the used Approve button does nothing')
  await h.shot('1-board')
  const before = await h.js(`window.api.store.get('missions').then((s) => s?.missions?.length ?? 0)`)
  const go = await answerTo(press(approved, 'Start now'), (s) => /^(Started|Couldn't start|Still)/.test(s.text), 30000)
  h.expect(!!go?.text.startsWith('Started #1 Export orders'), `Start now starts it (${go?.text})`)
  h.expect(await h.until(() => h.js(`window.api.store.get('missions').then((s) => s.missions.length === ${before + 1})`), 6000), 'one mission')

  // ── the switch, in Settings ──
  await h.click('.titlebar-version')
  await h.until(() => h.js(`!!document.querySelector('.settings-nav')`), 4000)
  await h.js(`[...document.querySelectorAll('.settings-nav button')].find((b) => b.textContent === 'Phone')?.click()`)
  await h.js(`(() => { const l = [...document.querySelectorAll('.settings .check')].find((l) => l.textContent.startsWith('Work without permission prompts')); l.scrollIntoView({ block: 'center' }); l.querySelector('input').click() })()`)
  h.expect(await h.until(() => h.js(`window.api.settings.get().then((s) => s.phone.unattended === true)`), 4000), 'the switch in Settings is saved')
  await h.shot('2-switch')

  // a card shown, then rewritten at the desk: Start doesn't start the new text unseen
  const shown = await answerTo(() => say('/board 2'), (s) => s.text.startsWith('#2 Recipe card'))
  h.expect(!!button(shown, 'Start now'), 'the recipe card can be started now')

  // ── a factory run ──
  const recipes = await answerTo(() => say('/run'), (s) => s.text.startsWith('Recipes in project'))
  h.expect(recipes?.text.includes('1. Phone recipe: A plan you approve'), "/run lists the project's recipes")
  const ask = await answerTo(press(recipes, '1'), (s) => s.text.startsWith('What should'))
  h.expect(!!ask?.reply_markup?.force_reply, 'it asks what the run should do')
  const nasty = 'Add rate limits; $(touch pwned) `touch pwned`'
  const draft = await answerTo(() => say(nasty), (s) => s.text.includes('Start the recipe'))
  h.expect(draft?.text.includes('plan (waits for you) → build → pr (at the desk)') && draft.text.includes('from main'), 'it shows the stages and the branch before anything starts')
  h.expect((await runs()).length === 0, 'and nothing has started')
  const started = await answerTo(() => (press(draft, 'Start')(), press(draft, 'Start')()), (s) => s.text.startsWith('Started Phone recipe'), 30000)
  h.expect(!!started, 'Start starts the run')

  const waiting = await h.until(() => sent.find((s) => s.text.includes('Phone recipe: plan waits for you')), 30000, 300)
  h.expect(!!button(waiting, 'Approve…'), 'the phone hears that a stage waits, with Approve')
  h.expect((await runs()).length === 1, 'one run, though Start was tapped twice')
  const status = await answerTo(() => say('/runs'), (s) => s.text.includes('waits for you: plan'))
  h.expect(!!button(status, 'Approve plan'), '/runs offers the same')
  const sure = await answerTo(press(waiting, 'Approve…'), (s) => s.text.startsWith('Approve plan of Phone recipe?'))
  h.expect(sure?.text.includes('unread') && sure.text.includes('Next: build'), 'it says the stage is approved unread, and what comes next')
  h.expect((await runs())[0].nodes.plan.status === 'approval', 'nothing is approved by asking')
  h.expect(!!(await answerTo(press(sure, 'Approve plan'), (s) => s.text.startsWith('Approved plan'))), 'Approve approves it')
  h.expect(!!(await answerTo(press(status, 'Approve plan'), (s) => s.text.includes("isn't waiting for that approval"))), 'an older button for the same stage does nothing')
  const desk = await h.until(() => sent.find((s) => s.text.includes('Phone recipe: pr waits for you at the desk')), 40000, 300)
  h.expect(!!desk && !button(desk, 'Approve'), 'the pull request waits at the desk, without a button')
  await h.until(async () => (await runs())[0].nodes.pr.status === 'approval', 4000)
  const run = (await runs())[0]
  h.expect(run.nodes.pr.status === 'approval' && run.nodes.plan.note === 'Approved from your phone', 'the run says what was approved from the phone')
  h.expect(!fs.existsSync(path.join(run.worktree.path, 'pwned')) && !fs.existsSync(path.join(h.fixture, 'pwned')), 'the request is only ever text for an agent')
  await h.shot('3-run')

  // ── a spec ──
  const spec = await answerTo(() => say('/spec Export orders as CSV'), (s) => s.text.includes('draft a spec for this'))
  h.expect(!!(await answerTo(press(spec, 'Start'), (s) => s.text.includes('is drafting "Export orders as CSV"'))), '/spec starts an agent once confirmed')
  const ready = await h.until(() => sent.find((s) => s.text.includes('Spec drafted: Export orders as CSV')), 30000, 300)
  h.expect(/\d+ sections to read at your desk/.test(ready?.text ?? ''), `it says when the draft is ready (${ready?.text})`)
  const file = path.join(h.fixture, '.sldev', 'specs', 'export-orders-as-csv.md')
  h.expect(fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('load balancer'), "the spec holds the idea; the agent's draft isn't taken in on its own")
  h.expect(!!(await answerTo(() => say('/spec'), (s) => s.text.includes('Export orders as CSV · draft'))), '/spec alone lists the specs')
  await h.click('.activity-btn[aria-label^="Notes"]')
  await h.until(() => h.js(`!!document.querySelector('[data-testid="spec-row"]')`), 4000)
  await h.click('[data-testid="spec-row"]')
  h.expect(await h.until(() => h.js(`document.querySelectorAll('[data-testid="spec-part"]').length >= 3`), 8000), 'at the desk the draft is there to read and take in')
  await h.shot('4-spec')

  // ── the card shown earlier has been rewritten since ──
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Board"]')
  await h.wait(300)
  await h.js(`[...document.querySelectorAll('.board-card')].find((c) => c.textContent.includes('Recipe card')).querySelector('.board-title').click()`)
  await h.until(() => h.js(`!!document.querySelector('dialog[open] input')`), 3000)
  await h.setValue('dialog[open] input', 'Recipe card, rewritten', `e.value === 'Recipe card'`)
  await h.click('dialog[open] .btn.primary')
  await h.until(async () => (await items()).some((i) => i.title === 'Recipe card, rewritten'), 4000)
  const changed = await answerTo(press(shown, 'Start now'), (s) => s.text.startsWith('Not done'))
  h.expect(changed?.text.includes('Recipe card, rewritten'), 'a card rewritten since it was shown is not started; the new text is shown')
  h.expect((await runs()).length === 1, 'and no run was added')

  server.close()
}

module.exports.env = { SLDEV_TELEGRAM_API: `http://127.0.0.1:${PORT}`, SLDEV_E2E_AWAY: '1' }
