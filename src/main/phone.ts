import { randomInt, randomBytes } from 'crypto'
import {
  allows,
  COMMANDS,
  escapeHtml,
  eventOn,
  helpText,
  inQuiet,
  menuCommands,
  pairCodeFrom,
  parseCommand,
  type PhoneAlert,
  type PhoneButton,
  type PhoneChannel,
  type PhoneDraft,
  type PhoneLevel,
  type PhoneListItem,
  type PhoneNext,
  type PhoneReply,
  type PhoneRequest,
  type PhoneSettings,
  plainText,
  quietSummary,
  recapRange,
  REQUEST_LEVEL,
  resolveRef,
  type StageRef,
  telegramText
} from '@shared/phone'
import type { PhoneStatus } from '@shared/types'
import { getSecret, hasSecret, setSecret } from './vault'

/**
 * The phone channel's network side (src/shared/phone.ts has the rules). Every connection starts here and goes out:
 * alerts are POSTed, and Telegram is long-polled for the paired chat's commands, so nothing listens on a port. Secrets
 * (bot token, ntfy and webhook URLs, the pairing) stay in the vault and never reach the window.
 */

export interface PhoneDeps {
  settings: () => PhoneSettings
  /** asks the window, which owns the missions and terminals */
  ask: (r: PhoneRequest) => Promise<PhoneReply>
  focused: () => boolean
  /** when the window last lost focus (0 = never focused yet) */
  blurredAt: () => number
  /** a mission's status as last saved, to drop a held alert that's no longer true */
  missionStatus: (id: string) => string | undefined
  /** does that factory stage still wait for approval? the same, for a run's alert */
  stageWaits: (s: StageRef) => boolean
  /** every mission and saved mission id, for refs by id prefix */
  ids: () => { missions: string[]; saved: string[] }
}

const SECRET = { telegram: 'phone.telegram', ntfy: 'phone.ntfy', webhook: 'phone.webhook', pairing: 'phone.pairing' } as const
// the e2e harness points this at a fake; nothing else sets it
const API = (): string => process.env.SLDEV_TELEGRAM_API || 'https://api.telegram.org'

interface Pairing {
  userId: number
  chatId: number
  name: string
}

interface Update {
  update_id: number
  message?: { message_id: number; text?: string; chat: { id: number }; from?: { id: number; first_name?: string; username?: string }; reply_to_message?: { message_id: number } }
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { message_id: number; chat: { id: number } } }
}

let deps: PhoneDeps | null = null
let pairing: Pairing | null = null
let polling: AbortController | null = null
let pollError = ''
let botName = ''
let pairCode: { code: string; until: number; tries: number } | null = null
/** button tokens → what they act on (callback_data is limited to 64 bytes) */
interface ButtonToken {
  missionId: string
  title: string
  fingerprint?: string
  draft?: PhoneDraft
  /** a button that asks the window for something; its level comes from REQUEST_LEVEL */
  request?: PhoneRequest
  until: number
}
const tokens = new Map<string, ButtonToken>()
const DAY = 86_400_000
/** a Start or Stop that waits for its confirmation */
const CONFIRM = 10 * 60_000
/** messages about one mission: replying to one in Telegram answers that mission */
const aboutMission = new Map<number, { missionId: string; title: string }>()
/** the last numbered lists, so "/screen 2" means the second line of the last /status or /missions */
let lastMissions: string[] = []
let lastSaved: string[] = []
let lastCards: PhoneListItem[] = []
let lastRecipes: PhoneListItem[] = []
/** after Reply was tapped: the next plain message goes to this mission */
let pendingReply: { missionId: string; title: string; until: number } | null = null
/** after a recipe was picked: the next plain message is what the run should do */
let pendingNext: { request: PhoneNext; until: number } | null = null
const held: PhoneAlert[] = []
const waiting = new Set<ReturnType<typeof setTimeout>>()
let quietTimer: ReturnType<typeof setInterval> | null = null

