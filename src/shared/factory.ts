import { parse, parseDocument } from 'yaml'
import type { AgentProfile, ClaudeAsset, WorktreeInfo } from './types'

/**
 * Software Factory: a recipe is a graph of nodes. An agent node is a mission, a run node runs
 * commands, a pr node opens the pull request. A node starts when everything in `needs` is done;
 * without `needs` it follows the node above it. This file is the pure part: parsing, validation,
 * placeholders, layout and the run state machine. Side effects live in the renderer's factory store.
 */

export interface RecipeNode {
  id: string
  kind: 'agent' | 'run' | 'pr'
  needs: string[]
  /** agent nodes: profile name, CLI id or "Profile@cli"; several = bake-off */
  agents: string[]
  /** agent nodes: run this skill (a SKILL.md or command); the prompt becomes its arguments */
  skill?: string
  /**
   * agent nodes: the "Lessons and suggestions" stage (src/shared/suggest.ts): it looks back at the run's work, changes no
   * project files, saves lessons to the memory and suggests issues; its prompt, if any, is added to that
   */
  lessons?: boolean
  prompt: string
  /** normal session instead of print mode; finishes with a Done click */
  interactive: boolean
  /** agent nodes: the CLI's model, reasoning effort and approval mode (its own values, as in the mission form) */
  model?: string
  effort?: string
  mode?: string
  /** bake-offs: model, effort and mode per agent spec, set in the run form (wins over the three above) */
  perAgent?: Record<string, StageAgentChoice>
  /** run nodes: shell commands, run in order */
  run: string[]
  onFail?: { retry: string[]; max: number }
  /** wait for a human after the node finishes */
  approve: boolean
  /** ask for approval when the run's diff grows past this many changed lines */
  maxDiff?: number
  pr?: { title: string; body: string }
}

export interface Recipe {
  name: string
  description: string
  intake: 'prompt' | 'issue'
  nodes: RecipeNode[]
  /** command that prepares a fresh worktree (installs dependencies); unset = detected, false = none */
  setup?: string | false
  /** file it came from; unset for built-ins */
  path?: string
}

export type ParseResult = { recipe: Recipe; error?: undefined } | { recipe?: undefined; error: string }

