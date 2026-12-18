import { stageMode } from '@shared/agents'
import { specFinished } from '@shared/suggest'
import { parseSpec, parseSplit, specSlug, splitAfter, splitIssueBody, specLine, withMeta, draftSpecPrompt, refineSpecPrompt, splitSpecPrompt, SPECS_DIR, type SpecInfo, type SpecMeta, type SplitItem } from '@shared/specs'
import { TRACKER_LABEL_LOOK, trackerLabels } from '@shared/tracker'
import { createStore, useStore } from './store'
import { getAgent } from './agents'
import { agentPath } from './project'
import { missionEnd, quietly } from './evals'
import { startMission } from './missions'
import { workspace } from './workspace'
import { addItem, board, refreshTracker, updateItem } from './board'

/**
 * Specs' side effects (docs/github-tracker.md, G2; the pure part is src/shared/specs.ts). Draft, Refine and Split are
 * helpers like the review cockpit's: a print-mode agent with the unattended mode, told to write one file under the
 * project's .sldev/runs and change nothing else, carrying `explains` so it stays off the boards and doesn't notify. What
 * it writes is only shown: a draft or refinement is taken in section by section by the person, a split's items are
 * edited and created on a click. Created issues get only the proposed label; making them ready stays the person's.
 */

/** `edit`: not a helper the person started, but the spec as a mission's closing step says it should now read */
export type SpecHelper = 'draft' | 'refine' | 'split' | 'edit'

export interface SpecJob {
  id: string
  root: string
  /** the spec's absolute path */
  path: string
  kind: SpecHelper
  mission: string
  agent: string
  /** what the helper writes: the whole spec (draft, refine) or the split's JSON */
  file: string
  status: 'writing' | 'ready' | 'failed'
  note?: string
  /** the agent's version (draft, refine) or items (split), once it's in */
  text?: string
  items?: SplitItem[]
  /** an edit: the title of the mission (or run stage) that proposed it */
  from?: string
  at: number
}

const HELPER_MS = 20 * 60_000

/** Helpers this window started; not saved (a restart stops print-mode agents anyway, their files stay in .sldev/runs). */
export const specJobs = createStore<{ jobs: SpecJob[]; v: number }>({ jobs: [], v: 0 })

/** Bumped when a spec file changed from here, so lists refresh. */
export const bumpSpecs = (): void => specJobs.set((s) => ({ ...s, v: s.v + 1 }))

export const useSpecJob = (path: string): SpecJob | undefined => useStore(specJobs, (s) => s.jobs.find((j) => j.path === path))

const patchJob = (id: string, patch: Partial<SpecJob>): void => specJobs.set((s) => ({ ...s, jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) }))

export const dismissSpecJob = (id: string): void => specJobs.set((s) => ({ ...s, jobs: s.jobs.filter((j) => j.id !== id) }))

// ── editing a spec: through its open editor when there is one ──────────

/** Open spec editors: a change from a button goes into the editor (so it saves, and the person's typing isn't overwritten). */
const editors = new Map<string, { get: () => string; set: (text: string) => void }>()

export function registerSpecEditor(path: string, e: { get: () => string; set: (text: string) => void }): () => void {
  editors.set(path, e)
  return () => {
    if (editors.get(path) === e) editors.delete(path)
  }
}

/** Changes a spec's text with `f`: in its editor when open, else read and written on disk. */
export async function editSpec(root: string, path: string, f: (text: string) => string): Promise<void> {
  const e = editors.get(path)
  if (e) {
    const next = f(e.get())
    if (next !== e.get()) e.set(next)
    return
  }
  const text = await window.api.specs.read(root, path)
  const next = f(text)
  if (next !== text) await window.api.specs.write(root, path, next)
  bumpSpecs()
}

export const setSpecMeta = (root: string, path: string, patch: Partial<SpecMeta>): Promise<void> => editSpec(root, path, (t) => withMeta(t, patch))

/** The text a helper reads: the editor's when open (what the person sees), else the file. */
const currentText = (root: string, path: string): Promise<string> => {
  const e = editors.get(path)
  return e ? Promise.resolve(e.get()) : window.api.specs.read(root, path)
}

// ── helpers ───────────────────────────────────────────────────────────

