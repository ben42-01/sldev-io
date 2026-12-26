// A fake Telegram Bot API on localhost for the phone scenarios: what the bot sends is kept, and say/tap are the paired
// person's messages and button taps. No real Telegram call is ever made.
const http = require('http')

const TOKEN = '123456789:AAHfakeTokenForTheE2eHarnessOnly00000'
const ME = { id: 4242, username: 'tester' }

function fakeTelegram(port) {
  const sent = [] // sendMessage bodies, in order
  const calls = [] // every method called
  const menus = [] // setMyCommands bodies
  const queue = [] // updates waiting for getUpdates
  let nextUpdate = 1
  let nextMessage = 100
  let waiter = null

  function push(update) {
    queue.push({ update_id: nextUpdate++, ...update })
    if (waiter) waiter()
  }
  const say = (text, from = ME, replyTo) => push({ message: { message_id: nextMessage++, text, chat: { id: from.id }, from, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } })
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
  server.listen(port, '127.0.0.1')
  return { say, tap, sent, sentSince: (n) => sent.slice(n), menus, calls, server }
}

module.exports = { fakeTelegram, ME, TOKEN }