const list = (v: unknown): string[] => (v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

export function parseRecipe(text: string, path?: string): ParseResult {
  let doc: Record<string, unknown>
  try {
    doc = parse(text) as Record<string, unknown>
  } catch (e) {
    return { error: `YAML: ${(e as Error).message.split('\n')[0]}` }
  }
  if (!doc || typeof doc !== 'object') return { error: 'A recipe is a YAML mapping with name and stages' }
  const name = typeof doc.name === 'string' ? doc.name.trim() : ''
  if (!name) return { error: 'The recipe needs a name' }
  const stages = doc.stages
  if (!Array.isArray(stages) || !stages.length) return { error: 'The recipe needs at least one stage' }

  const nodes: RecipeNode[] = []
  for (const [i, raw] of stages.entries()) {
    const s = (raw ?? {}) as Record<string, unknown>
    const id = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `stage-${i + 1}`
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return { error: `Stage id "${id}": use letters, digits, - and _` }
    if (nodes.some((n) => n.id === id)) return { error: `Two stages are called "${id}"` }
    const agents = list(s.agent)
    const run = list(s.run)
    const skill = typeof s.skill === 'string' && s.skill.trim() ? s.skill.trim().replace(/^\//, '') : undefined
    const isPr = s.pr !== undefined && s.pr !== false
    const lessons = s.lessons === true
    if (lessons && skill) return { error: `Stage "${id}": a lessons stage writes its own prompt, so it can't run a skill` }
    // a stage with only a prompt (or lessons: true), or a skill without an agent, runs on the default agent (filled in when the run starts)
    const promptOnly = !agents.length && !skill && !run.length && !isPr && ((typeof s.prompt === 'string' && !!s.prompt.trim()) || lessons)
    const kinds = [agents.length > 0 || !!skill || promptOnly, run.length > 0, isPr].filter(Boolean).length
    if (kinds !== 1) return { error: `Stage "${id}": give exactly one of agent (or skill), run or pr` }
    const kind: RecipeNode['kind'] = agents.length || skill || promptOnly ? 'agent' : run.length ? 'run' : 'pr'
    if (lessons && kind !== 'agent') return { error: `Stage "${id}": lessons: true is an agent stage, without run or pr` }
    if (lessons && agents.length > 1) return { error: `Stage "${id}": a lessons stage runs one agent, not a bake-off` }
    if (kind === 'agent' && !skill && !lessons && (typeof s.prompt !== 'string' || !s.prompt.trim())) return { error: `Stage "${id}": an agent stage needs a prompt or a skill` }
    const needs = s.needs === undefined ? (nodes.length ? [nodes[nodes.length - 1].id] : []) : list(s.needs)
    for (const n of needs) if (!nodes.some((x) => x.id === n)) return { error: `Stage "${id}" needs "${n}", which isn't defined above it` }
    let onFail: RecipeNode['onFail']
    if (s.onFail) {
      const f = s.onFail as Record<string, unknown>
      const retry = list(f.retry)
      if (!retry.length) return { error: `Stage "${id}": onFail needs retry: <stage>` }
      for (const r of retry) if (!nodes.some((x) => x.id === r)) return { error: `Stage "${id}" retries "${r}", which isn't defined above it` }
      onFail = { retry, max: Math.max(1, Math.min(10, Number(f.max ?? 2) || 2)) }
    }
    const pr = s.pr && typeof s.pr === 'object' ? (s.pr as Record<string, unknown>) : {}
    nodes.push({
      id,
      kind,
      needs,
      agents,
      skill,
      ...(lessons ? { lessons: true } : {}),
      // a skill stage without a prompt gets the run's intent as its arguments
      prompt: typeof s.prompt === 'string' && s.prompt.trim() ? s.prompt.trim() : skill ? '{intent}' : '',
      interactive: s.interactive === true,
      model: str(s.model),
      effort: str(s.effort),
      mode: str(s.mode),
      run,
      onFail,
      approve: s.gate === 'approve',
      maxDiff: typeof s.maxDiff === 'number' && s.maxDiff > 0 ? s.maxDiff : undefined,
      pr: kind === 'pr' ? { title: typeof pr.title === 'string' ? pr.title : '{intent}', body: typeof pr.body === 'string' ? pr.body : '' } : undefined
    })
  }
  return {
    recipe: {
      name,
      description: typeof doc.description === 'string' ? doc.description.trim() : '',
      intake: doc.intake === 'issue' ? 'issue' : 'prompt',
      nodes,
      setup: doc.setup === false || doc.setup === 'none' ? false : typeof doc.setup === 'string' && doc.setup.trim() ? doc.setup.trim() : undefined,
      path
    }
  }
}

// ── choosing agents and skills per run ───────────────────────────

/** What the run form changes on one agent stage: another agent or profile, a skill instead of the prompt, or neither. */
/** A model, effort and approval mode for one agent; '' = that agent's default. */
export interface StageAgentChoice {
  model?: string
  effort?: string
  mode?: string
}

export interface StageOverride {
  agent?: string
  /** a skill name; '' = the recipe's own prompt even if it names a skill */
  skill?: string
  /** '' = the agent's default, even if the recipe names one */
  model?: string
  effort?: string
  mode?: string
  /** a session you can watch and type into (finishes with Done), instead of print mode */
  interactive?: boolean
  /** bake-offs: choices per agent spec */
  perAgent?: Record<string, StageAgentChoice>
}

const pickOpt = (o: string | undefined, recipe: string | undefined): string | undefined => (o === undefined ? recipe : o || undefined)

/** The recipe with the run form's choices applied. Skill stages without an agent get the default one. */
export function applyOverrides(r: Recipe, overrides: Record<string, StageOverride>, defaultAgent: string): Recipe {
  return {
    ...r,
    nodes: r.nodes.map((n) => {
      if (n.kind !== 'agent') return n
      const o = overrides[n.id] ?? {}
      const agents = o.agent ? [o.agent] : n.agents.length ? n.agents : [defaultAgent]
      const skill = o.skill === undefined ? n.skill : o.skill || undefined
      // a model or mode belongs to one CLI: picking another agent drops the recipe's
      const theirs = !o.agent
      return {
        ...n,
        agents,
        skill,
        model: pickOpt(o.model, theirs ? n.model : undefined),
        effort: pickOpt(o.effort, theirs ? n.effort : undefined),
        mode: pickOpt(o.mode, theirs ? n.mode : undefined),
        interactive: o.interactive ?? n.interactive,
        perAgent: o.perAgent ? { ...n.perAgent, ...o.perAgent } : n.perAgent
      }
    })
  }
}

/**
 * The recipe text with the same choices written into it, comments kept, for "save as a project
 * recipe". The name gets a suffix so it doesn't shadow the original.
 */
export function recipeTextWithOverrides(text: string, overrides: Record<string, StageOverride>, suffix: string): string {
  const doc = parseDocument(text)
  const stages = doc.get('stages', true) as { items?: unknown[] } | undefined
  const items = (stages?.items ?? []) as Array<{ get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void }>
  items.forEach((item, i) => {
    const id = String(item.get('id') ?? `stage-${i + 1}`)
    const o = overrides[id]
    if (!o) return
    if (o.agent) item.set('agent', o.agent)
    if (o.skill) item.set('skill', o.skill)
    else if (o.skill === '') {
      item.delete('skill')
      // a skill stage may have had no prompt of its own: keep what it ran with
      if (!item.get('prompt')) item.set('prompt', '{intent}')
    }
    for (const k of ['model', 'effort', 'mode'] as const) {
      if (o[k]) item.set(k, o[k])
      else if (o[k] === '' || (o.agent && o[k] === undefined)) item.delete(k)
    }
    if (o.interactive !== undefined) {
      if (o.interactive) item.set('interactive', true)
      else item.delete('interactive')
    }
  })
  doc.set('name', `${String(doc.get('name') ?? 'Recipe')} ${suffix}`.trim())
  return doc.toString()
}

/** "spec", "/spec" or "plugin:spec"; skills before commands, the project's before the user's. */
export function findSkill(assets: ClaudeAsset[], name: string): ClaudeAsset | undefined {
  const want = name.replace(/^\//, '').toLowerCase()
  const order = ['project', 'user', 'synced', 'plugin']
  return assets
    .filter((a) => a.kind !== 'agent' && (a.name.toLowerCase() === want || a.invocation.slice(1).toLowerCase() === want))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'skill' ? -1 : 1) || order.indexOf(a.source) - order.indexOf(b.source))[0]
}

/** A run can start past a stage whose output already exists (a spec you wrote, a plan from a mission): stages nothing comes before. */
export const seedableNodes = (r: Recipe): RecipeNode[] => r.nodes.filter((n) => n.kind === 'agent' && !n.needs.length && !isBakeoff(n))

/** The seeded stage counts as done; its output file is written before anything runs. */
export function seedNode(run: FactoryRun, id: string, note: string, now: number): FactoryRun {
  if (!run.nodes[id]) return run
  return setNode(run, id, { status: 'done', startedAt: now, endedAt: now, note }, now)
}

// ── worktree setup ───────────────────────────────────────────────

/**
 * A new worktree has the tracked files only: no node_modules, no virtualenv. The install command
 * for the project's lockfile, run once per worktree before any stage; null when nothing needs it.
 */
export function setupCommand(files: string[]): string | null {
  const has = (f: string): boolean => files.includes(f)
  if (has('package.json')) {
    if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile'
    if (has('bun.lock') || has('bun.lockb')) return 'bun install --frozen-lockfile'
    if (has('yarn.lock')) return 'yarn install --frozen-lockfile'
    if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm ci'
    return 'npm install --no-package-lock'
  }
  if (has('uv.lock')) return 'uv sync'
  if (has('poetry.lock')) return 'poetry install'
  return null
}

// ── agents ───────────────────────────────────────────────────────

export interface AgentChoice {
  agent?: string
  profile?: AgentProfile
}

/** "Reviewer@gemini" → the Reviewer profile on Gemini; "codex" → the Codex CLI; "Reviewer" → the profile. */
export function resolveAgentSpec(spec: string, profiles: AgentProfile[], agentIds: string[]): AgentChoice | { error: string } {
  const [name, cli] = spec.split('@').map((s) => s.trim())
  if (cli && !agentIds.includes(cli)) return { error: `Unknown agent "${cli}" in "${spec}"` }
  if (!cli && agentIds.includes(name)) return { agent: name }
  const profile = profiles.find((p) => p.name.toLowerCase() === name.toLowerCase())
  if (!profile) return { error: `No agent or profile called "${name}"` }
  return { profile, agent: cli || profile.agent }
}

/** The recipe's agent specs that don't resolve here (a profile not installed, an unknown CLI), each once, in stage order. */
export function missingAgents(r: Recipe, profiles: AgentProfile[], agentIds: string[]): string[] {
  return [...new Set(r.nodes.flatMap((n) => n.agents))].filter((spec) => 'error' in resolveAgentSpec(spec, profiles, agentIds))
}

// ── placeholders ─────────────────────────────────────────────────

export interface FillContext {
  intent: string
  issue?: string
  /** this node's output file */
  out?: string
  /** node id → output file */
  outs: Record<string, string>
  /** file with the run's current diff */
  diff?: string
  /** output of the check that failed, on a retry */
  log?: string
  /** the branch the run started from */
  base?: string
  /** a lessons stage: its closing lines (closingPrompt in src/shared/suggest.ts), filled in by the runner */
  lessons?: string
}

/** Fills {intent} {issue} {base} {out} {<node>.out} {diff} {log}; unknown placeholders stay as written. */
export function fill(text: string, c: FillContext): string {
  return text.replace(/\{([A-Za-z0-9_-]+)(?:\.out)?\}/g, (m, key: string) => {
    if (m.endsWith('.out}')) return c.outs[key] ?? m
    if (key === 'intent') return c.intent
    if (key === 'issue') return c.issue ?? c.intent
    if (key === 'out') return c.out ?? m
    if (key === 'diff') return c.diff ?? m
    if (key === 'log') return c.log ?? ''
    if (key === 'base') return c.base ?? m
    return m
  })
}

// ── layout ───────────────────────────────────────────────────────

/** Column per node: the longest chain of needs before it. */
export function layout(r: Recipe): Map<string, { col: number; row: number }> {
  const col = new Map<string, number>()
  for (const n of r.nodes) col.set(n.id, n.needs.length ? Math.max(...n.needs.map((x) => col.get(x) ?? 0)) + 1 : 0)
  const rows = new Map<number, number>()
  const out = new Map<string, { col: number; row: number }>()
  for (const n of r.nodes) {
    const c = col.get(n.id) ?? 0
    const row = rows.get(c) ?? 0
    rows.set(c, row + 1)
    out.set(n.id, { col: c, row })
  }
  return out
}

export function descendants(r: Recipe, id: string): Set<string> {
  const out = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    for (const n of r.nodes) if (!out.has(n.id) && n.needs.some((x) => x === id || out.has(x))) (out.add(n.id), (grew = true))
  }
  return out
}

