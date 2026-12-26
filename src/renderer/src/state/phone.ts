import { allAgents } from '@shared/agents'
import { TAIL_ROWS } from '@shared/failover'
import { blockersOf, blockerText, defaultBoardSettings, type BoardItem } from '@shared/board'
import {
  cardLine,
  cardSeen,
  cardText,
  findAnswer,
  fingerprint,
  maskSecrets,
  missionText,
  type PhoneAlert,
  phoneCards,
  type PhoneDraft,
  type PhoneEventKind,
  type PhoneReply,
  type PhoneRequest,
  phoneSettings,
  recapText,
  runsText,
  runsUnattended,
  screenLines,
  stagesLine,
  stillWaits,
  UNATTENDED_OFF,
  waitingStages
} from '@shared/phone'
import { renderKind } from '@shared/missionKinds'
import { newSpecText, parseSpec } from '@shared/specs'
import { buildRecap, recapStart } from '@shared/recap'
import type { Mission } from '@shared/types'
import { basename } from '../lib/paths'
import { terminalTail, writeToTerminal } from '../lib/terminals'
import { getAgent } from './agents'
import { approve as approveCards, board, getItem, startItem, updateItem } from './board'
import { approve as approveStage, checkRecipe, factory, getRun, readRecipes, recipeMissing, startRun } from './factory'
import { getKind } from './missionKinds'
import { continueOnAgent, getMission, isLive, missions, startMission, stopMission, update } from './missions'
import { getSaved, launchSavedById, saved, savedTitle } from './savedMissions'
import { bumpSpecs, runSpecHelper, specJobs } from './specs'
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
const inTime = <T>(p: Promise<T>): Promise<T | null> => Promise.race([p, new Promise<null>((done) => setTimeout(() => done(null), START_WAIT))])

const mayRunUnattended = (): boolean => phoneSettings(workspace.get().phone).unattended
const NO_PROJECT: PhoneReply = { text: 'No project is open in sldev-io.', error: true }
const headline = (brief: string): string => brief.trim().split('\n')[0].slice(0, 60)

// ── factory runs ──

async function draftRun(name: string, root: string, brief: string): Promise<PhoneReply> {
  if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
  const entry = (await readRecipes(root)).recipes.find((r) => r.recipe.name === name)
  if (!entry) return { text: `There's no recipe called "${name}" any more.`, error: true }
  if (!(await window.api.git.isRepo(root))) return { text: `${basename(root)} isn't a git repository, so it can't have factory runs.`, error: true }
  const missing = recipeMissing(entry.recipe, {})
  const problem = missing.length ? `It needs agents that aren't set up here: ${missing.join(', ')}` : checkRecipe(entry.recipe)
  if (problem) return { text: `${name} can't start. ${problem}.`, error: true }
  const base = (await window.api.git.branch(root)) || 'HEAD'
  return {
    text: `${brief}\n\nStart the recipe "${name}" in ${basename(root)}, on a new branch from ${base}?\n${stagesLine(entry.recipe)}\n\nIts agents work without permission prompts, in a worktree of their own.`,
    draft: { type: 'run', brief, root, recipe: name, text: entry.text, base }
  }
}

async function startDraftRun(d: Extract<PhoneDraft, { type: 'run' }>): Promise<PhoneReply> {
  if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
  const entry = (await readRecipes(d.root)).recipes.find((r) => r.recipe.name === d.recipe)
  if (!entry || entry.text !== d.text) return { text: `Not started: the recipe "${d.recipe}" has changed since. Send /run again.`, error: true }
  const title = headline(d.brief)
  const started = startRun({ recipe: entry.recipe, intent: d.brief, root: d.root, base: d.base })
  if (await inTime(started)) return { text: `Started ${d.recipe}: ${title}\nYou'll hear when it waits for you, finishes or fails. /runs shows how far it is.` }
  started.catch((e: Error) => phoneAlert('failed', `Couldn't start: ${title}`, e.message))
  return { text: `Still starting ${d.recipe}: ${title}. /runs shows it once it runs.` }
}

// ── the board ──

const boardOf = (root: string): ReturnType<typeof defaultBoardSettings> => board.get().settings.find((s) => s.root === root) ?? defaultBoardSettings(root)

/** Why this card can't start now, if it can't. */
function cardBlocked(i: BoardItem): string {
  const on = [...blockersOf(i, board.get().items).map(blockerText), ...(i.waitsOn ?? []).map((n) => `issue #${n}`)]
  return on.length ? `It waits for ${on.join(', ')}.` : ''
}

