// Settings → Phone with a fake Telegram Bot API on localhost: pair a chat, get "needs you" from the fake Codex's [y/N]
// question, tap Approve and see the agent carry on; /status lists it; a used button has expired; a higher-level command
// is refused; a stranger's messages are ignored. Then /show by button, a reply to a message, /recap, /runs, and at Operate
// /new with its Start button and Stop with its confirmation. No real Telegram call is ever made.
const http = require('http')

const PORT = 47811
const TOKEN = '123456789:AAHfakeTokenForTheE2eHarnessOnly00000'
const ME = { id: 4242, username: 'tester' }
const sent = [] // sendMessage bodies, in order
const calls = [] // every method called
const queue = [] // updates waiting for getUpdates
let nextUpdate = 1
let nextMessage = 100
let waiter = null

function push(update) {
  queue.push({ update_id: nextUpdate++, ...update })
  if (waiter) waiter()
}
const say = (text, from = ME, replyTo) => push({ message: { message_id: nextMessage++, text, chat: { id: from.id }, from, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } })
const menus = [] // setMyCommands bodies
const tap = (data, messageId) => push({ callback_query: { id: `cb${nextUpdate}`, data, from: ME, message: { message_id: messageId, chat: { id: ME.id } } } })

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url)
    const json = body ? JSON.parse(body) : {}
    const ok = (result) => res.end(JSON.stringify({ ok: true, result }))
    if (!m || m[1] !== TOKEN) return res.end(JSON.stringify({ ok: false, description: 'Unauthorized' }))
    calls.push(m[2])
    switch (m[2]) {
      case 'getMe':
        return ok({ id: 1, is_bot: true, username: 'sldev_test_bot' })
      case 'getUpdates': {
        // a short long-poll, so the test moves quickly
        if (!queue.length) await new Promise((r) => ((waiter = r), setTimeout(r, 1000)))
        waiter = null
        return ok(queue.splice(0))
      }
      case 'sendMessage': {
        const message_id = nextMessage++
        sent.push({ ...json, message_id })
        return ok({ message_id })
      }
      case 'setMyCommands':
        menus.push(json)
        return ok(true)
      default:
        return ok(true)
    }
  })
})
server.listen(PORT, '127.0.0.1')

const last = () => sent[sent.length - 1]
const sentSince = (n) => sent.slice(n)