export function ancestors(r: Recipe, id: string): Set<string> {
  const byId = new Map(r.nodes.map((n) => [n.id, n]))
  const out = new Set<string>()
  const walk = (x: string): void => byId.get(x)?.needs.forEach((p) => out.has(p) || (out.add(p), walk(p)))
  walk(id)
  return out
}

// ── runs ─────────────────────────────────────────────────────────

export type NodeStatus = 'pending' | 'running' | 'approval' | 'done' | 'failed'
export type RunStatus = 'running' | 'paused' | 'done' | 'failed' | 'stopped'

export interface NodeRun {
  status: NodeStatus
  attempts: number
  missionIds: string[]
  /** run-node terminal */
  panelId?: string
  /** ran in its own worktree (parallel with another node) */
  worktree?: WorktreeInfo
  /** its branch is merged into the run branch */
  merged?: boolean
  startedAt?: number
  endedAt?: number
  /** why it is waiting or failed, shown on the node */
  note?: string
  /** handed to the agent on its next attempt: failing checks or a reviewer's note */
  feedback?: string
  /** bake-off: the mission whose work was kept */
  winner?: string
  /** bake-off: one attempt per agent, each in its own worktree */
  candidates?: Candidate[]
}

export interface Candidate {
  spec: string
  missionId: string
  worktree: WorktreeInfo
  status: 'running' | 'done' | 'failed'
  stats?: { files: number; insertions: number; deletions: number }
}

