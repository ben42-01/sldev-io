import type { FactoryRun } from './factory'
import { firstLine, RECAP_GROUPS, type Recap, type RecapRange, RECAP_RANGES } from './recap'
import type { Mission } from './types'

/**
 * The phone channel (Settings → Phone): mission alerts to Telegram, ntfy or a webhook, and commands back from a
 * paired Telegram chat. This file is the pure part: settings, what an alert says, what's masked, which commands
 * each level allows, and how an answer is matched to the prompt it was meant for. src/main/phone.ts does the
 * network; src/renderer/src/state/phone.ts answers commands from the missions it owns.
 *
 * What can never happen from a phone, whatever the level: push, merge or anything that changes a remote; delete
 * anything; run a shell command (text only goes to an agent that is waiting for an answer); change settings or
 * read secrets. Those calls simply don't exist here.
 */

export type PhoneEventKind = 'needs-you' | 'finished' | 'limit' | 'failed' | 'automation'

export const PHONE_EVENTS: { kind: PhoneEventKind; label: string; on: boolean }[] = [
  { kind: 'needs-you', label: 'A mission needs you', on: true },
  { kind: 'finished', label: 'A mission finished or went quiet', on: true },
  { kind: 'failed', label: 'A mission failed', on: true },
  { kind: 'limit', label: 'An agent hit its usage limit', on: true },
  { kind: 'automation', label: 'An automation started something, or a repeat loop finished', on: false }
]

/** what the paired chat may do: read, answer agents, or also start and stop missions */
export type PhoneLevel = 'notify' | 'respond' | 'operate'
export const PHONE_LEVELS: { value: PhoneLevel; label: string; hint: string }[] = [
  { value: 'notify', label: 'Notify only', hint: 'Alerts, and commands that only read: /status, /show, /screen, /recap, /runs. Nothing reaches an agent.' },
  { value: 'respond', label: 'Respond', hint: 'Also Approve, Deny and Reply to an agent that is waiting, and hand a mission that hit its limit to another agent.' },
  { value: 'operate', label: 'Operate', hint: 'Also start a new mission, launch a saved one, and stop a running one.' }
]
const RANK: Record<PhoneLevel, number> = { notify: 0, respond: 1, operate: 2 }
export const allows = (level: PhoneLevel, needed: PhoneLevel): boolean => RANK[level] >= RANK[needed]

export type PhoneChannel = 'telegram' | 'ntfy' | 'webhook'

export interface PhoneSettings {
  /** channels in use; their secrets (bot token, ntfy topic URL, webhook URL) are in the vault, never here */
  telegram: boolean
  ntfy: boolean
  webhook: boolean
  events: Partial<Record<PhoneEventKind, boolean>>
  /** alerts go out only once the window has been in the background this long, so the phone stays quiet at the desk */
  awayMinutes: number
  /** HH:MM, local time: alerts are held and sent as one summary when it ends */
  quiet: { from: string; to: string } | null
  level: PhoneLevel
  /** "Pause phone control": every command is refused; alerts still go out */
  paused: boolean
}

export const DEFAULT_PHONE: PhoneSettings = { telegram: false, ntfy: false, webhook: false, events: {}, awayMinutes: 2, quiet: null, level: 'notify', paused: false }

/** Settings files from before a field existed merge over the defaults. */
export const phoneSettings = (s: Partial<PhoneSettings> | undefined): PhoneSettings => ({ ...DEFAULT_PHONE, ...(s ?? {}) })

export const eventOn = (s: PhoneSettings, kind: PhoneEventKind): boolean => s.events[kind] ?? PHONE_EVENTS.find((e) => e.kind === kind)?.on ?? false

/** What the window sends main when something worth a phone alert happens. */
export interface PhoneAlert {
  kind: PhoneEventKind
  title: string
  body: string
  missionId?: string
  /** the mission's status when it was sent: a held alert is dropped if this has changed by the time it would go out */
  status?: string
  /** the last lines of the agent's screen, masked */
  screen?: string[]
  /** set when the screen shows a prompt this agent can be answered on from afar */
  ask?: { fingerprint: string }
  /** the agent is waiting for its next message, so a reply can be typed in */
  canReply?: boolean
}

// ── what leaves the machine ─────────────────────────────────────

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, // Telegram bot tokens
  /\b(Bearer|token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*|\s+)\S{6,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // JWTs
  /\b[A-Za-z0-9+_-]{40,}={0,2}/g // long base64/hex runs (no '/': paths stay readable)
]

