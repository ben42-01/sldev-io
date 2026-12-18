import { checkSuggestion, parseClosing, suggestionBody, suggestionDraft, SUGGEST_MAX, type Suggestion, type SuggestionSource } from '@shared/suggest'
import { TRACKER_LABEL_LOOK, trackerLabels } from '@shared/tracker'
import type { Mission } from '@shared/types'
import { addItem, board, refreshTracker } from './board'
import { factory } from './factory'
import { getMission, missions, update } from './missions'
import { addSpecEdit } from './specs'

/**
 * Suggested issues (docs/github-tracker.md, G3; the pure part is src/shared/suggest.ts). An agent's sldev_suggest_issue
 * comes here from main, and so do the suggestions in a closing step's JSON file. On a board linked to GitHub each becomes
 * an issue with only the proposed label, else a card in Proposed; nothing here ever writes the ready label or moves a
 * card past Proposed, so the loop can't feed pick-up itself. At most SUGGEST_MAX per mission, and one already open
 * (an issue or a card with the same title) is refused.
 */

type Answer = { text?: string; error?: string }

window.api.suggest.onRequest((r) => {
  const s = suggestionDraft(r.args)
  void (s ? fileSuggestion(r.mission, s) : Promise.resolve<Answer>({ error: 'title is empty' }))
    .catch((e: Error): Answer => ({ error: e.message.split('\n')[0] }))
    .then((a) => window.api.suggest.reply(r.id, a))
})

/** one suggestion at a time per project, so two calls at once can't both pass the cap or the duplicate check */
const queue = new Map<string, Promise<unknown>>()
/** titles suggested on GitHub this session, in case the issue list doesn't show a new issue yet */
const madeHere = new Map<string, Array<{ title: string; ref: string }>>()

export function fileSuggestion(missionId: string, s: Suggestion): Promise<Answer> {
  const root = getMission(missionId)?.root ?? ''
  const next = (queue.get(root) ?? Promise.resolve()).then(() => file(missionId, s))
  queue.set(root, next.catch(() => undefined))
  return next
}

/** Who made it and where: the agent and its mission, or the factory run and stage. */
export function sourceOf(m: Mission): SuggestionSource {
  const agent = m.options.agent ?? 'claude'
  if (m.factory) {
    const run = factory.get().runs.find((r) => r.id === m.factory!.run)
    return { agent, title: run?.recipe.name ?? 'factory run', mission: m.id, run: m.factory.run, stage: m.factory.node }
  }
  return { agent, title: m.title, mission: m.id }
}

async function file(missionId: string, s: Suggestion): Promise<Answer> {
  const m = getMission(missionId)
  if (!m) return { error: 'This mission is gone.' }
  const settings = board.get().settings.find((x) => x.root === m.root)
  const cards = board.get().items.filter((i) => i.root === m.root && i.column !== 'done').map((i) => ({ title: i.title, ref: `Card #${i.key}` }))
  const open = settings?.tracker
    ? [...(await window.api.tracker.titles(m.root)).map((x) => ({ title: x.title, ref: `Issue #${x.number}` })), ...(madeHere.get(m.root) ?? []), ...cards]
    : cards
  const why = checkSuggestion(s, { made: m.suggested?.length ?? 0, open })
  if (why) return { error: why }
  const src = sourceOf(m)
  if (settings?.tracker) {
    const label = trackerLabels(settings.tracker).proposed
    await window.api.tracker.ensureLabels(m.root, [{ name: label, ...TRACKER_LABEL_LOOK.proposed }])
    const n = await window.api.tracker.create(m.root, s.title, suggestionBody(s, src, { blockedByLine: true }), label)
    madeHere.set(m.root, [...(madeHere.get(m.root) ?? []), { title: s.title, ref: `Issue #${n}` }].slice(-50))
    took(m.id, `#${n}`)
    // the tracker poll brings it onto the board, in Proposed
    refreshTracker()
    return { text: `Suggested as issue #${n}, labelled ${label}. A person decides whether an agent works on it. ${left(m.id)}` }
  }
  const keys = new Set(board.get().items.filter((i) => i.root === m.root).map((i) => i.key))
  const card = addItem(m.root, { title: s.title, body: suggestionBody(s, src, { blockedByLine: false }), labels: [], priority: 'normal', column: 'proposed', by: src.agent, blockedBy: s.blockedBy.filter((k) => keys.has(k)) })
  took(m.id, `card ${card.key}`)
  return { text: `Filed as card #${card.key} in Proposed. A person decides whether an agent works on it. ${left(m.id)}` }
}

function took(id: string, ref: string): void {
  update(id, { suggested: [...(getMission(id)?.suggested ?? []), ref] })
}

const left = (id: string): string => {
  const n = SUGGEST_MAX - (getMission(id)?.suggested?.length ?? 0)
  return n > 0 ? `You can suggest ${n} more.` : 'That was your last suggestion for this mission.'
}

// ── the closing step's files ──────────────────────────────────────────

/** the status each closing mission was last looked at in, so a file is read once per stop, not on every store change */
const lastSeen = new Map<string, string>()
const reading = new Set<string>()

/**
 * A mission with a "Lessons and suggestions" closing step stopped: an agent without the sldev tools left its lessons and
 * suggestions in a JSON file, and any agent may have left the spec as it should now read. Lessons go to the project
 * memory, suggestions through fileSuggestion (cap and duplicate check included), a spec edit to the spec's editor as
 * parts to take in. Read once: a mission still waiting with nothing written is looked at again when it next stops.
 */
function followClosing(): void {
  for (const m of missions.get().list) {
    const c = m.closing
    if (!c || c.taken || reading.has(m.id)) continue
    const ended = m.status === 'ended' || m.status === 'failed'
    if (!ended && m.status !== 'waiting') continue
    if (lastSeen.get(m.id) === m.status) continue
    lastSeen.set(m.id, m.status)
    reading.add(m.id)
    void take(m, ended).finally(() => reading.delete(m.id))
  }
}

async function take(m: Mission, ended: boolean): Promise<void> {
  const c = m.closing!
  const [json, spec] = await Promise.all([c.file ? window.api.factory.read(c.file) : null, c.spec ? window.api.factory.read(c.spec.file) : null])
  if (json === null && spec === null && !ended) return
  update(m.id, { closing: { ...c, taken: true } })
  const found = json ? parseClosing(json) : { lessons: [], suggestions: [] }
  for (const l of found.lessons) await window.api.memory.remember(m.root, l.note, `${m.options.agent ?? 'claude'}, closing step of "${m.title}"`, l.paths).catch(() => undefined)
  for (const s of found.suggestions) await fileSuggestion(m.id, s).catch(() => undefined)
  if (spec?.trim() && c.spec) await addSpecEdit(m.root, c.spec.path, spec, { agent: m.options.agent ?? 'claude', from: m.title }).catch(() => undefined)
}

missions.subscribe(followClosing)