export const isBakeoff = (n: RecipeNode): boolean => n.kind === 'agent' && n.agents.length > 1

export interface RunPr {
  number: number
  url: string
  /** when review comments were last handed to an agent; older comments count as addressed */
  addressedAt?: number
  /** the mission addressing them */
  missionId?: string
  pushedAt?: number
}

export interface FactoryRun {
  id: string
  recipe: Recipe
  intent: string
  root: string
  /** the run's own worktree and branch */
  worktree: WorktreeInfo
  /** <worktree>/.sldev/runs/<id> */
  outDir: string
  status: RunStatus
  note?: string
  /** GitHub issue it came from; the PR closes it */
  issue?: number
  /** the pull request the pr node opened, and its review loop */
  pr?: RunPr
  /** what happened when, for the history and replay; written by recordEvents */
  events?: RunEvent[]
  nodes: Record<string, NodeRun>
  createdAt: number
  updatedAt: number
}

export const newNodeRun = (): NodeRun => ({ status: 'pending', attempts: 0, missionIds: [] })

/** Nodes whose needs are all done, in recipe order. */
export function readyNodes(run: FactoryRun): string[] {
  if (run.status !== 'running') return []
  return run.recipe.nodes.filter((n) => run.nodes[n.id]?.status === 'pending' && n.needs.every((x) => run.nodes[x]?.status === 'done')).map((n) => n.id)
}