export async function initPhone(d: PhoneDeps): Promise<void> {
  deps = d
  const raw = await getSecret(SECRET.pairing).catch(() => null)
  pairing = raw ? (JSON.parse(raw) as Pairing) : null
  quietTimer = setInterval(flushQuiet, 60_000)
  void restartPolling()
}

export function stopPhone(): void {
  polling?.abort()
  polling = null
  if (quietTimer) clearInterval(quietTimer)
  for (const t of waiting) clearTimeout(t)
  waiting.clear()
}

export function phoneStatus(): PhoneStatus {
  return {
    telegram: { set: hasSecret(SECRET.telegram), bot: botName || undefined, paired: pairing?.name, polling: !!polling, error: pollError || undefined },
    ntfy: { set: hasSecret(SECRET.ntfy) },
    webhook: { set: hasSecret(SECRET.webhook) }
  }
}

/** Stores or clears a channel's secret. The window can write one but never read it back. */
export async function setPhoneSecret(channel: PhoneChannel, value: string | null): Promise<PhoneStatus> {
  const v = value?.trim() || null
  if (v && channel === 'ntfy' && !/^https?:\/\//.test(v) && !/^[\w-]{1,64}$/.test(v)) throw new Error('An ntfy topic is letters, digits, - and _, or a full https:// URL of your own server')
  if (v && channel === 'webhook' && !/^https:\/\//.test(v)) throw new Error('A webhook URL starts with https://')
  if (v && channel === 'telegram' && !/^\d+:[\w-]{20,}$/.test(v)) throw new Error('That isn\'t a bot token: @BotFather gives one like 123456789:AAH…')
  await setSecret(SECRET[channel], v)
  if (channel === 'telegram') {
    // a new bot is a new chat: the old pairing doesn't carry over
    await unpair()
    botName = ''
    void restartPolling()
  }
  return phoneStatus()
}

/** A code to send the bot as /pair <code>, good for 10 minutes and 5 tries. */
export function newPairCode(): string {
  pairCode = { code: pairCodeFrom(randomInt(0, 1_000_000)), until: Date.now() + 10 * 60_000, tries: 0 }
  return pairCode.code
}

export async function unpair(): Promise<void> {
  // not waited for: unpairing works offline too
  void showMenu(false)
  pairing = null
  pendingReply = null
  tokens.clear()
  aboutMission.clear()
  await setSecret(SECRET.pairing, null)
}

// ── Telegram ─────────────────────────────────────────────────────

async function tg<T = unknown>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const token = await getSecret(SECRET.telegram)
  if (!token) throw new Error('No Telegram bot token set')
  const res = await fetch(`${API()}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(20_000)
  })
  const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null
  // never echo the URL: it holds the token
  if (!json?.ok) throw new Error(`Telegram: ${json?.description ?? `HTTP ${res.status}`}`)
  return json.result as T
}

async function restartPolling(): Promise<void> {
  polling?.abort()
  polling = null
  pollError = ''
  if (!deps || !deps.settings().telegram || !hasSecret(SECRET.telegram)) return
  const ctl = new AbortController()
  polling = ctl
  try {
    const me = await tg<{ username?: string }>('getMe', {})
    botName = me.username ? `@${me.username}` : ''
  } catch (e) {
    pollError = (e as Error).message
  }
  void showMenu()
  let offset = 0
  while (!ctl.signal.aborted) {
    try {
      const updates = await tg<Update[]>('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, AbortSignal.any([ctl.signal, AbortSignal.timeout(65_000)]))
      pollError = ''
      for (const u of updates) {
        offset = u.update_id + 1
        await onUpdate(u).catch((e) => console.warn('phone: update failed', (e as Error).message))
      }
    } catch (e) {
      if (ctl.signal.aborted) break
      pollError = (e as Error).message
      await new Promise((r) => setTimeout(r, 5000))
    }
  }
}

/** Call when Settings → Phone changes: Telegram turned on or off starts or stops the loop. */
export function phoneSettingsChanged(): void {
  const want = !!deps?.settings().telegram && hasSecret(SECRET.telegram)
  if (want !== !!polling) void restartPolling()
  else if (want) void showMenu()
}

/** the level the paired chat's command menu was last set for */
let menuFor: string | null = null

/** Telegram's own command menu (the / button), for the paired chat only and with only what its level allows. */
async function showMenu(on = true): Promise<void> {
  if (!pairing || !deps) return
  const key = on ? `${pairing.chatId}:${deps.settings().level}` : null
  if (key === menuFor) return
  menuFor = key
  const scope = { type: 'chat', chat_id: pairing.chatId }
  // only a convenience: typed commands work without it
  await (on ? tg('setMyCommands', { commands: menuCommands(deps.settings().level), scope }) : tg('deleteMyCommands', { scope })).catch(() => {
    menuFor = null
  })
}

const fromPaired = (chatId: number | undefined, userId: number | undefined): boolean => !!pairing && chatId === pairing.chatId && userId === pairing.userId

async function send(text: string, extra: Record<string, unknown> = {}, about?: { missionId: string; title: string }): Promise<void> {
  if (!pairing) return
  const sent = await tg<{ message_id?: number }>('sendMessage', { chat_id: pairing.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra })
  if (!about || !sent?.message_id) return
  aboutMission.set(sent.message_id, about)
  if (aboutMission.size > 300) aboutMission.delete(aboutMission.keys().next().value!)
}

interface Button {
  text: string
  callback_data: string
}

function newToken(t: Omit<ButtonToken, 'until'>, life = DAY): string {
  const token = randomBytes(6).toString('base64url')
  tokens.set(token, { ...t, until: Date.now() + life })
  for (const [k, v] of tokens) if (tokens.size > 300 || Date.now() > v.until) tokens.delete(k)
  return token
}

/** Buttons that ask the window for something, as far as the level goes. Those that change something work for 10 minutes. */
function requestButtons(list: PhoneButton[], s: PhoneSettings): Button[] {
  return list
    .filter((b) => mayAsk(b.request, s))
    .map((b) => ({ text: b.text, callback_data: `do:${newToken({ missionId: '', title: b.text, request: b.request }, once(b.request) ? CONFIRM : DAY)}` }))
}

const mayAsk = (r: PhoneRequest, s: PhoneSettings): boolean => REQUEST_LEVEL[r.action] === 'notify' || (allows(s.level, REQUEST_LEVEL[r.action]) && !s.paused)

/** Requests that change something: their button works once. */
const once = (r: PhoneRequest): boolean => r.action === 'approve-card' || r.action === 'start-card' || r.action === 'approve-stage'

/** The buttons a mission gets under a message about it, as far as the level goes. */
function missionButtons(m: NonNullable<PhoneReply['mission']>, s: PhoneSettings): Button[] {
  const token = newToken({ missionId: m.id, title: m.title })
  const may = (l: PhoneLevel): boolean => allows(s.level, l) && !s.paused
  return [
    ...(may('respond') && m.canReply ? [{ text: 'Reply…', callback_data: `rp:${token}` }] : []),
    { text: 'Screen', callback_data: `sc:${token}` },
    ...(may('operate') && m.live ? [{ text: 'Stop…', callback_data: `st:${token}` }] : [])
  ]
}

const BUTTON_LEVEL: Record<string, PhoneLevel> = { sh: 'notify', sc: 'notify', no: 'notify', ap: 'respond', dn: 'respond', rp: 'respond', st: 'operate', sy: 'operate', go: 'operate' }

async function onUpdate(u: Update): Promise<void> {
  if (!deps) return
  const s = deps.settings()
  if (u.callback_query) {
    const q = u.callback_query
    if (!fromPaired(q.message?.chat.id, q.from.id)) return
    await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined)
    await onButton(q.data ?? '', q.message, s)
    return
  }
  const msg = u.message
  if (!msg?.text) return
  const text = msg.text.trim()
  if (!pairing) {
    // the only thing an unpaired chat can do, and wrong codes get no reply
    const m = /^\/pair(?:@\w+)?\s+(\d{6})$/.exec(text)
    if (!m || !pairCode || Date.now() > pairCode.until || !msg.from) return
    if (m[1] !== pairCode.code) {
      if (++pairCode.tries >= 5) pairCode = null
      return
    }
    pairCode = null
    pairing = { userId: msg.from.id, chatId: msg.chat.id, name: msg.from.username ? `@${msg.from.username}` : (msg.from.first_name ?? 'Telegram') }
    await setSecret(SECRET.pairing, JSON.stringify(pairing))
    await send(`Paired with sldev-io. ${escapeHtml(helpText(s.level, s.paused))}`)
    void showMenu()
    return
  }
  if (!fromPaired(msg.chat.id, msg.from?.id)) return
  await onCommand(text, s, msg.reply_to_message?.message_id)
}

async function onButton(data: string, message: { message_id: number; chat: { id: number } } | undefined, s: PhoneSettings): Promise<void> {
  const [kind, token] = data.split(':')
  const t = tokens.get(token)
  const needed = kind === 'do' ? t?.request && REQUEST_LEVEL[t.request.action] : BUTTON_LEVEL[kind]
  if (!needed && kind !== 'do') return
  if (!t || !needed || Date.now() > t.until) return void send('That button has expired. Send /status for what is live now.')
  if (s.paused && needed !== 'notify') return void send('Phone control is paused in sldev-io. Alerts still arrive.')
  if (!allows(s.level, needed)) return void send(levelText(needed))
  const noButtons = async (): Promise<void> => {
    if (message) await tg('editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => undefined)
  }
  if (kind === 'do') {
    if (once(t.request!)) {
      tokens.delete(token)
      await noButtons()
    }
    return void reply(await deps!.ask(t.request!))
  }
  if (kind === 'sh' || kind === 'sc') return void reply(await deps!.ask({ action: kind === 'sh' ? 'show' : 'screen', id: t.missionId }))
  if (kind === 'st') {
    const yes = newToken({ missionId: t.missionId, title: t.title }, CONFIRM)
    return void send(`Stop <b>${escapeHtml(t.title)}</b>? Its folder and work stay.`, { reply_markup: { inline_keyboard: [[{ text: 'Stop it', callback_data: `sy:${yes}` }, { text: 'Keep it running', callback_data: `no:${yes}` }]] } })
  }
  if (kind === 'sy' || kind === 'go' || kind === 'no') {
    // used up before anything happens, so a second tap can't do it twice
    tokens.delete(token)
    await noButtons()
    if (kind === 'no') return void send(t.draft ? 'Not started.' : 'Left running.')
    if (kind === 'sy') return void reply(await deps!.ask({ action: 'stop', id: t.missionId }))
    return t.draft ? void reply(await deps!.ask({ action: 'start', draft: t.draft })) : undefined
  }
  if (kind === 'rp') {
    pendingNext = null
    pendingReply = { missionId: t.missionId, title: t.title, until: Date.now() + 10 * 60_000 }
    return void send(`Send your reply to <b>${escapeHtml(t.title)}</b> as your next message.`, { reply_markup: { force_reply: true } })
  }
  if (kind !== 'ap' && kind !== 'dn') return
  const r = await deps!.ask({ action: kind === 'ap' ? 'approve' : 'deny', id: t.missionId, fingerprint: t.fingerprint ?? '' })
  // the buttons go once the prompt is answered, so a second tap can't land on a later question
  if (!r.error && message) {
    tokens.delete(token)
    await noButtons()
  }
  await reply(r, message?.message_id)
}

const levelText = (needed: PhoneLevel): string =>
  `That needs the ${needed === 'operate' ? 'Operate' : 'Respond'} level. Raise it in sldev-io → Settings → Phone (it can't be changed from here).`

// Telegram takes at most 4096 characters a message; keep the end, where the newest screen lines are
const fit = (text: string): string => (text.length > 3900 ? `…${text.slice(-3899)}` : text)

async function reply(r: PhoneReply, replyTo?: number): Promise<void> {
  const s = deps!.settings()
  const rows: Button[][] = []
  if (r.mission) rows.push(missionButtons(r.mission, s))
  for (const b of requestButtons(r.buttons ?? [], s)) rows.push([b])
  if (r.draft) {
    const token = newToken({ missionId: '', title: '', draft: r.draft }, CONFIRM)
    rows.push([{ text: 'Start', callback_data: `go:${token}` }, { text: 'Cancel', callback_data: `no:${token}` }])
  }
  if (r.next) {
    pendingReply = null
    pendingNext = { request: r.next, until: Date.now() + CONFIRM }
  }
  await send(
    escapeHtml(fit(r.text)),
    {
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : r.next ? { reply_markup: { force_reply: true } } : {})
    },
    r.mission && { missionId: r.mission.id, title: r.mission.title }
  )
}

/** A numbered list of missions, cards or recipes, with a button per number: tapping beats typing /show 3. */
async function replyList(r: PhoneReply): Promise<void> {
  const buttons = (r.items ?? []).map((it, i) => ({ text: String(i + 1), callback_data: it.request ? `do:${newToken({ missionId: '', title: it.line, request: it.request })}` : `sh:${newToken({ missionId: it.id, title: it.line })}` }))
  const rows: Button[][] = []
  while (buttons.length) rows.push(buttons.splice(0, 5))
  await send(escapeHtml(fit(numbered(r).text)), rows.length ? { reply_markup: { inline_keyboard: rows } } : {})
}

function numbered(r: PhoneReply): PhoneReply {
  if (!r.items) return r
  return { ...r, text: [r.text, ...r.items.map((it, i) => `${i + 1}. ${it.line}`)].join('\n') }
}

async function onCommand(text: string, s: PhoneSettings, repliedTo?: number): Promise<void> {
  const d = deps!
  const c = parseCommand(text)
  if (!c) {
    // a reply to a message about a mission is for that mission, whatever Reply button was tapped before
    const to = (repliedTo !== undefined && aboutMission.get(repliedTo)) || (pendingReply && Date.now() < pendingReply.until ? pendingReply : null)
    const next = pendingNext && Date.now() < pendingNext.until ? pendingNext.request : null
    pendingReply = null
    pendingNext = null
    if (to) {
      if (s.paused) return void send('Phone control is paused in sldev-io. Alerts still arrive.')
      if (!allows(s.level, 'respond')) return void send(levelText('respond'))
      return void reply(await d.ask({ action: 'reply', id: to.missionId, text }))
    }
    if (next) {
      if (s.paused) return void send('Phone control is paused in sldev-io. Alerts still arrive.')
      if (!allows(s.level, REQUEST_LEVEL[next.action])) return void send(levelText(REQUEST_LEVEL[next.action]))
      return void reply(await d.ask({ ...next, brief: text }))
    }
    return void send('Send /help for what I can do.')
  }
  // another command: the message after it isn't the answer to an earlier question
  pendingNext = null
  if (c.cmd === 'help') return void send(escapeHtml(helpText(s.level, s.paused)))
  const def = COMMANDS[c.cmd]
  if (!def) return void send(`Unknown command. ${escapeHtml(helpText(s.level, s.paused))}`)
  if (s.paused) return void send('Phone control is paused in sldev-io. Alerts still arrive.')
  if (!allows(s.level, def.level)) return void send(levelText(def.level))

  const ids = d.ids()
  const mission = (): string | null => resolveRef(c.args[0], lastMissions, ids.missions)
  const usage = (): Promise<void> => send(`Usage: ${escapeHtml(def.usage)}. Numbers come from the last /status or /missions.`)

  switch (c.cmd) {
    case 'status':
    case 'missions': {
      const r = await d.ask({ action: c.cmd })
      lastMissions = r.items?.map((i) => i.id) ?? []
      return void replyList(r)
    }
    case 'runs':
      return void reply(await d.ask({ action: 'runs' }))
    case 'recap': {
      const range = recapRange(c.args[0])
      return range ? void reply(await d.ask({ action: 'recap', range })) : void send(`Usage: ${escapeHtml(def.usage)}`)
    }
    case 'new': {
      const brief = [c.args[0], c.rest].filter(Boolean).join(' ')
      return brief ? void reply(await d.ask({ action: 'new', brief })) : void send(`Usage: ${escapeHtml(def.usage)}. For example: /new Fix the typo on the login page`)
    }
    case 'board': {
      if (c.args[0]) {
        const it = /^\d+$/.test(c.args[0]) ? lastCards[Number(c.args[0]) - 1] : undefined
        return it?.request ? void reply(await d.ask(it.request)) : void send('Send /board first: the numbers come from its list.')
      }
      const r = await d.ask({ action: 'board' })
      lastCards = r.items ?? []
      return void replyList(r)
    }
    case 'run': {
      if (c.args[0]) {
        const it = /^\d+$/.test(c.args[0]) ? lastRecipes[Number(c.args[0]) - 1] : undefined
        if (it?.request?.action !== 'recipe') return void send('Send /run first: the numbers come from its list. Then /run &lt;n&gt; &lt;what to do&gt;.')
        const { recipe, root } = it.request
        return void reply(await d.ask(c.rest ? { action: 'draft-run', recipe, root, brief: c.rest } : it.request))
      }
      const r = await d.ask({ action: 'recipes' })
      lastRecipes = r.items ?? []
      return void replyList(r)
    }
    case 'spec': {
      const brief = [c.args[0], c.rest].filter(Boolean).join(' ')
      return void reply(await d.ask(brief ? { action: 'draft-spec', brief } : { action: 'specs' }))
    }
    case 'saved': {
      const r = await d.ask({ action: 'saved' })
      lastSaved = r.items?.map((i) => i.id) ?? []
      return void reply(numbered(r))
    }
    case 'show':
    case 'screen':
    case 'stop': {
      const id = mission()
      return id ? void reply(await d.ask({ action: c.cmd, id })) : void usage()
    }
    case 'reply': {
      const id = mission()
      return id && c.rest ? void reply(await d.ask({ action: 'reply', id, text: c.rest })) : void usage()
    }
    case 'continue': {
      const id = mission()
      return id && c.args[1] ? void reply(await d.ask({ action: 'continue', id, agent: c.args[1].toLowerCase() })) : void usage()
    }
    case 'launch': {
      const id = resolveRef(c.args[0], lastSaved, ids.saved)
      return id ? void reply(await d.ask({ action: 'launch', id })) : void send('Usage: /launch &lt;n&gt;, with the number from /saved.')
    }
  }
}

// ── alerts ───────────────────────────────────────────────────────

/** From the window: decide whether, when and where it goes. */
export function phoneAlert(a: PhoneAlert): void {
  if (!deps) return
  const s = deps.settings()
  if (!(s.telegram || s.ntfy || s.webhook) || !eventOn(s, a.kind)) return
  if (deps.focused()) return
  const away = s.awayMinutes * 60_000
  const wait = deps.blurredAt() + away - Date.now()
  if (wait <= 0) return void deliver(a)
  // not away long enough yet: hold it, and drop it if the window comes back or the mission moves on
  const t = setTimeout(() => {
    waiting.delete(t)
    if (!deps || deps.focused()) return
    if (a.stage && !deps.stageWaits(a.stage)) return
    if (a.missionId && a.status && deps.missionStatus(a.missionId) !== a.status) return
    void deliver(a)
    // never sooner than a second: what it is checked against is saved a moment after it happens
  }, Math.max(wait, 1000))
  waiting.add(t)
}

async function deliver(a: PhoneAlert): Promise<void> {
  const s = deps!.settings()
  if (inQuiet(new Date(), s.quiet)) {
    held.push(a)
    return
  }
  await sendEverywhere(a, s)
}

function flushQuiet(): void {
  if (!deps || !held.length || inQuiet(new Date(), deps.settings().quiet)) return
  const all = held.splice(0)
  void sendEverywhere(quietSummary(all), deps.settings())
}

function buttonsFor(a: PhoneAlert, s: PhoneSettings): unknown[][] {
  if (a.stage) {
    const row = requestButtons(s.unattended ? [{ text: 'Approve…', request: { action: 'stage', stage: a.stage } }] : [], s)
    return row.length ? [row] : []
  }
  if (!a.missionId) return []
  const token = newToken({ missionId: a.missionId, fingerprint: a.ask?.fingerprint, title: a.title })
  const row: Button[] = []
  const respond = allows(s.level, 'respond') && !s.paused
  if (respond && a.ask) row.push({ text: 'Approve', callback_data: `ap:${token}` }, { text: 'Deny', callback_data: `dn:${token}` })
  if (respond && a.canReply) row.push({ text: 'Reply…', callback_data: `rp:${token}` })
  row.push({ text: 'Screen', callback_data: `sc:${token}` })
  return [row]
}

async function sendEverywhere(a: PhoneAlert, s: PhoneSettings): Promise<string[]> {
  const failed: string[] = []
  const tries: Promise<void>[] = []
  if (s.telegram && pairing && hasSecret(SECRET.telegram)) {
    tries.push(send(telegramText(a), { reply_markup: { inline_keyboard: buttonsFor(a, s) } }, a.missionId ? { missionId: a.missionId, title: a.title } : undefined).catch((e: Error) => void failed.push(`Telegram: ${e.message}`)))
  }
  if (s.ntfy && hasSecret(SECRET.ntfy)) tries.push(postNtfy(a).catch((e: Error) => void failed.push(`ntfy: ${e.message}`)))
  if (s.webhook && hasSecret(SECRET.webhook)) tries.push(postWebhook(a).catch((e: Error) => void failed.push(`webhook: ${e.message}`)))
  await Promise.all(tries)
  for (const f of failed) console.warn('phone:', f)
  return failed
}

async function postNtfy(a: PhoneAlert): Promise<void> {
  const v = (await getSecret(SECRET.ntfy)) ?? ''
  const url = /^https?:\/\//.test(v) ? v : `https://ntfy.sh/${v}`
  // header values must be Latin-1; the title goes in the body's first line when it isn't
  const ascii = /^[\x20-\x7e]*$/.test(a.title)
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...(ascii ? { Title: a.title } : {}), Priority: a.kind === 'needs-you' || a.kind === 'failed' ? 'high' : 'default', Tags: a.kind },
    body: ascii ? plainText(a) : `${a.title}\n\n${plainText(a)}`,
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

async function postWebhook(a: PhoneAlert): Promise<void> {
  const url = await getSecret(SECRET.webhook)
  if (!url) return
  const text = `**${a.title}**\n${plainText(a)}`
  // `content` is what Discord reads, `text` what Slack reads; the rest is for anything else
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: text.slice(0, 1900), text, event: a.kind, title: a.title, mission: a.missionId ?? null }),
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

/** Settings → Phone → Send a test: one channel, now, whatever the focus, away time or quiet hours. */
export async function testPhone(channel: PhoneChannel): Promise<string | null> {
  const a: PhoneAlert = { kind: 'finished', title: 'Test from sldev-io', body: 'Alerts for your missions will look like this.' }
  try {
    if (channel === 'telegram') {
      if (!pairing) return 'Not paired yet: send the bot /pair with the code shown in Settings.'
      await send(telegramText(a))
    } else if (channel === 'ntfy') await postNtfy(a)
    else await postWebhook(a)
    return null
  } catch (e) {
    return (e as Error).message
  }
}