const relOf = (root: string, path: string): string => path.slice(root.length).replace(/\\/g, '/').replace(/^\//, '')

/**
 * Starts Draft, Refine or Split on a spec. Resolves when the helper's file is in (or it failed); the job holds the
 * result for the editor to show. One helper per spec at a time.
 */
export async function runSpecHelper(root: string, path: string, kind: SpecHelper, o: { agent?: string; brief?: string; ask?: string; max?: number } = {}): Promise<void> {
  if (specJobs.get().jobs.some((j) => j.path === path && j.status === 'writing')) throw new Error('An agent is already working on this spec')
  const agent = getAgent(o.agent || workspace.get().defaultAgent)
  const text = await currentText(root, path)
  // the helper reads what the person sees, even if the editor hasn't saved it yet
  await window.api.specs.write(root, path, text)
  const id = Date.now().toString(36)
  const dir = `${root}/.sldev/runs/spec-${specSlug(relOf(root, path).split('/').pop()!.replace(/\.md$/i, ''))}-${id}`
  await window.api.factory.prepare(dir)
  const file = `${dir}/${kind === 'split' ? 'items.json' : 'spec.md'}`
  const [specPath, filePath, specsDir] = await Promise.all([agentPath(root, path), agentPath(root, file), agentPath(root, `${root}/${SPECS_DIR}`)])
  const title = (/^#\s+(.+)$/m.exec(parseSpec(text).body)?.[1] ?? 'Untitled spec').trim()
  const linked = !!board.get().settings.find((s) => s.root === root)?.tracker
  const prompt =
    kind === 'draft'
      ? draftSpecPrompt({ title, brief: o.brief ?? '', spec: specPath, file: filePath, specsDir })
      : kind === 'refine'
        ? refineSpecPrompt({ title, spec: specPath, file: filePath, ask: o.ask })
        : splitSpecPrompt({ title, spec: specPath, file: filePath, max: o.max ?? 8, github: linked })
  const name = kind === 'draft' ? 'Draft spec' : kind === 'refine' ? 'Refine spec' : 'Split spec'
  const m = await quietly(() =>
    startMission({
      prompt,
      title: `${name}: ${title}`.slice(0, 60),
      root,
      // it writes one file, so not the read-only mode; the prompt says not to touch anything else
      options: { agent: agent.id, print: true, permissionMode: stageMode(agent, workspace.get().factoryModes) },
      worktree: false,
      kind: { id: 'spec', name, readOnly: true },
      explains: { mission: `spec:${relOf(root, path)}` }
    })
  )
  const job: SpecJob = { id, root, path, kind, mission: m.id, agent: agent.id, file, status: 'writing', at: Date.now() }
  specJobs.set((s) => ({ ...s, jobs: [job, ...s.jobs.filter((j) => j.path !== path)].slice(0, 20) }))
  const end = await missionEnd(m.id, HELPER_MS)
  const out = (await window.api.factory.read(file)) ?? ''
  if (kind === 'split') {
    const items = parseSplit(out)
    patchJob(id, items.length ? { status: 'ready', items } : { status: 'failed', note: end === 'timeout' ? 'It took longer than 20 minutes' : `${agent.name} didn't write any items` })
  } else {
    const ok = /^#\s+\S/m.test(parseSpec(out).body)
    patchJob(id, ok ? { status: 'ready', text: out } : { status: 'failed', note: end === 'timeout' ? 'It took longer than 20 minutes' : `${agent.name} didn't write a spec` })
  }
}

/**
 * A mission's closing step left the spec as it says it should now read: shown in the spec's editor as parts to take in
 * one by one, like a refinement. Nothing is written to the spec until the person takes a part. A helper already working
 * on the spec keeps its place; an edit that changes nothing is dropped.
 */
export async function addSpecEdit(root: string, path: string, text: string, o: { agent: string; from: string }): Promise<void> {
  if (specJobs.get().jobs.some((j) => j.path === path && j.status === 'writing')) return
  const now = await currentText(root, path).catch(() => null)
  if (now === null || !/^#\s+\S/m.test(parseSpec(text).body) || now.trim() === text.trim()) return
  const job: SpecJob = { id: Date.now().toString(36), root, path, kind: 'edit', mission: '', agent: o.agent, file: '', status: 'ready', text, from: o.from, at: Date.now() }
  specJobs.set((s) => ({ ...s, jobs: [job, ...s.jobs.filter((j) => j.path !== path)].slice(0, 20) }))
}

// ── done when everything it was split into is ─────────────────────────

/** building specs whose issues are all closed and cards all Done: they offer `status: done` (never set on their own) */
export const finishedSpecs = createStore<{ paths: string[] }>({ paths: [] })
const finishChecked = new Map<string, number>()
const FINISH_MS = 60_000

export const useSpecFinished = (path: string): boolean => useStore(finishedSpecs, (s) => s.paths.includes(path))

/** Asks gh which of each building spec's issues are still open (at most once a minute per spec) and looks at its cards. */
export async function checkFinished(root: string, list: Array<Pick<SpecInfo, 'path' | 'status' | 'issues' | 'cards'>>): Promise<void> {
  for (const sp of list) {
    const set = (on: boolean): void => {
      const has = finishedSpecs.get().paths.includes(sp.path)
      if (on !== has) finishedSpecs.set((s) => ({ paths: on ? [...s.paths, sp.path] : s.paths.filter((p) => p !== sp.path) }))
    }
    if (sp.status !== 'building') {
      set(false)
      // asked again as soon as it is building
      finishChecked.delete(sp.path)
      continue
    }
    if (Date.now() - (finishChecked.get(sp.path) ?? 0) < FINISH_MS) continue
    finishChecked.set(sp.path, Date.now())
    const openIssues: number[] = []
    try {
      for (let i = 0; i < sp.issues.length; i += 20) openIssues.push(...(await window.api.tracker.open(root, sp.issues.slice(i, i + 20))))
    } catch {
      // gh can't tell: not finished
      openIssues.push(...sp.issues)
    }
    const openCards = board.get().items.filter((c) => c.root === root && c.column !== 'done').map((c) => c.key)
    set(specFinished(sp, { openIssues, openCards }))
  }
}

/** Marking it done (the person's click) also forgets the offer. */
export async function markSpecDone(root: string, path: string): Promise<void> {
  await setSpecMeta(root, path, { status: 'done' })
  finishedSpecs.set((s) => ({ paths: s.paths.filter((p) => p !== path) }))
}

// ── split into issues ─────────────────────────────────────────────────

/**
 * Creates the split's items, in order: GitHub issues labelled proposed on a board linked to its issues, else cards in
 * Proposed. Each one's `after` becomes its `Blocked by:` line (or the card's blockedBy), each body ends with its
 * `Spec:` line, and the spec's front matter gets the numbers and `building`. Stops at the first failure with what was
 * made so far kept (and recorded in the spec).
 */
export async function createSplit(root: string, path: string, items: SplitItem[]): Promise<{ made: number[]; target: 'issues' | 'cards'; error?: string }> {
  const s = board.get().settings.find((x) => x.root === root)
  const rel = relOf(root, path)
  const made: Array<number | undefined> = []
  let error: string | undefined
  if (s?.tracker) {
    const label = trackerLabels(s.tracker).proposed
    try {
      await window.api.tracker.ensureLabels(root, [{ name: label, ...TRACKER_LABEL_LOOK.proposed }])
      for (let i = 0; i < items.length; i++) {
        const body = splitIssueBody(items[i], rel, splitAfter(items, i, made))
        made.push(await window.api.tracker.create(root, items[i].title, body, label))
      }
    } catch (e) {
      error = (e as Error).message.split('\n')[0]
    }
    const numbers = made.filter((n): n is number => n !== undefined)
    if (numbers.length) {
      await setSpecMeta(root, path, { status: 'building', issues: [...new Set([...parseSpec(await currentText(root, path)).meta.issues, ...numbers])] })
      refreshTracker()
    }
    return { made: numbers, target: 'issues', ...(error ? { error } : {}) }
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const card = addItem(root, { title: it.title, body: [it.details.trim(), specLine(rel, it.section)].filter(Boolean).join('\n\n'), labels: it.labels, priority: it.priority, column: 'proposed', by: 'spec' })
    made.push(card.key)
    const blockedBy = splitAfter(items, i, made)
    if (blockedBy.length) updateItem(card.id, { blockedBy })
  }
  const keys = made.filter((n): n is number => n !== undefined)
  await setSpecMeta(root, path, { status: 'building', cards: [...new Set([...parseSpec(await currentText(root, path)).meta.cards, ...keys])] })
  return { made: keys, target: 'cards' }
}
