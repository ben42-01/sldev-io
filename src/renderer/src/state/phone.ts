import { allAgents } from '@shared/agents'
import { TAIL_ROWS } from '@shared/failover'
import {
  findAnswer,
  fingerprint,
  maskSecrets,
  missionText,
  type PhoneAlert,
  type PhoneEventKind,
  type PhoneReply,
  type PhoneRequest,
  recapText,
  runsText,
  screenLines
} from '@shared/phone'
import { renderKind } from '@shared/missionKinds'
import { buildRecap, recapStart } from '@shared/recap'
import type { Mission } from '@shared/types'
import { basename } from '../lib/paths'
import { terminalTail, writeToTerminal } from '../lib/terminals'
import { getAgent } from './agents'
import { factory } from './factory'
import { getKind } from './missionKinds'
import { continueOnAgent, getMission, isLive, missions, startMission, stopMission, update } from './missions'
import { getSaved, launchSavedById, saved, savedTitle } from './savedMissions'
import { workspace } from './workspace'

/**
 * The window's side of the phone channel (src/shared/phone.ts): it builds alerts from what it knows about a mission,
 * and answers the paired chat's commands, since missions and terminals live here. Main decides whether an alert goes
 * out (channels, away time, quiet hours) and talks to Telegram.
 */

const screenOf = (m: Mission): string[] => {
  const panel = missions.get().panels[m.id]
  return panel ? screenLines(terminalTail(panel, TAIL_ROWS), 40) : []
}

/** a numbered menu on screen (Claude's or Codex's dialog): typed text would move through it, so no Reply */
const MENU = /^\s*(?:[❯›>]\s*)?\d\.\s+\S/

/** The prompt on screen this mission's agent can be answered on, if any, and its fingerprint. */
export function askOnScreen(m: Mission, lines = screenOf(m)): { fingerprint: string; keys: { approve: string; deny: string } } | null {
  if (m.status !== 'needs-input') return null
  const spec = findAnswer(lines, getAgent(m.options.agent).answers ?? [])
  return spec ? { fingerprint: fingerprint(lines), keys: { approve: spec.approve, deny: spec.deny } } : null
}

const canReply = (m: Mission, lines: string[]): boolean =>
  !!missions.get().panels[m.id] && (m.status === 'waiting' || (m.status === 'needs-input' && !lines.slice(-8).some((l) => MENU.test(l))))

/** Called next to every desktop notification of a mission. */
export function phoneMissionAlert(sent: Mission, kind: PhoneEventKind, title: string, body: string): void {
  if (sent.factory || sent.eval || sent.explains || sent.delegate) return
  // a hook can arrive before its dialog is drawn: read the screen a moment later, and only if nothing moved on
  setTimeout(() => {
    const m = getMission(sent.id)
    if (m && m.status === sent.status) send(m, kind, title, body)
  }, 800)
}

function send(m: Mission, kind: PhoneEventKind, title: string, body: string): void {
  const lines = screenOf(m)
  const ask = askOnScreen(m, lines)
  const a: PhoneAlert = {
    kind,
    title,
    body,
    missionId: m.id,
    status: m.status,
    screen: lines.slice(kind === 'failed' ? -12 : -8),
    ...(ask ? { ask: { fingerprint: ask.fingerprint } } : {}),
    canReply: canReply(m, lines)
  }
  window.api.phone.alert(a)
}

export function phoneAlert(kind: PhoneEventKind, title: string, body: string): void {
  window.api.phone.alert({ kind, title, body })
}

// ── commands from the paired chat ────────────────────────────────

const STATUS_WORD: Record<string, string> = { starting: 'starting', working: 'working', waiting: 'ready for you', 'needs-input': 'NEEDS YOU', ended: 'ended', failed: 'failed', done: 'done' }

const line = (m: Mission): string => `${m.title} · ${getAgent(m.options.agent).name} · ${STATUS_WORD[m.status] ?? m.status}`

/** Missions the phone sees: not factory stages, evals, review helpers or a Lead's workers. */
const visible = (): Mission[] => missions.get().list.filter((m) => !m.factory && !m.eval && !m.explains && !m.delegate)

function trail(id: string, action: string): void {
  const m = getMission(id)
  if (!m) return
  update(id, { remote: [...(m.remote ?? []).slice(-19), { at: Date.now(), action }], activity: `${action} (from your phone)`, activityAt: Date.now() })
}

/** Starting can take minutes (a big worktree, a cold container) and main waits 30 s: past this, say it's still going. */
const START_WAIT = 20_000