/** Lines that look like a key or token are masked before anything is sent. */
export function maskSecrets(line: string): string {
  let out = line
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m, label?: string, sep?: string) => (typeof label === 'string' && typeof sep === 'string' && /^[A-Za-z_-]+$/.test(label) ? `${label}${sep}••••` : '••••'))
  return out
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x1f\x7f]/g

/** The last `max` non-empty lines of a terminal tail, masked and cut, for a message. */
export function screenLines(tail: string, max = 8): string[] {
  return tail
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim())
    .slice(-max)
    .map((l) => maskSecrets(l.length > 160 ? `${l.slice(0, 159)}…` : l))
}

// ── answering a prompt from afar ────────────────────────────────

/**
 * How an agent's approval prompt is answered by keys. The keys are sent only while `onScreen` matches one of the
 * last lines, so they land on that prompt; an agent with no spec that matches gets Reply only, never Approve.
 */
export interface AnswerSpec {
  onScreen: RegExp
  approve: string
  deny: string
}

/** Any agent's plain yes/no question. */
export const YES_NO: AnswerSpec = { onScreen: /\[y\/N\]|\[Y\/n\]|\(y\/n\)/, approve: 'y\r', deny: 'n\r' }

/** The spec that matches the bottom of the screen, if any. */
export function findAnswer(lines: string[], specs: AnswerSpec[]): AnswerSpec | undefined {
  const bottom = lines.slice(-8)
  return [...specs, YES_NO].find((s) => bottom.some((l) => s.onScreen.test(l)))
}

/**
 * Identifies the prompt on screen: Approve is sent only if the screen still shows the same thing it showed when the
 * alert went out, so a tap can never land on a later question. Numbers are left out (token counters and clocks tick
 * while an agent waits), so a changed number never blocks an answer, but changed words do.
 */
export function fingerprint(lines: string[]): string {
  const text = lines
    .slice(-12)
    .map((l) => l.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim())
    .join('\n')
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

// ── quiet hours ─────────────────────────────────────────────────

const minutes = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null
}

export const validTime = (hhmm: string): boolean => minutes(hhmm) !== null

/** Is `now` inside quiet hours? They may run past midnight (22:00 to 07:00). */
export function inQuiet(now: Date, quiet: PhoneSettings['quiet']): boolean {
  if (!quiet) return false
  const from = minutes(quiet.from)
  const to = minutes(quiet.to)
  if (from === null || to === null || from === to) return false
  const t = now.getHours() * 60 + now.getMinutes()
  return from < to ? t >= from && t < to : t >= from || t < to
}

// ── commands ────────────────────────────────────────────────────

export interface PhoneCommand {
  level: PhoneLevel
  usage: string
  text: string
}

export const COMMANDS: Record<string, PhoneCommand> = {
  status: { level: 'notify', usage: '/status', text: 'Missions that are live now, numbered' },
  missions: { level: 'notify', usage: '/missions', text: 'The last 10 missions, numbered' },
  show: { level: 'notify', usage: '/show <n>', text: 'One mission: status, changes, what the agent said, with buttons' },
  screen: { level: 'notify', usage: '/screen <n>', text: "The last lines of a mission's terminal" },
  recap: { level: 'notify', usage: '/recap [today|standup|week]', text: 'What the agents got done; today if you leave it out' },
  runs: { level: 'notify', usage: '/runs', text: 'Factory runs that are going, and what waits for you at the desk' },
  reply: { level: 'respond', usage: '/reply <n> <text>', text: 'Type the text into a waiting agent and press Enter' },
  continue: { level: 'respond', usage: '/continue <n> <agent>', text: 'Hand a mission that hit its limit to another agent' },
  new: { level: 'operate', usage: '/new <what to do>', text: 'Start a mission in the open project, after you confirm it' },
  saved: { level: 'operate', usage: '/saved', text: 'Saved missions you can launch, numbered' },
  launch: { level: 'operate', usage: '/launch <n>', text: 'Launch a saved mission' },
  stop: { level: 'operate', usage: '/stop <n>', text: "Stop a mission's agent; its folder and work stay" }
}
// /followup was the name in the design doc; it does the same as /reply
const ALIASES: Record<string, string> = { followup: 'reply', start: 'help' }

