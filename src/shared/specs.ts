import { Document, parse, visit } from 'yaml'
import { STORY_SHAPE, storyDraft, type StoryDraft } from './board'

/**
 * Specs (docs/github-tracker.md, G2): a feature's thinking before it becomes issues. Each spec is a Markdown file in
 * the repository, `.sldev/specs/<slug>.md`, committed and reviewable like the rest of `.sldev/`; front matter keeps
 * what the app needs (status, the issues or cards it was split into), the body is free Markdown. Agents draft and
 * refine a spec as helpers that write one file, which the person takes in section by section; an agreed spec is split
 * into ordered issues (or Proposed cards on a board that isn't linked), each pointing back at its section. Pure, so the
 * CLI can use it later; the files are in src/main/specs.ts.
 */

export const SPECS_DIR = '.sldev/specs'

export type SpecStatus = 'draft' | 'review' | 'agreed' | 'building' | 'done'

export const SPEC_STATUSES: Array<{ id: SpecStatus; label: string; hint: string }> = [
  { id: 'draft', label: 'Draft', hint: 'Being written' },
  { id: 'review', label: 'In review', hint: 'Written; open questions are being argued over' },
  { id: 'agreed', label: 'Agreed', hint: 'Settled: ready to split into issues' },
  { id: 'building', label: 'Building', hint: 'Split into issues that agents work on' },
  { id: 'done', label: 'Done', hint: 'All its issues are closed' }
]

export interface SpecMeta {
  status: SpecStatus
  /** GitHub issues it was split into */
  issues: number[]
  /** board cards it was split into, on a project whose board isn't linked to GitHub */
  cards: number[]
  owner?: string
}

/** A spec as the Specs view lists it. `path` is absolute; `rel` is repo-relative with forward slashes. */
export interface SpecInfo extends SpecMeta {
  path: string
  rel: string
  title: string
  mtime: number
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

const nums = (v: unknown): number[] => (Array.isArray(v) ? [...new Set(v.map((x) => Number(String(x).replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0))] : [])

/**
 * The front matter and the body after it. A spec without front matter is a draft; front matter that isn't YAML is
 * kept as it is by `withMeta` (so a hand edit is never thrown away) and read as a draft.
 */
export function parseSpec(text: string): { meta: SpecMeta; body: string; front: string | null } {
  const m = FRONT.exec(text)
  let raw: Record<string, unknown> = {}
  if (m) {
    try {
      const v = parse(m[1]) as unknown
      if (v && typeof v === 'object' && !Array.isArray(v)) raw = v as Record<string, unknown>
    } catch {
      // not YAML: read as a draft, written back untouched
    }
  }
  const status = SPEC_STATUSES.some((s) => s.id === raw.status) ? (raw.status as SpecStatus) : 'draft'
  const owner = typeof raw.owner === 'string' && raw.owner.trim() ? raw.owner.trim() : undefined
  return { meta: { status, issues: nums(raw.issues), cards: nums(raw.cards), ...(owner ? { owner } : {}) }, body: m ? text.slice(m[0].length) : text, front: m ? m[1] : null }
}

/** The spec's title: its first `# ` heading, else the file name. */
export function specTitle(text: string, file: string): string {
  const { body } = parseSpec(text)
  const h = /^#\s+(.+?)\s*#*\s*$/m.exec(body)
  return (h?.[1] ?? file.split(/[\\/]/).pop()!.replace(/\.md$/i, '').replace(/[-_]+/g, ' ')).trim().slice(0, 120)
}

/**
 * The text with its front matter changed by `patch`, every other key and the body exactly as they were. Empty lists
 * and a cleared owner are left out, so a fresh spec's front matter stays one line.
 */
export function withMeta(text: string, patch: Partial<SpecMeta>): string {
  const { body, front } = parseSpec(text)
  let raw: Record<string, unknown> = {}
  if (front !== null) {
    try {
      const v = parse(front) as unknown
      if (v && typeof v === 'object' && !Array.isArray(v)) raw = v as Record<string, unknown>
      else if (v !== null && v !== undefined) return text
    } catch {
      // a person's broken YAML: leave the file as it is rather than lose what they wrote
      return text
    }
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || (Array.isArray(v) && !v.length) || v === '') delete raw[k]
    else raw[k] = v
  }
  if (!raw.status) raw = { status: 'draft', ...raw }
  // lists on one line (`issues: [12, 14]`), the way a person writes them
  const doc = new Document(raw)
  visit(doc, { Seq: (_, n) => void (n.flow = true) })
  return `---\n${doc.toString({ flowCollectionPadding: false }).trimEnd()}\n---\n\n${body.replace(/^\s*\n/, '')}`
}

/** "Docker workspaces!" → "docker-workspaces" */
export function specSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'spec'
}