/** A node gets its own worktree when another node is working in the run worktree, or several start together. */
export function needsOwnWorktree(run: FactoryRun, id: string, startingTogether: string[]): boolean {
  const node = run.recipe.nodes.find((n) => n.id === id)
  if (!node || node.kind === 'pr') return false
  if (startingTogether.length > 1) return true
  return run.recipe.nodes.some((n) => n.id !== id && run.nodes[n.id]?.status === 'running' && !run.nodes[n.id]?.worktree)
}

const setNode = (run: FactoryRun, id: string, patch: Partial<NodeRun>, now: number): FactoryRun => ({
  ...run,
  updatedAt: now,
  nodes: { ...run.nodes, [id]: { ...run.nodes[id], ...patch } }
})

const settle = (run: FactoryRun): FactoryRun => {
  const all = Object.values(run.nodes)
  if (all.every((n) => n.status === 'done')) return { ...run, status: 'done', note: undefined }
  return run
}

export function nodeStarted(run: FactoryRun, id: string, now: number, patch: Partial<NodeRun> = {}): FactoryRun {
  const n = run.nodes[id]
  return setNode(run, id, { status: 'running', attempts: n.attempts + 1, startedAt: now, endedAt: undefined, note: undefined, ...patch }, now)
}

/** Back to pending, with everything after it, so it runs again. */
function rerun(run: FactoryRun, ids: string[], feedback: string | undefined, now: number): FactoryRun {
  const reset = new Set(ids)
  for (const id of ids) descendants(run.recipe, id).forEach((d) => reset.add(d))
  const nodes = { ...run.nodes }
  for (const id of reset) {
    const old = nodes[id]
    nodes[id] = { ...old, status: 'pending', note: undefined, merged: undefined, endedAt: undefined, feedback: ids.includes(id) ? feedback : old.feedback, winner: undefined, candidates: undefined }
  }
  return { ...run, nodes, updatedAt: now }
}