async function answer(r: PhoneRequest): Promise<PhoneReply> {
  if (r.action === 'status') {
    const live = visible().filter((m) => isLive(m.status))
    if (!live.length) return { text: 'Nothing is running.' }
    return { text: `${live.length} live:`, items: live.map((m) => ({ id: m.id, line: line(m) })) }
  }
  if (r.action === 'missions') {
    const last = [...visible()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10)
    if (!last.length) return { text: 'No missions yet.' }
    return { text: 'Last missions:', items: last.map((m) => ({ id: m.id, line: line(m) })) }
  }
  if (r.action === 'saved') {
    const list = saved.get().list.slice(0, 15)
    if (!list.length) return { text: 'No saved missions. Save one with "Save for later" in the New mission form.' }
    return { text: 'Saved missions:', items: list.map((s) => ({ id: s.id, line: `${savedTitle(s)} · ${getAgent(s.options.agent || workspace.get().defaultAgent).name}` })) }
  }
  if (r.action === 'launch') {
    const s = getSaved(r.id)
    if (!s) return { text: 'That saved mission is gone.', error: true }
    await launchSavedById(r.id)
    return { text: `Launched: ${savedTitle(s)}` }
  }
  if (r.action === 'recap') {
    const now = Date.now()
    return { text: recapText(buildRecap(visible(), recapStart(r.range, now), now), r.range, (id) => getAgent(id).name) }
  }
  if (r.action === 'runs') return { text: runsText(factory.get().runs) }
  if (r.action === 'new') {
    const root = workspace.get().rootFolder
    if (!root) return { text: 'No project is open in sldev-io.', error: true }
    // always its own worktree: nobody is at the desk to see it change the checkout
    if (!(await window.api.git.isRepo(root))) return { text: `${basename(root)} isn't a git repository, so a mission can't get its own worktree. Start this one at the desk.`, error: true }
    const agent = getAgent(workspace.get().defaultAgent)
    return { text: `${r.brief}\n\nStart this with ${agent.name} in ${basename(root)}, in a new worktree?`, draft: { brief: r.brief, root, agent: agent.id } }
  }
  if (r.action === 'start') {
    const { brief, root, agent } = r.draft
    const kind = getKind('build')
    const title = brief.trim().split('\n')[0].slice(0, 60)
    const started = startMission({
      prompt: renderKind(kind, { title, brief, criteria: '', worktree: true }),
      brief,
      title,
      root,
      options: { agent },
      worktree: true,
      kind: { id: kind.id, name: kind.name, readOnly: kind.readOnly }
    }).then((m) => {
      trail(m.id, 'Started')
      return m
    })
    const m = await Promise.race([started, new Promise<null>((done) => setTimeout(() => done(null), START_WAIT))])
    if (m) return { text: `Started: ${title}`, mission: { id: m.id, title, live: true, canReply: false } }
    started.catch((e: Error) => phoneAlert('failed', `Couldn't start: ${title}`, e.message))
    return { text: `Still starting: ${title}. /status shows it once it runs.` }
  }

  if (!('id' in r)) return { text: 'Unknown request.', error: true }
  const m = getMission(r.id)
  if (!m) return { text: 'That mission is gone.', error: true }
  const panel = missions.get().panels[m.id]

  const about = (): PhoneReply['mission'] => ({ id: m.id, title: m.title, live: !!panel && isLive(m.status), canReply: canReply(m, screenOf(m)) })

  switch (r.action) {
    case 'show':
      return { text: missionText(m, getAgent(m.options.agent).name, STATUS_WORD[m.status] ?? m.status), mission: about() }
    case 'screen': {
      const lines = screenOf(m).slice(-30)
      return { text: lines.length ? `${line(m)}\n\n${lines.join('\n')}` : `${line(m)}\n\nIts terminal isn't open.`, mission: about() }
    }
    case 'approve':
    case 'deny': {
      const ask = askOnScreen(m)
      // the screen must still show the question the alert showed: a tap never lands on a later one
      if (!panel || !ask || ask.fingerprint !== r.fingerprint) return { text: `Not sent: ${m.title} isn't showing that question any more. Send /screen to see what it shows now.`, error: true }
      writeToTerminal(panel, r.action === 'approve' ? ask.keys.approve : ask.keys.deny)
      trail(m.id, r.action === 'approve' ? 'Approved' : 'Denied')
      return { text: `${r.action === 'approve' ? 'Approved' : 'Denied'}: ${m.title}` }
    }
    case 'reply': {
      const lines = screenOf(m)
      if (!panel || !isLive(m.status) || !canReply(m, lines)) {
        return { text: `Not sent: ${m.title} isn't waiting for a message${m.status === 'needs-input' ? ' (it shows a menu: use Approve or Deny)' : ''}.`, error: true }
      }
      // one line: a newline in the middle would send half of it
      writeToTerminal(panel, `${r.text.replace(/\s*\n\s*/g, ' ').trim()}\r`)
      trail(m.id, 'Replied')
      return { text: `Sent to ${m.title}.` }
    }
    case 'continue': {
      const to = allAgents(workspace.get().customAgents).find((a) => a.id === r.agent)
      if (!to) return { text: `No agent called "${r.agent}". Try one of: ${allAgents(workspace.get().customAgents).map((a) => a.id).join(', ')}`, error: true }
      if (!m.limited) return { text: `${m.title} hasn't hit a usage limit.`, error: true }
      if (m.continuedBy) return { text: `${m.title} was already continued.`, error: true }
      trail(m.id, `Continued on ${to.name}`)
      await continueOnAgent(m.id, to.id)
      return { text: `${m.title} continues on ${to.name}.` }
    }
    case 'stop': {
      if (!panel || !isLive(m.status)) return { text: `${m.title} isn't running.`, error: true }
      stopMission(m.id)
      trail(m.id, 'Stopped')
      return { text: `Stopped ${m.title}. Its folder and work are kept.` }
    }
  }
}

window.api.phone.onRequest(({ id, request }) => {
  answer(request).then(
    (r) => window.api.phone.reply(id, { ...r, text: maskSecrets(r.text) }),
    (e: Error) => window.api.phone.reply(id, { text: `That didn't work: ${e.message}`, error: true })
  )
})