/** A card with what can be done to it, and what that would start. */
function cardReply(i: BoardItem, before = ''): PhoneReply {
  const s = boardOf(i.root)
  const work = i.work ?? s.work
  const off = runsUnattended(work) && !mayRunUnattended()
  const starts = work.type === 'recipe' ? `the recipe "${work.recipe}"` : `a ${work.kind} mission`
  const blocked = cardBlocked(i)
  const seen = cardSeen(i)
  const notes = [blocked]
  const buttons: PhoneReply['buttons'] = []
  if (i.refining) notes.push('An agent is rewriting it right now.')
  else if (i.column === 'proposed') {
    notes.push(s.pickup ? `Pick-up is on: once approved, ${starts} starts on its own when it's this card's turn.` : 'Pick-up is off: approving it starts nothing yet.')
    if (!s.pickup || !off) buttons.push({ text: 'Approve', request: { action: 'approve-card', card: i.id, seen } })
  } else if (i.column === 'ready' && !blocked) {
    notes.push(`Starting it runs ${starts}.`)
    if (!off) buttons.push({ text: 'Start now', request: { action: 'start-card', card: i.id, seen } })
  }
  if (off && (i.column === 'ready' ? !blocked : i.column === 'proposed' && s.pickup)) notes.push(UNATTENDED_OFF)
  return { text: [before, cardText(i), notes.filter(Boolean).join('\n')].filter(Boolean).join('\n\n'), buttons }
}

async function onCard(r: Extract<PhoneRequest, { card: string }>): Promise<PhoneReply> {
  const i = getItem(r.card)
  if (!i) return { text: 'That card is gone.', error: true }
  if (r.action === 'card') return cardReply(i)
  // what's approved or started is the card that was read, not one rewritten or moved since
  if (cardSeen(i) !== r.seen || i.refining) return cardReply(i, 'Not done: the card has changed since. This is how it reads now:')
  if (i.column !== (r.action === 'approve-card' ? 'proposed' : 'ready')) return cardReply(i, 'Not done: the card has moved since.')
  const s = boardOf(i.root)
  if (runsUnattended(i.work ?? s.work) && !mayRunUnattended() && (r.action === 'start-card' || s.pickup)) return { text: UNATTENDED_OFF, error: true }
  if (r.action === 'approve-card') {
    approveCards([i.id])
    updateItem(i.id, { note: 'Approved from your phone' })
    return s.pickup ? { text: `Approved #${i.key} ${i.title}. Pick-up starts it when it's its turn.` } : cardReply(getItem(i.id)!, 'Approved.')
  }
  const blocked = cardBlocked(i)
  if (blocked) return { text: `Not started. ${blocked}`, error: true }
  // startItem reports on the card, never by throwing
  const started = startItem(i.id).then(() => getItem(i.id))
  const now = await inTime(started)
  const outcome = (c: BoardItem | undefined): PhoneReply =>
    c?.column === 'backlog' ? { text: `Couldn't start #${i.key} ${i.title}: ${c.note ?? 'unknown reason'}. It's in Backlog now.`, error: true } : { text: `Started #${i.key} ${i.title}.` }
  if (now) return outcome(now)
  void started.then((c) => c?.column === 'backlog' && phoneAlert('failed', `Couldn't start #${i.key} ${i.title}`, c.note ?? ''))
  return { text: `Still starting #${i.key} ${i.title}. /board and /status show how it goes.` }
}

// ── specs ──