export interface Finish {
  ok: boolean
  /** why it failed, shown on the node */
  reason?: string
  /** failing output, handed to the retried agents */
  log?: string
  /** lines changed in the run so far, for maxDiff */
  diffLines?: number
}

export function nodeFinished(run: FactoryRun, id: string, f: Finish, now: number): FactoryRun {
  const node = run.recipe.nodes.find((n) => n.id === id)
  if (!node) return run
  if (!f.ok) {
    const retries = run.nodes[id].attempts
    if (node.onFail && retries <= node.onFail.max) {
      const feedback = `${node.run.join(' && ')} failed (attempt ${retries} of ${node.onFail.max + 1}):\n\n${(f.log ?? '').slice(-4000)}`
      return rerun(run, node.onFail.retry, feedback, now)
    }
    // the log stays on the node, so "send back" can hand it to an agent with your note
    const note = f.reason ?? (node.onFail ? `Still failing after ${node.onFail.max} retries` : 'Failed')
    const failed = setNode(run, id, { status: 'failed', endedAt: now, note, feedback: f.log ? `${node.kind === 'run' ? node.run.join(' && ') : id} failed:\n\n${f.log.slice(-4000)}` : undefined }, now)
    return { ...failed, status: 'failed', note: `${id} failed${f.reason ? `: ${f.reason}` : ''}` }
  }
  if (isBakeoff(node)) {
    const ok = (run.nodes[id].candidates ?? []).filter((c) => c.status === 'done').length
    return setNode(run, id, { status: 'approval', endedAt: now, note: `${ok} version${ok === 1 ? '' : 's'} to compare. Keep one.` }, now)
  }
  const tooBig = node.maxDiff !== undefined && (f.diffLines ?? 0) > node.maxDiff
  if (node.approve || tooBig) {
    const note = tooBig ? `${f.diffLines} lines changed, over the ${node.maxDiff} limit` : 'Waiting for your approval'
    return setNode(run, id, { status: 'approval', endedAt: now, note }, now)
  }
  return settle(setNode(run, id, { status: 'done', endedAt: now, feedback: undefined }, now))
}

export function approveNode(run: FactoryRun, id: string, now: number): FactoryRun {
  if (run.nodes[id]?.status !== 'approval') return run
  // a bake-off is approved by keeping one version
  if (run.recipe.nodes.some((n) => n.id === id && isBakeoff(n))) return run
  return settle(setNode(run, id, { status: 'done', note: undefined, feedback: undefined }, now))
}

/** Keeps one bake-off version: its worktree becomes the node's, merged into the run like any parallel branch. */
export function pickWinner(run: FactoryRun, id: string, missionId: string, now: number): FactoryRun {
  const nr = run.nodes[id]
  const c = nr?.candidates?.find((x) => x.missionId === missionId)
  if (nr?.status !== 'approval' || !c || c.status !== 'done') return run
  return settle(setNode(run, id, { status: 'done', winner: missionId, worktree: c.worktree, merged: undefined, note: `Kept ${c.spec}`, feedback: undefined }, now))
}

/** Rejecting sends the node back with your note. */
export function rejectNode(run: FactoryRun, id: string, note: string, now: number): FactoryRun {
  if (run.nodes[id]?.status !== 'approval') return run
  return rerun(run, [id], note.trim() ? `Your previous attempt was rejected: ${note.trim()}` : 'Your previous attempt was rejected. Try again.', now)
}

export function retryNode(run: FactoryRun, id: string, now: number): FactoryRun {
  const r = rerun(run, [id], run.nodes[id]?.feedback, now)
  return { ...r, status: 'running', note: undefined }
}