module.exports = async (h) => {
  await h.openFixture()
  // Settings (the version button opens them at About)
  await h.click('.titlebar-version')
  await h.wait(800)
  const opened = await h.until(() => h.js(`!!document.querySelector('.panel-page.settings')`), 4000)
  h.expect(opened, 'settings open')
  await h.js(`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent === 'Phone')?.click()`)
  await h.wait(600)

  // Telegram on, token saved in the vault
  await h.js(`[...document.querySelectorAll('.phone-channel .check')].find(l => l.textContent.includes('Telegram')).querySelector('input').click()`)
  await h.wait(300)
  await h.setValue('.phone-secret input', TOKEN)
  await h.click('.phone-secret .btn', 'Save')
  const saved = await h.until(() => h.js(`document.querySelector('.phone-channel-body')?.textContent.includes('Saved in the vault')`), 5000)
  h.expect(saved, 'bot token saved (it is never shown again)')
  const tokenInDom = await h.js(`document.body.innerHTML.includes(${JSON.stringify(TOKEN)})`)
  h.expect(!tokenInDom, 'the token is not in the page')

  // pair: the code shown in Settings, sent from Telegram
  const canPair = await h.until(() => h.js(`[...document.querySelectorAll('.phone-channel .btn')].some(b => b.textContent === 'Pair a chat' && !b.disabled)`), 8000)
  h.expect(canPair, 'Pair a chat is available once the bot answers')
  await h.click('.phone-channel .btn', 'Pair a chat')
  const code = await h.until(() => h.js(`(document.querySelector('.phone-row code')?.textContent.match(/\\d{6}/) || [])[0]`), 4000)
  h.expect(!!code, `a pairing code is shown (${code})`)
  say('/pair 000000', { id: 999, username: 'stranger' })
  await h.wait(1500)
  h.expect(sent.length === 0, 'a wrong code from a stranger gets no reply')
  say(`/pair ${code}`)
  const paired = await h.until(() => h.js(`document.querySelector('.phone-channel-body')?.textContent.includes('Paired with @tester')`), 8000)
  h.expect(paired, 'Settings shows the paired chat')
  h.expect(sent.some((s) => s.text.startsWith('Paired with sldev-io')), 'the bot says it is paired, with the help')

  // Respond level, alerts right away
  await h.js(`[...document.querySelectorAll('.phone-levels .check')].find(l => l.textContent.includes('Respond')).querySelector('input').click()`)
  await h.setValue('.panel-page.settings select', '0', `[...e.options].some(o => o.textContent.startsWith('Right away'))`)
  await h.wait(500)
  await h.shot('1-settings')

  // a stranger's command is ignored
  const before = sent.length
  say('/status', { id: 999, username: 'stranger' })
  await h.wait(1500)
  h.expect(sent.length === before, "a stranger's /status gets no reply")

  // a Codex mission that asks [y/N] with a bell
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await h.click('.btn', 'New mission')
  await h.wait(400)
  await h.setValue('.form select', 'codex', `e.querySelector('option[value=codex]')`)
  await h.setValue('.form textarea', 'Clean the build folder')
  await h.wait(200)
  await h.click('.form .btn.primary', 'Launch')

  const alert = await h.until(() => sent.find((s) => s.text.includes('needs you') && s.text.includes('Clean the build folder')), 30000, 300)
  h.expect(!!alert, 'the phone gets "needs you"')
  const buttons = alert?.reply_markup?.inline_keyboard?.[0] ?? []
  h.log('buttons:', JSON.stringify(buttons))
  const approve = buttons.find((b) => b.text === 'Approve')
  h.expect(!!approve, 'with an Approve button (the screen shows a [y/N] question)')
  h.expect(alert?.text.includes('[y/N]'), 'and the question from the screen')

  // /status lists it, numbered
  say('/status')
  const status = await h.until(() => sent.find((s) => s.text.includes('live:') && s.text.includes('1. Clean the build folder')), 8000)
  h.expect(!!status, '/status lists the mission, numbered')

  // Operate-only command is refused at Respond
  say('/launch 1')
  const refused = await h.until(() => sent.find((s) => s.text.includes('needs the Operate level')), 8000)
  h.expect(!!refused, '/launch is refused at the Respond level')

  // Approve: the agent gets "y" and carries on
  tap(approve.callback_data, alert.message_id)
  const done = await h.until(() => sent.find((s) => s.text.startsWith('Approved: Clean the build folder')), 8000)
  h.expect(!!done, 'the bot confirms the approval')
  h.expect(calls.includes('editMessageReplyMarkup'), 'the alert loses its buttons')
  const card = await h.until(
    () => h.js(`(() => { const c = [...document.querySelectorAll('.mission-card')].find(c => c.textContent.includes('Clean the build folder')); return c?.textContent ?? '' })()`).then((t) => t.includes('Approved from your phone') && t),
    6000
  )
  h.expect(!!card, 'the card says it was approved from the phone')
  // the terminal is drawn on a canvas: read it the way the phone does
  const m = sent.length
  say('/screen 1')
  const screen = await h.until(() => sentSince(m).find((s) => s.text.includes('you said y')), 8000)
  h.expect(!!screen, 'the agent got y and went on (/screen shows it)')
  await h.shot('2-approved')

  // the same button again: expired, nothing sent
  const n = sent.length
  tap(approve.callback_data, alert.message_id)
  const expired = await h.until(() => sentSince(n).find((s) => s.text.includes('expired')), 6000)
  h.expect(!!expired, 'a used Approve button has expired')

  // the numbers under a list open a mission
  const button = (msg, text) => (msg?.reply_markup?.inline_keyboard ?? []).flat().find((b) => b.text === text)
  const answerTo = async (act, find, ms = 8000) => {
    const from = sent.length
    act()
    return h.until(() => sentSince(from).find(find), ms)
  }
  const list = await answerTo(() => say('/missions'), (s) => s.text.includes('Last missions'))
  const one = button(list, '1')
  h.expect(!!one, '/missions has a button per mission')
  const shown = await answerTo(() => tap(one.callback_data, list.message_id), (s) => s.text.startsWith('Clean the build folder\n'))
  h.expect(!!shown && !!button(shown, 'Screen'), 'it shows the mission, with buttons')
  h.expect(!button(shown, 'Stop…'), 'no Stop button at the Respond level')

  const recap = await answerTo(() => say('/recap'), (s) => s.text.startsWith('Today: 1 mission'))
  h.expect(!!recap?.text.includes('Clean the build folder'), '/recap tells what was done today')
  h.expect(!!(await answerTo(() => say('/runs'), (s) => s.text === 'No factory runs are going.')), '/runs answers')
  h.expect(!!(await answerTo(() => say('/new Add a readme'), (s) => s.text.includes('needs the Operate level'))), '/new is refused at Respond')

  // Operate: the menu follows the level
  await h.click('.titlebar-version')
  await h.wait(600)
  await h.js(`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent === 'Phone')?.click()`)
  await h.wait(300)
  await h.js(`[...document.querySelectorAll('.phone-levels .check')].find(l => l.textContent.includes('Operate')).querySelector('input').click()`)
  const menu = await h.until(() => menus.find((m) => m.commands.some((c) => c.command === 'new')), 6000)
  h.expect(!!menu && menu.scope.chat_id === ME.id && !menus[0].commands.some((c) => c.command === 'new'), "Telegram's menu follows the level, for the paired chat only")

  // Cancel starts nothing; Start starts once, even tapped twice
  const count = () => h.js(`window.api.store.get('missions').then((s) => s.missions.length)`)
  const had = await count()
  const no = await answerTo(() => say('/new Add a readme'), (s) => s.text.includes('Start this with'))
  h.expect(!!(await answerTo(() => tap(button(no, 'Cancel').callback_data, no.message_id), (s) => s.text === 'Not started.')), 'Cancel says so')
  h.expect((await count()) === had, 'and nothing started')
  const yes = await answerTo(() => say('/new Add a readme'), (s) => s.text.includes('Start this with'))
  const started = await answerTo(() => (tap(button(yes, 'Start').callback_data, yes.message_id), tap(button(yes, 'Start').callback_data, yes.message_id)), (s) => s.text.startsWith('Started: Add a readme'), 25000)
  h.expect(!!started, 'Start starts it')
  await h.wait(1500)
  h.expect((await count()) === had + 1, 'once, though Start was tapped twice')
  const fresh = await h.js(`window.api.store.get('missions').then((s) => s.missions.find((m) => m.title === 'Add a readme'))`)
  h.expect(!!fresh?.worktree, 'in its own worktree')
  await h.shot('3-started')

  // Telegram's own Reply on a message about a mission answers that mission, once its agent waits
  const ready = await h.until(() => h.js(`window.api.store.get('missions').then((s) => s.missions.find((m) => m.title === 'Add a readme')?.status === 'waiting')`), 25000, 500)
  h.expect(!!ready, 'its agent finishes its turn and waits')
  const replied = await answerTo(() => say('now run the tests', ME, started.message_id), (s) => /^(Sent to|Not sent)/.test(s.text))
  h.expect(!!replied?.text.startsWith('Sent to Add a readme'), `a reply to its message reaches that agent (${replied?.text})`)

  // Stop asks first
  const stop = await answerTo(() => tap(button(started, 'Stop…').callback_data, started.message_id), (s) => s.text.startsWith('Stop <b>Add a readme'))
  h.expect(!!stop, 'Stop asks first')
  const stopped = await answerTo(() => tap(button(stop, 'Stop it').callback_data, stop.message_id), (s) => s.text.startsWith('Stopped Add a readme'))
  h.expect(!!stopped, 'and stops it once confirmed')

  server.close()
}

module.exports.env = { SLDEV_TELEGRAM_API: `http://127.0.0.1:${PORT}`, SLDEV_E2E_AWAY: '1' }
