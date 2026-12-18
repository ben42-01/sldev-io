import { parseLessons } from './board'

/**
 * Suggested issues and the "Lessons and suggestions" closing step (docs/github-tracker.md, G3): the self-improvement
 * loop. An agent that finds something the repository should change, but that isn't its task's job, suggests it with
 * sldev_suggest_issue (or, without the sldev tools, in the closing step's JSON file). On a board linked to GitHub that
 * becomes an issue with only the proposed label; elsewhere a card in Proposed. Either way a person decides whether it
 * becomes ready: an agent can never feed pick-up itself. This file is the pure part; the side effects are in
 * state/suggest.ts.
 */

/** suggestions one mission may make */
export const SUGGEST_MAX = 3

export interface Suggestion {
  title: string
  body: string
  /** issue (on a linked board) or card numbers it can't start before */
  blockedBy: number[]
}

/** Where a suggestion came from: the agent and the mission (or factory run stage) that made it. */
export interface SuggestionSource {
  agent: string
  /** the mission's title, or the recipe's name for a run */
  title: string
  mission?: string
  run?: string
  /** the run's stage */
  stage?: string
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '')

/** A suggestion from a tool call or the closing file; null without a title. */
export function suggestionDraft(v: { title?: unknown; body?: unknown; details?: unknown; blockedBy?: unknown }): Suggestion | null {
  const title = clean(v.title, 120).split('\n')[0].trim()
  if (!title) return null
  const raw = Array.isArray(v.blockedBy) ? v.blockedBy : v.blockedBy === undefined || v.blockedBy === null || v.blockedBy === '' ? [] : [v.blockedBy]
  const blockedBy = [...new Set(raw.map((x) => Number(String(x).trim().replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 8)
  return { title, body: clean(v.body ?? v.details, 6000), blockedBy }
}

/** "Fix: the flaky  login test!" and "fix the flaky login test" are the same suggestion. */
export function normTitle(t: string): string {
  return t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/**
 * Why a suggestion is refused, or null to take it: the mission's cap, or an open issue (or card) with the same title.
 * `open` lists what's open now: issue titles on a linked board, the board's cards that aren't Done either way.
 */
export function checkSuggestion(s: Suggestion, o: { made: number; open: Array<{ title: string; ref?: string }>; max?: number }): string | null {
  const max = o.max ?? SUGGEST_MAX
  if (o.made >= max) return `You already made ${max} suggestions in this mission, the most one mission may. Put anything else in your final summary.`
  const t = normTitle(s.title)
  const dup = o.open.find((x) => normTitle(x.title) === t)
  if (dup) return `${dup.ref ? `${dup.ref} ` : 'An open item '}already says this ("${dup.title}"). Not suggested again.`
  return null
}

const MARK = /<!--\s*sldev:suggested\s+([^>]*?)\s*-->/

/** The lines a suggestion's body ends with: who suggested it, where, and that a person decides. */
export function suggestionFooter(src: SuggestionSource): string {
  const where = src.run ? `in factory run "${src.title}"${src.stage ? ` (stage ${src.stage})` : ''}` : `during mission "${src.title}"`
  const ids = [src.mission && `mission=${src.mission}`, src.run && `run=${src.run}`, src.stage && `stage=${src.stage}`].filter(Boolean).join(' ')
  return `---\n_Suggested by ${src.agent} ${where} (sldev). A person decides whether an agent works on it._${ids ? `\n<!-- sldev:suggested ${ids} -->` : ''}`
}

/** The body as it is filed: the agent's text, its `Blocked by:` line, then the footer. */
export function suggestionBody(s: Suggestion, src: SuggestionSource, o: { blockedByLine: boolean }): string {
  const blocked = o.blockedByLine && s.blockedBy.length ? `Blocked by: ${s.blockedBy.map((n) => `#${n}`).join(', ')}` : ''
  return [s.body, blocked, suggestionFooter(src)].filter(Boolean).join('\n\n')
}

/** Where a card's or issue's body says it was suggested from; null for anything else. */
export function suggestionSource(body: string): SuggestionSource | null {
  const m = /_Suggested by (\S+) (?:during mission "(.*?)"|in factory run "(.*?)"(?: \(stage ([\w-]+)\))?) \(sldev\)/.exec(body)
  if (!m) return null
  const ids = Object.fromEntries([...(MARK.exec(body)?.[1] ?? '').matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]))
  return {
    agent: m[1],
    title: m[2] ?? m[3] ?? '',
    ...(ids.mission ? { mission: ids.mission } : {}),
    ...(ids.run ? { run: ids.run } : {}),
    ...((ids.stage ?? m[4]) ? { stage: ids.stage ?? m[4] } : {})
  }
}

/** The body without the footer, for showing the agent's own text. */
export function withoutFooter(body: string): string {
  const at = body.search(/\n*---\n_Suggested by \S+ /)
  return at < 0 ? body : body.slice(0, at).trimEnd()
}

// ── the closing step ──────────────────────────────────────────────────

export interface ClosingFile {
  lessons: Array<{ note: string; paths?: string[] }>
  suggestions: Suggestion[]
}

/** The closing step's JSON file (agents without the sldev tools): `{ "lessons": [...], "suggestions": [...] }`. */
export function parseClosing(text: string): ClosingFile {
  const blocks = [text.trim(), ...[...text.matchAll(/```(?:json)?[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1])]
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b) as unknown
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const o = v as { lessons?: unknown; suggestions?: unknown }
      const lessons = Array.isArray(o.lessons) ? parseLessons(JSON.stringify(o.lessons)) : []
      const suggestions = (Array.isArray(o.suggestions) ? o.suggestions : [])
        .map((x) => (x && typeof x === 'object' ? suggestionDraft(x as Record<string, unknown>) : null))
        .filter((x): x is Suggestion => !!x)
        .slice(0, SUGGEST_MAX)
      return { lessons, suggestions }
    } catch {
      // not JSON: try the block before it
    }
  }
  return { lessons: [], suggestions: [] }
}

export const CLOSING_EXAMPLE = '{ "lessons": [{ "note": "…", "paths": ["src/…"] }], "suggestions": [{ "title": "…", "body": "…", "blockedBy": [] }] }'

/**
 * The closing lines of a mission or stage with "Lessons and suggestions": what the next agent should know (memory),
 * what should change but isn't this task's job (suggested issues), and, when the work came from a spec, the spec as it
 * should now read, written to a file for the person to take in. With the sldev tools the agent calls them; without, it
 * writes one JSON file. `stage`: a recipe's own read-only stage, which does only this.
 */
export function closingPrompt(o: { tools: boolean; file?: string; spec?: { path: string; file: string }; stage?: boolean; linked?: boolean }): string {
  const where = o.linked === true ? 'a GitHub issue labelled proposed' : o.linked === false ? 'a card in the board\'s Proposed column' : 'a proposed issue (or a card in the board\'s Proposed column)'
  const lines = [
    o.stage
      ? 'Lessons and suggestions. The work on this branch is done; look back at it (the diff, the earlier stages\' files, what went wrong) and change no project files.'
      : 'Lessons and suggestions, once the work is done and before your final summary:',
    o.tools
      ? `- What would have saved you time here? Save at most 3 lines with sldev_remember (a gotcha, a command that works, where something lives; not a summary of the task).`
      : `- What would have saved you time here? At most 3 lessons (a gotcha, a command that works, where something lives; not a summary of the task).`,
    o.tools
      ? `- What should change in this repository but isn't this task's job (a flaky test, a missing guard, a wrong doc, a follow-up)? Suggest at most ${SUGGEST_MAX} with sldev_suggest_issue: a title that says what to change, and a body with why, where (files) and how to check it. Each becomes ${where}; a person decides whether it gets done. Don't suggest what this task should have done itself.`
      : `- What should change in this repository but isn't this task's job (a flaky test, a missing guard, a wrong doc, a follow-up)? At most ${SUGGEST_MAX} suggestions: a title that says what to change, and a body with why, where (files) and how to check it. Each becomes ${where}; a person decides whether it gets done. Don't suggest what this task should have done itself.`
  ]
  if (!o.tools && o.file) lines.push(`- Write the lessons and suggestions to ${o.file} as JSON: ${CLOSING_EXAMPLE}. That one file is allowed even where you were told not to create files.`)
  if (o.spec) lines.push(`- This work came from the spec ${o.spec.path}. If what was built differs from it (a decision changed, a phase moved, something turned out not to work), write the whole spec as it should now read to ${o.spec.file}. Don't edit the spec itself: the person takes your edits in. Skip this when the spec still holds.`)
  lines.push('Skip any of these when there is nothing worth saying.')
  return lines.join('\n')
}

// ── specs ─────────────────────────────────────────────────────────────

/**
 * A building spec can be marked done once everything it was split into is finished: none of its issues still open and
 * none of its cards still on the board outside Done (Clear Done deletes finished cards, so a card that's gone counts as
 * finished). `openIssues` comes from gh, `openCards` are the board's card numbers that aren't Done.
 */
export function specFinished(meta: { status: string; issues: number[]; cards: number[] }, o: { openIssues: number[]; openCards: number[] }): boolean {
  if (meta.status !== 'building' || (!meta.issues.length && !meta.cards.length)) return false
  return !meta.issues.some((n) => o.openIssues.includes(n)) && !meta.cards.some((k) => o.openCards.includes(k))
}