/** The stages "send back" restarts for a failed one: a check goes back to the stages it retries, an agent stage to itself. */
export function sendBackTargets(run: FactoryRun, id: string): string[] {
  const node = run.recipe.nodes.find((n) => n.id === id)
  if (!node) return []
  if (node.kind === 'agent') return [id]
  return node.onFail?.retry ?? node.needs.filter((n) => run.recipe.nodes.find((x) => x.id === n)?.kind === 'agent')
}

/** A failed run continues: the targets run again with your note and the failure, and the check gets its retries back. */
export function sendBack(run: FactoryRun, id: string, note: string, now: number): FactoryRun {
  const targets = sendBackTargets(run, id)
  if (run.nodes[id]?.status !== 'failed' || !targets.length) return run
  const failure = run.nodes[id].feedback
  const feedback = [note.trim() && `From the user: ${note.trim()}`, failure].filter(Boolean).join('\n\n') || undefined
  const r = rerun(run, targets, feedback, now)
  return { ...r, nodes: { ...r.nodes, [id]: { ...r.nodes[id], attempts: 0 } }, status: 'running', note: undefined }
}

/** The prompt an agent node gets: the recipe prompt, then any feedback from a failed check or a rejection. */
export function nodePrompt(node: RecipeNode, nr: NodeRun, c: FillContext, skill?: (args: string) => string): string {
  const args = node.lessons ? [c.lessons ?? '', fill(node.prompt, c)].filter((x) => x.trim()).join('\n\n') : fill(node.prompt, c)
  const base = skill ? skill(args) : args
  const out = c.out && !node.prompt.includes('{out}') ? `\n\nWrite a short summary of what you did to ${c.out}.` : ''
  const fb = nr.feedback ? `\n\n---\n\n${fill(nr.feedback, c)}` : ''
  // print mode has nobody to ask; an interactive stage has the user right there
  const live = node.interactive ? `\n\nThe user is watching this session. If anything in the task is unclear, ask before you start. When you are done, say so: they finish the stage.` : ''
  return `${base}${out}${live}${fb}`
}

export function totalLines(stat: { insertions: number; deletions: number }): number {
  return stat.insertions + stat.deletions
}

// ── run nodes ────────────────────────────────────────────────────

/** Runtime names a recipe's run stages refer to ("test?" → "test"). */
export function runtimeNames(r: Recipe): string[] {
  return [...new Set(r.nodes.flatMap((n) => n.run).filter((e) => /^[\w:.-]+\??$/.test(e)).map((e) => e.replace(/\?$/, '')))]
}

export interface RuntimeRef {
  name: string
  command: string
  /** directory relative to the project root, '' for the root */
  rel: string
}

/**
 * A run entry is a shell command, or the name of a detected runtime ("test", "lint"), whose command
 * then runs in its own folder. A trailing "?" makes a runtime optional: skipped when the project
 * has none by that name.
 */
export function resolveRun(entries: string[], runtimes: RuntimeRef[]): { command: string; skipped: string[] } {
  const parts: string[] = []
  const skipped: string[] = []
  for (const entry of entries) {
    const optional = entry.endsWith('?')
    const name = optional ? entry.slice(0, -1) : entry
    const matches = /^[\w:.-]+$/.test(name) ? runtimes.filter((r) => r.name === name) : []
    const rt = matches.find((r) => r.rel === '') ?? matches[0]
    if (rt) parts.push(rt.rel ? `(cd ${JSON.stringify(rt.rel)} && ${rt.command})` : rt.command)
    else if (optional) skipped.push(name)
    else parts.push(name)
  }
  return { command: parts.join(' && '), skipped }
}

/** The text an issue becomes: a mission prompt or a factory intent. */
export function issueText(i: { number: number; title: string; body: string }): string {
  const body = i.body.trim()
  return `${i.title} (#${i.number})${body ? `\n\n${body}` : ''}`
}

