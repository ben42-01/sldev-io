import type { RuntimeDef } from './types'

/**
 * One short tip on a mission brief while it is written, from what makes agents succeed: a way to check their own work,
 * a place to start, and one job at a time. Local rules only (nothing is sent anywhere), at most one tip, and it never
 * stands in the way of Launch.
 */
export type BriefTipId = 'split' | 'check' | 'where'

const TIPS: Record<BriefTipId, string> = {
  split: 'This reads like several jobs. One mission each is easier to review, or pick the Lead kind to divide them between agents.',
  check: "Add how to tell it's done, below: an agent that can check its own work comes back with fewer surprises.",
  where: 'If you know a file, an error message or a screen it concerns, name it: the agent starts there instead of searching.'
}

/** says how the result can be checked */
const CHECKABLE = /\b(tests?|passes|passing|typecheck|lint|verify|expect(ed|s)?|should (return|show|say|be|print|fail)|must|so that|acceptance)\b/i
/** a path, a file name, code, a quote, an issue number or an identifier */
const PLACED = /`|"|\w\/\w|\b[\w-]+\.[a-z]{1,5}\b|#\d+|[a-z][A-Z]|\w_\w/

export function briefTip(o: { brief: string; criteria: string; kind: string; readOnly: boolean }): { id: BriefTipId; text: string } | null {
  const brief = o.brief.trim()
  // too early to say anything, and kinds that take the brief as it is or are about many things anyway
  if (brief.length < 15 || o.kind === 'freeform' || o.kind === 'map' || o.kind === 'lead') return null
  const tip = (id: BriefTipId): { id: BriefTipId; text: string } => ({ id, text: TIPS[id] })
  const items = brief.split('\n').filter((l) => /^([-*]|\d+[.)])\s+\S/.test(l)).length
  if (!o.readOnly && (items >= 5 || (brief.match(/\b(and also|then also|additionally|as well as)\b/gi)?.length ?? 0) >= 2)) return tip('split')
  if (!o.readOnly && !o.criteria.trim() && !CHECKABLE.test(brief)) return tip('check')
  if (brief.length < 120 && !PLACED.test(brief)) return tip('where')
  return null
}

const CHECKS = ['test', 'typecheck', 'lint', 'build', 'check']

/** Acceptance criteria to add with a click: the project's own checks, from the scripts found at its root. */
export function suggestedChecks(defs: Pick<RuntimeDef, 'name' | 'command' | 'cwd'>[], root: string): string[] {
  const out: string[] = []
  for (const name of CHECKS) {
    const d = defs.find((x) => x.name === name && x.cwd === root)
    if (d && !out.includes(`${d.command} passes`)) out.push(`${d.command} passes`)
  }
  return out
}

/** Adds the line to the criteria, or takes it out again. */
export function toggleLine(text: string, line: string): string {
  const lines = text.split('\n')
  if (lines.some((l) => l.trim() === line)) return lines.filter((l) => l.trim() !== line).join('\n')
  return text.trim() ? `${text.replace(/\s+$/, '')}\n${line}` : line
}