async function startSpec(d: { brief: string; root: string; agent: string }): Promise<PhoneReply> {
  if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
  const title = headline(d.brief)
  const path = await window.api.specs.create(d.root, title, newSpecText(title, d.brief))
  bumpSpecs()
  // it takes minutes: the answer is an alert, and the draft waits in the spec's editor to be taken in
  void runSpecHelper(d.root, path, 'draft', { agent: d.agent, brief: d.brief }).then(
    () => {
      const job = specJobs.get().jobs.find((j) => j.path === path)
      if (job?.status !== 'ready') return phoneAlert('failed', `No spec draft: ${title}`, job?.note ?? 'The agent stopped')
      const sections = (parseSpec(job.text ?? '').body.match(/^## /gm) ?? []).length
      phoneAlert('finished', `Spec drafted: ${title}`, `${sections} sections to read at your desk: Notes → Specs. Nothing is agreed until you take them in.`)
    },
    (e: Error) => phoneAlert('failed', `No spec draft: ${title}`, e.message)
  )
  return { text: `${getAgent(d.agent).name} is drafting "${title}". You'll get a message when it's ready to read at your desk (Notes → Specs). Keep sldev-io open until you've read it.` }
}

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
  if (r.action === 'runs') {
    const { runs } = factory.get()
    const waits = mayRunUnattended() ? waitingStages(runs) : []
    return { text: runsText(runs), buttons: waits.map((stage) => ({ text: `Approve ${stage.node}: ${headline(getRun(stage.run)!.intent)}…`.slice(0, 60), request: { action: 'stage', stage } })) }
  }
  if (r.action === 'stage' || r.action === 'approve-stage') {
    const { stage } = r
    const run = getRun(stage.run)
    if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
    if (!run || !stillWaits(factory.get().runs, stage)) return { text: `${stage.node} isn't waiting for that approval any more. /runs shows how far it is.`, error: true }
    if (r.action === 'stage') {
      const next = run.recipe.nodes.filter((n) => n.needs.includes(stage.node)).map((n) => n.id)
      return {
        text: `Approve ${stage.node} of ${run.recipe.name}?\n${headline(run.intent)}\n\nWhat it wrote stays on your computer, so this approves it unread.${next.length ? ` Next: ${next.join(', ')}.` : ''}`,
        buttons: [{ text: `Approve ${stage.node}`, request: { action: 'approve-stage', stage } }]
      }
    }
    await approveStage(stage.run, stage.node, 'Approved from your phone')
    return { text: `Approved ${stage.node}: ${headline(run.intent)}` }
  }
  if (r.action === 'recipes') {
    if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
    const root = workspace.get().rootFolder
    if (!root) return NO_PROJECT
    const { recipes } = await readRecipes(root)
    return { text: `Recipes in ${basename(root)}. Tap a number to start one:`, items: recipes.slice(0, 20).map(({ recipe: x }) => ({ id: x.name, line: `${x.name}${x.description ? `: ${x.description.slice(0, 100)}` : ''}`, request: { action: 'recipe', recipe: x.name, root } })) }
  }
  if (r.action === 'recipe') return { text: `What should "${r.recipe}" do in ${basename(r.root)}? Send it as your next message.`, next: { action: 'draft-run', recipe: r.recipe, root: r.root } }
  if (r.action === 'draft-run') return draftRun(r.recipe, r.root, r.brief)
  if (r.action === 'board') {
    const root = workspace.get().rootFolder
    if (!root) return NO_PROJECT
    const items = board.get().items
    const count = (c: BoardItem['column']): number => items.filter((i) => i.root === root && i.column === c).length
    const cards = phoneCards(items, root)
    return {
      text: `Board of ${basename(root)}: ${count('proposed')} to approve, ${count('ready')} ready, ${count('progress')} in progress, ${count('review')} in review.${cards.length ? '' : ' Nothing to approve or start.'}`,
      items: cards.map((i) => ({ id: i.id, line: cardLine(i), request: { action: 'card', card: i.id } }))
    }
  }
  if ('card' in r) return onCard(r)
  if (r.action === 'specs') {
    const root = workspace.get().rootFolder
    if (!root) return NO_PROJECT
    const list = await window.api.specs.list(root)
    return { text: list.length ? [`Specs in ${basename(root)}:`, ...list.slice(0, 20).map((x) => `• ${x.title} · ${x.status}`)].join('\n') : `No specs in ${basename(root)} yet. /spec <idea> has an agent draft one.` }
  }
  if (r.action === 'draft-spec') {
    if (!mayRunUnattended()) return { text: UNATTENDED_OFF, error: true }
    const root = workspace.get().rootFolder
    if (!root) return NO_PROJECT
    const agent = getAgent(workspace.get().defaultAgent)
    return {
      text: `${r.brief}\n\nHave ${agent.name} draft a spec for this in ${basename(root)}?\n\nIt reads the project and writes the draft to a file, without permission prompts. You read and agree it at your desk.`,
      draft: { type: 'spec', brief: r.brief, root, agent: agent.id }
    }
  }
  if (r.action === 'new') {
    const root = workspace.get().rootFolder
    if (!root) return NO_PROJECT
    // always its own worktree: nobody is at the desk to see it change the checkout
    if (!(await window.api.git.isRepo(root))) return { text: `${basename(root)} isn't a git repository, so a mission can't get its own worktree. Start this one at the desk.`, error: true }
    const agent = getAgent(workspace.get().defaultAgent)
    return { text: `${r.brief}\n\nStart this with ${agent.name} in ${basename(root)}, in a new worktree?`, draft: { type: 'mission', brief: r.brief, root, agent: agent.id } }
  }
  if (r.action === 'start') {
    if (r.draft.type === 'run') return startDraftRun(r.draft)
    if (r.draft.type === 'spec') return startSpec(r.draft)
    const { brief, root, agent } = r.draft
    const kind = getKind('build')
    const title = headline(brief)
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
    const m = await inTime(started)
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
    (r) =>
      window.api.phone.reply(id, {
        ...r,
        text: maskSecrets(r.text),
        ...(r.items ? { items: r.items.map((i) => ({ ...i, line: maskSecrets(i.line) })) } : {}),
        ...(r.buttons ? { buttons: r.buttons.map((b) => ({ ...b, text: maskSecrets(b.text) })) } : {})
      }),
    (e: Error) => window.api.phone.reply(id, { text: `That didn't work: ${e.message}`, error: true })
  )
})