/** The commands a level allows, as Telegram's menu wants them. */
export const menuCommands = (level: PhoneLevel): { command: string; description: string }[] => [
  ...Object.entries(COMMANDS)
    .filter(([, c]) => allows(level, c.level))
    .map(([command, c]) => ({ command, description: c.text })),
  { command: 'help', description: 'What I can do' }
]

export interface ParsedCommand {
  cmd: string
  args: string[]
  /** everything after the first argument, as typed (a reply's text) */
  rest: string
}

/** "/reply 2 run the tests" → { cmd: 'reply', args: ['2', 'run', …], rest: 'run the tests' }. Null for plain text. */
export function parseCommand(text: string): ParsedCommand | null {
  const m = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim())
  if (!m) return null
  const name = m[1].toLowerCase()
  const tail = (m[2] ?? '').trim()
  const args = tail ? tail.split(/\s+/) : []
  const first = tail.match(/^\S+\s*/)?.[0] ?? ''
  return { cmd: ALIASES[name] ?? name, args, rest: tail.slice(first.length).trim() }
}

export function helpText(level: PhoneLevel, paused: boolean): string {
  const lines = Object.values(COMMANDS)
    .filter((c) => allows(level, c.level))
    .map((c) => `${c.usage}: ${c.text}`)
  const higher = Object.values(COMMANDS).some((c) => !allows(level, c.level))
  return [
    `sldev-io phone control: ${PHONE_LEVELS.find((l) => l.value === level)?.label}${paused ? ' (paused)' : ''}`,
    '',
    ...lines,
    '',
    '<n> is the number from the last /status or /missions list.',
    ...(allows(level, 'respond') ? ["To answer an agent, reply to its alert (Telegram's own Reply)."] : []),
    ...(higher ? ['More commands come with a higher level, set in sldev-io → Settings → Phone.'] : []),
    'Nothing is ever pushed, merged or deleted from here.'
  ].join('\n')
}

// ── message text ────────────────────────────────────────────────

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const ICON: Record<PhoneEventKind, string> = { 'needs-you': '🟠', finished: '✅', failed: '🔴', limit: '⏸', automation: '🔁' }

/** An alert as Telegram HTML: title in bold, the body, and the screen lines in a code block. */
export function telegramText(a: PhoneAlert): string {
  const parts = [`${ICON[a.kind]} <b>${escapeHtml(a.title)}</b>`]
  if (a.body.trim()) parts.push(escapeHtml(maskSecrets(a.body.trim()).slice(0, 600)))
  if (a.screen?.length) parts.push(`<pre>${escapeHtml(a.screen.join('\n'))}</pre>`)
  return parts.join('\n\n')
}

/** The same alert as plain text, for ntfy and webhooks. */
export function plainText(a: PhoneAlert): string {
  return [maskSecrets(a.body.trim()).slice(0, 600), a.screen?.length ? a.screen.join('\n') : ''].filter(Boolean).join('\n\n')
}

/** One message for everything held during quiet hours. */
export function quietSummary(held: PhoneAlert[]): PhoneAlert {
  const shown = held.slice(-15)
  return {
    kind: held.some((a) => a.kind === 'needs-you') ? 'needs-you' : 'finished',
    title: `While quiet hours were on: ${held.length} alert${held.length === 1 ? '' : 's'}`,
    body: [...shown.map((a) => `• ${a.title}`), ...(held.length > shown.length ? [`…and ${held.length - shown.length} more`] : [])].join('\n')
  }
}

/** A list the window sends back for /status, /missions or /saved; main numbers it so commands can say "2". */
export interface PhoneListItem {
  id: string
  line: string
}

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)
const folder = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** /recap's argument; nothing means today, anything unknown null. */
export const recapRange = (arg: string | undefined): RecapRange | null => (arg ? (RECAP_RANGES.find((r) => r.id === arg.toLowerCase())?.id ?? null) : 'today')

const RECAP_MAX = 15