/** The suggested shape of a spec: the headings of the WSL/Docker plan, each with what goes there. */
export const SPEC_HEADINGS: Array<[string, string]> = [
  ['Goal', 'What should be true when this is done, and for whom.'],
  ['Model', 'How it works: the concepts, the data, where each piece lives.'],
  ['Decisions', 'What was decided and why, numbered so issues can refer to them.'],
  ['Phases', 'The order of the work: each phase one or a few pull requests, with "done when".'],
  ['Testing', 'How each phase is checked without side effects.'],
  ['Risks', 'What could go wrong, and what would tell us early.'],
  ['Open questions', 'What isn\'t settled yet. Refine answers what it can and flags what only a person can.']
]

/** A new spec's text: front matter, the title and the suggested headings with a hint under each. */
export function newSpecText(title: string, brief = ''): string {
  const t = title.trim() || 'Untitled spec'
  const sections = SPEC_HEADINGS.map(([h, hint]) => `## ${h}\n\n<!-- ${hint} -->\n`)
  return withMeta('', { status: 'draft' }) + [`# ${t}`, brief.trim(), ...sections].filter(Boolean).join('\n\n') + '\n'
}

// ── sections ──────────────────────────────────────────────────────────

export interface SpecSection {
  /** the heading's text; '' for what comes before the first heading */
  heading: string
  /** 1-6; 0 for the text before the first heading */
  level: number
  /** GitHub's anchor for the heading */
  anchor: string
  /** 1-based line in the whole file (front matter included), where the heading is */
  line: number
  /** the section's lines, its heading first, up to the next heading of the same or a higher level */
  text: string
}

/** GitHub's anchor for a heading: lowercase, punctuation but `-` and `_` dropped, spaces to dashes. */
export function headingAnchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

interface Heading {
  heading: string
  level: number
  /** 0-based line in `lines` */
  at: number
}

function headings(lines: string[]): Heading[] {
  const out: Heading[] = []
  let fence = false
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const h = fence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l)
    if (h) out.push({ heading: h[2], level: h[1].length, at: i })
  })
  return out
}

/**
 * The spec's `## ` sections (and `### ` under them as part of their parent), in order, for pointing issues at and for
 * taking an agent's changes in part by part. The title (`# `) and the text right under it are one part of their own.
 */
export function specSections(text: string): SpecSection[] {
  const m = FRONT.exec(text)
  const offset = m ? m[0].split('\n').length - 1 : 0
  const lines = (m ? text.slice(m[0].length) : text).split('\n')
  const top = headings(lines).filter((h) => h.level <= 2)
  const out: SpecSection[] = []
  const used = new Map<string, number>()
  const push = (heading: string, level: number, from: number, to: number): void => {
    const body = lines.slice(from, to).join('\n')
    if (!heading && !body.trim()) return
    let anchor = headingAnchor(heading)
    const n = used.get(anchor) ?? 0
    used.set(anchor, n + 1)
    if (n) anchor = `${anchor}-${n}`
    out.push({ heading, level, anchor, line: from + 1 + offset, text: body })
  }
  push('', 0, 0, top[0]?.at ?? lines.length)
  top.forEach((h, i) => push(h.heading, h.level, h.at, top[i + 1]?.at ?? lines.length))
  return out
}