/** A one-stage bake-off for "run this prompt on several agents". */
export function compareRecipe(specs: string[], perAgent?: Record<string, StageAgentChoice>): Recipe {
  return {
    name: 'Compare agents',
    description: 'One prompt on several agents; keep the best version.',
    intake: 'prompt',
    nodes: [
      { id: 'compare', kind: 'agent', needs: [], agents: specs, prompt: '{intent}\n\nCommit your work when done.', interactive: false, run: [], approve: false, perAgent }
    ]
  }
}

// ── history and replay ───────────────────────────────────────────

export type RunEvent =
  | { at: number; kind: 'run'; status: RunStatus; note?: string }
  | { at: number; kind: 'node'; node: string; status: NodeStatus; attempt: number; note?: string }
  | { at: number; kind: 'pr'; what: 'opened' | 'feedback' | 'pushed'; text?: string }

/** Plenty for a long run with retries; the oldest go first. */
export const EVENT_LIMIT = 400

/** `next` with whatever changed since `prev` appended to its history. A new run (no `prev`) starts it. */
export function recordEvents(prev: FactoryRun | undefined, next: FactoryRun, now: number): FactoryRun {
  const events: RunEvent[] = []
  // the run starts before its nodes and finishes after them
  const runChanged = prev?.status !== next.status
  if (runChanged && !prev) events.push({ at: now, kind: 'run', status: next.status, note: next.note })
  for (const [id, nr] of Object.entries(next.nodes)) {
    const was = prev?.nodes[id]
    // a node restarted for a retry may go straight from running to running: the attempt tells them apart
    if (was?.status !== nr.status || (nr.status === 'running' && was.attempts !== nr.attempts))
      if (prev || nr.status !== 'pending') events.push({ at: now, kind: 'node', node: id, status: nr.status, attempt: nr.attempts, note: nr.note })
  }
  if (next.pr && !prev?.pr) events.push({ at: now, kind: 'pr', what: 'opened', text: next.pr.url })
  if (next.pr?.addressedAt && next.pr.addressedAt !== prev?.pr?.addressedAt) events.push({ at: now, kind: 'pr', what: 'feedback' })
  if (next.pr?.pushedAt && next.pr.pushedAt !== prev?.pr?.pushedAt) events.push({ at: now, kind: 'pr', what: 'pushed' })
  if (runChanged && prev) events.push({ at: now, kind: 'run', status: next.status, note: next.note })
  if (!events.length) return next
  return { ...next, events: [...(next.events ?? []), ...events].slice(-EVENT_LIMIT) }
}

/** Every node's status at time `t`, from the history (pending until its first event). */
export function statusesAt(run: FactoryRun, t: number): Record<string, NodeStatus> {
  const out: Record<string, NodeStatus> = Object.fromEntries(run.recipe.nodes.map((n) => [n.id, 'pending' as NodeStatus]))
  for (const e of run.events ?? []) if (e.at <= t && e.kind === 'node') out[e.node] = e.status
  return out
}

/** One line for the history list. */
export function describeEvent(e: RunEvent, first: boolean): string {
  if (e.kind === 'pr') return { opened: 'Pull request opened', feedback: 'Review comments handed to an agent', pushed: 'Update pushed to the pull request' }[e.what]
  if (e.kind === 'run') {
    const what = { running: first ? 'Run started' : 'Run resumed', paused: 'Run paused', done: 'Run finished', failed: 'Run failed', stopped: 'Run stopped' }[e.status]
    return e.note && e.status !== 'running' && e.status !== 'done' ? `${what}: ${e.note}` : what
  }
  const what = {
    running: e.attempt > 1 ? `started again (try ${e.attempt})` : 'started',
    approval: 'is waiting for you',
    done: 'done',
    failed: 'failed',
    pending: 'goes back in the queue'
  }[e.status]
  return `${e.node} ${what}${e.note && (e.status === 'approval' || e.status === 'failed') ? `: ${e.note}` : ''}`
}