/** A recap short enough for one message. */
export function recapText(r: Recap, range: RecapRange, agentName: (id: string | undefined) => string): string {
  const title = RECAP_RANGES.find((x) => x.id === range)!.label
  if (!r.items.length) return `${title}: no missions.`
  const many = new Set(r.items.map((i) => i.mission.root)).size > 1
  const out = [`${title}: ${r.items.length} mission${r.items.length === 1 ? '' : 's'}${r.files ? `, +${r.insertions} −${r.deletions}` : ''}`]
  // what needs a person first: on a phone the top is what gets read
  const groups = [...RECAP_GROUPS].sort((a, b) => Number(b.id === 'blocked') - Number(a.id === 'blocked'))
  let left = RECAP_MAX
  for (const g of groups) {
    const items = r.items.filter((i) => i.group === g.id).slice(0, left)
    if (!items.length) continue
    left -= items.length
    out.push('', g.title)
    for (const { mission: m, summary } of items) {
      out.push(`• ${cut(m.title, 80)} (${[agentName(m.options.agent), many && folder(m.root)].filter(Boolean).join(', ')})`)
      if (summary) out.push(`  ${cut(summary, 120)}`)
    }
  }
  if (r.items.length > RECAP_MAX) out.push('', `…and ${r.items.length - RECAP_MAX} more`)
  return out.join('\n')
}

/** One mission as /show tells it. Counts of changed files, never their names or contents. */
export function missionText(m: Mission, agentName: string, status: string): string {
  const said = m.reportFrom === 'terminal' ? undefined : firstLine(m.report, 400)
  return [
    m.title,
    `${status} · ${agentName} · ${folder(m.root)}`,
    m.stats?.files ? `${m.stats.files} file${m.stats.files === 1 ? '' : 's'} changed, +${m.stats.insertions} −${m.stats.deletions}` : '',
    said ? `\n${said}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** Factory runs that aren't over: how far each is, and whether it waits for a click (which only the desk can give). */
export function runsText(runs: FactoryRun[]): string {
  const going = runs.filter((r) => r.status === 'running' || r.status === 'paused').sort((a, b) => b.updatedAt - a.updatedAt)
  if (!going.length) return 'No factory runs are going.'
  const lines = going.slice(0, 10).map((r) => {
    const stages = r.recipe.nodes.map((n) => ({ id: n.id, status: r.nodes[n.id]?.status }))
    const names = (s: string): string => stages.filter((n) => n.status === s).map((n) => n.id).join(', ')
    const now = names('approval') ? `waits for you at the desk: ${names('approval')}` : r.status === 'paused' ? 'paused' : names('running') ? `working on ${names('running')}` : 'between stages'
    return `• ${cut(r.intent.trim().split('\n')[0] || r.recipe.name, 80)}\n  ${r.recipe.name} · ${stages.filter((n) => n.status === 'done').length} of ${stages.length} stages done · ${now}`
  })
  return [...lines, ...(going.length > 10 ? [`…and ${going.length - 10} more`] : [])].join('\n')
}

/** What the window answers a phone request with. */
export interface PhoneReply {
  text: string
  items?: PhoneListItem[]
  error?: boolean
  /** the mission it is about, for the buttons under it and for a reply to it */
  mission?: { id: string; title: string; live: boolean; canReply: boolean }
  /** a mission /new described: nothing starts until its Start button is tapped */
  draft?: PhoneDraft
}

/** What Start will start. Fixed when it was shown, so switching projects at the desk can't change it. */
export interface PhoneDraft {
  brief: string
  root: string
  agent: string
}

export type PhoneRequest =
  | { action: 'status' | 'missions' | 'saved' | 'runs' }
  | { action: 'recap'; range: RecapRange }
  | { action: 'show'; id: string }
  | { action: 'new'; brief: string }
  | { action: 'start'; draft: PhoneDraft }
  | { action: 'screen'; id: string }
  | { action: 'approve' | 'deny'; id: string; fingerprint: string }
  | { action: 'reply'; id: string; text: string }
  | { action: 'continue'; id: string; agent: string }
  | { action: 'launch'; id: string }
  | { action: 'stop'; id: string }

/** "2" (from the last list) or the start of an id (4+ characters) → the id; null when it matches nothing or several. */
export function resolveRef(ref: string | undefined, list: string[], all: string[]): string | null {
  if (!ref) return null
  if (/^\d+$/.test(ref)) return list[Number(ref) - 1] ?? null
  if (ref.length < 4) return null
  const hits = all.filter((id) => id.startsWith(ref))
  return hits.length === 1 ? hits[0] : null
}

/** Six digits for /pair, from a source of random numbers (crypto in main). */
export const pairCodeFrom = (n: number): string => String(n % 1_000_000).padStart(6, '0')