/** The section an anchor (or a heading's text) names, or undefined. */
export function findSection(text: string, ref: string): SpecSection | undefined {
  const want = headingAnchor(ref.replace(/^#/, ''))
  return specSections(text).find((s) => s.heading && (s.anchor === want || headingAnchor(s.heading) === want))
}

// ── taking an agent's version in, part by part ────────────────────────

export interface SpecPart {
  /** the section's heading in either version; '' for the text above the first heading */
  heading: string
  kind: 'added' | 'changed' | 'removed'
  before: string
  after: string
}

const norm = (s: string): string => s.replace(/\s+$/gm, '').trim()

/**
 * What an agent's version changes, one part per section: sections it changed, added or dropped, matched by heading.
 * Unchanged sections aren't parts. Front matter is never a part: the app owns it.
 */
export function specParts(current: string, proposed: string): SpecPart[] {
  const a = specSections(current)
  const b = specSections(proposed)
  const key = (s: SpecSection): string => `${s.level === 0 ? '' : headingAnchor(s.heading)}`
  const byKey = new Map(a.map((s) => [key(s), s]))
  const seen = new Set<string>()
  const out: SpecPart[] = []
  for (const s of b) {
    const k = key(s)
    seen.add(k)
    const old = byKey.get(k)
    if (!old) out.push({ heading: s.heading, kind: 'added', before: '', after: s.text })
    else if (norm(old.text) !== norm(s.text)) out.push({ heading: s.heading, kind: 'changed', before: old.text, after: s.text })
  }
  for (const s of a) if (!seen.has(key(s)) && s.level !== 0) out.push({ heading: s.heading, kind: 'removed', before: s.text, after: '' })
  return out
}

/**
 * The current text with one part taken in: a changed section replaced where it is now, an added one placed after the
 * section it follows in the agent's version (else at the end), a removed one taken out. Applied to what the file says
 * now, so whatever the person typed elsewhere meanwhile stays. A part whose section the person has since renamed or
 * removed comes back unchanged (`applied: false`).
 */
export function applyPart(current: string, part: SpecPart, proposed: string): { text: string; applied: boolean } {
  const m = FRONT.exec(current)
  const head = m ? current.slice(0, m[0].length) : ''
  const secs = specSections(current)
  const join = (list: string[]): string => head + list.map((t) => t.replace(/\n+$/, '')).join('\n\n') + '\n'
  const at = secs.findIndex((s) => (part.heading ? s.level > 0 && headingAnchor(s.heading) === headingAnchor(part.heading) : s.level === 0))
  if (part.kind === 'changed') {
    if (at < 0 && part.heading) return { text: current, applied: false }
    const texts = secs.map((s) => s.text)
    if (at < 0) texts.unshift(part.after)
    else texts[at] = part.after
    return { text: join(texts), applied: true }
  }
  if (part.kind === 'removed') {
    if (at < 0) return { text: current, applied: false }
    return { text: join(secs.filter((_, i) => i !== at).map((s) => s.text)), applied: true }
  }
  if (at >= 0) return { text: current, applied: false }
  // added: after the section that comes before it in the agent's version, if the current text has that one
  const theirs = specSections(proposed)
  const mine = theirs.findIndex((s) => s.level > 0 && headingAnchor(s.heading) === headingAnchor(part.heading))
  const texts = secs.map((s) => s.text)
  for (let i = mine - 1; i >= 0; i--) {
    const prev = theirs[i]
    const j = secs.findIndex((s) => (prev.level === 0 ? s.level === 0 : s.level > 0 && headingAnchor(s.heading) === headingAnchor(prev.heading)))
    if (j >= 0) {
      texts.splice(j + 1, 0, part.after)
      return { text: join(texts), applied: true }
    }
  }
  texts.push(part.after)
  return { text: join(texts), applied: true }
}

// ── helpers that write the spec: Draft and Refine ─────────────────────

const ONE_FILE = (file: string): string =>
  `Write the whole spec, front matter included, to ${file}. That is the one file you may create or change: do not edit the spec itself or any other file, and do not commit. sldev-io shows your version to the user as changes to take in section by section.`

/** Draft: a brief (or a pasted note) → a spec, written by an agent that reads the code first. */
export function draftSpecPrompt(o: { title: string; brief: string; spec: string; file: string; specsDir: string }): string {
  return [
    `Draft a spec: ${o.title.trim()}`,
    o.brief.trim(),
    `A spec is where a feature is thought through before any issue exists. Read the code, docs and tests this touches, then write the spec in Markdown with these sections (keep the headings, fill each one; leave one out only if it truly has nothing):`,
    SPEC_HEADINGS.map(([h, hint]) => `- ## ${h}: ${hint}`).join('\n'),
    'Be concrete: name the files, functions and data it touches. Number the decisions. Make each phase small enough for one agent session (one pull request) with a "done when" anyone can check. Put whatever only the user can decide under Open questions instead of guessing.',
    `The spec's current text (a starting point the user wrote) is in ${o.spec}. Other specs of this project, if any, are in ${o.specsDir}.`,
    ONE_FILE(o.file),
    'Then say in one or two lines what you wrote and which questions are still open.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Refine: answer the open questions the code can answer, flag the ones only a person can, check the spec against the code. */
export function refineSpecPrompt(o: { title: string; spec: string; file: string; ask?: string }): string {
  return [
    `Refine the spec: ${o.title.trim()}`,
    `The spec is ${o.spec}. Read it, then read the code it talks about.`,
    o.ask?.trim() ? `From the user: ${o.ask.trim()}` : '',
    [
      'Then improve it:',
      '- Answer each open question you can answer from the code, docs or tests: move the answer to where it belongs (a decision, the model, a phase) and say where you found it.',
      '- Mark each question only the user can decide with **(needs you)** and say what the choices are and what each would mean.',
      '- Check every file, function and command the spec names against the code; fix what is wrong or out of date.',
      '- Keep the user\'s wording where it is right; change what needs changing, not everything.'
    ].join('\n'),
    ONE_FILE(o.file),
    'Then say in one or two lines what you changed and which questions still need the user.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ── split into issues ─────────────────────────────────────────────────

/** An issue (or card) a split proposes: a story with the spec section it builds. */
export interface SplitItem extends StoryDraft {
  /** the spec heading this item builds, so its brief can point there */
  section?: string
}

/** Split: an agreed spec → ordered issues, written as JSON to one file. */
export function splitSpecPrompt(o: { title: string; spec: string; file: string; max: number; github: boolean }): string {
  return [
    `Split the spec into ${o.github ? 'issues' : 'stories'}: ${o.title.trim()}`,
    `The spec is ${o.spec}. Read it and the code it touches, then split its work into at most ${o.max} items, in the order they should be built. Leave out work that is already done.`,
    STORY_SHAPE,
    '- section: the heading of the spec section the item builds (exactly as written in the spec), so the agent working on it reads that section',
    'Read whatever you need, but do not change any project files, and do not commit.',
    `When you are done, write the items as a JSON array to ${o.file} (the one file you may create), each like {"title": "…", "details": "…", "labels": ["feature"], "priority": "normal", "after": ["title of an earlier item"], "section": "Phases"} (after and section are optional). sldev-io shows them to the user, who edits or drops items and then ${o.github ? 'creates them as GitHub issues labelled as proposed' : 'adds them to the board\'s Proposed column'}. Then say in one line what you wrote.`
  ].join('\n\n')
}

/** The items in a split's file: a JSON array (or the last ```json block holding one), each a story plus its section. */
export function parseSplit(text: string): SplitItem[] {
  const blocks = [text.trim(), ...[...text.matchAll(/```(?:json|stories)?[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1])]
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b) as unknown
      if (!Array.isArray(v)) continue
      const items = v.flatMap((x) => {
        if (!x || typeof x !== 'object') return []
        const d = storyDraft(x as Record<string, unknown>)
        if (!d) return []
        const s = (x as { section?: unknown }).section
        return [{ ...d, ...(typeof s === 'string' && s.trim() ? { section: s.trim().replace(/^#+\s*/, '').slice(0, 120) } : {}) }]
      })
      if (items.length) return items.slice(0, 30)
    } catch {
      // not JSON: try the block before it
    }
  }
  return []
}

/** The line an issue or card body carries to say which spec section it builds: `Spec: .sldev/specs/x.md#phases`. */
export function specLine(rel: string, section?: string): string {
  return `Spec: ${rel}${section ? `#${headingAnchor(section)}` : ''}`
}

/** The spec a body points at, from its `Spec:` line; only paths under .sldev/specs count. */
export function parseSpecLine(body: string): { rel: string; anchor?: string } | null {
  for (const line of body.split('\n')) {
    const m = /^[\s*_>-]*spec[\s*_]*:[\s*_]*`?(\.sldev\/specs\/[^\s#`]+\.md)(?:#([^\s`]+))?`?\s*$/i.exec(line.trim())
    if (m && !m[1].includes('..')) return { rel: m[1], ...(m[2] ? { anchor: m[2] } : {}) }
  }
  return null
}

/**
 * What a split item's `after` names, as the numbers created before it: titles of earlier items, or 1-based positions
 * in the list. Only items earlier in the list count, so the order can't loop.
 */
export function splitAfter(items: SplitItem[], index: number, created: Array<number | undefined>): number[] {
  const out = new Set<number>()
  for (const a of items[index].after ?? []) {
    let j = -1
    if (typeof a === 'number') j = a - 1
    else j = items.findIndex((x, k) => k < index && x.title.toLowerCase() === a.toLowerCase())
    if (j >= 0 && j < index && created[j] !== undefined) out.add(created[j]!)
  }
  return [...out]
}

/** A split item's issue body: its details, the `Blocked by:` order and the `Spec:` line. */
export function splitIssueBody(item: SplitItem, rel: string, blockedBy: number[]): string {
  return [item.details.trim(), blockedBy.length ? `Blocked by: ${blockedBy.map((n) => `#${n}`).join(', ')}` : '', specLine(rel, item.section)].filter(Boolean).join('\n\n')
}

/**
 * The line a mission's brief gets for the spec its card points at: the absolute path and line of the section, never
 * the section pasted (like project context), so the agent reads the spec as it is now.
 */
export function specPointer(o: { path: string; section?: SpecSection }): string {
  return o.section?.heading
    ? `This work builds part of a spec: read the section "${o.section.heading}" of ${o.path} (line ${o.section.line}) before you start, and the rest of it as you need. If you have to deviate from it, say so and why in your summary.`
    : `This work builds part of a spec: read ${o.path} before you start. If you have to deviate from it, say so and why in your summary.`
}
