import type { MissionStatus } from './types'
import type { NodeStatus, RunStatus } from './factory'
import type { ContextStale } from './context'
import type { PassOutcome } from './repeat'
import type { PrChecks } from './prs'
import type { SpecStatus } from './specs'

/**
 * Every state in the app maps through here to one of six tones, so a colour always means the same
 * thing: green = working, amber = needs the human, red = failed, blue = ready for review, teal = done.
 * Pulse means live activity and nothing else.
 */
export type Tone = 'working' | 'attention' | 'error' | 'review' | 'done' | 'neutral'

export interface Signal {
  tone: Tone
  label: string
  pulse: boolean
}

const sig = (tone: Tone, label: string, pulse = false): Signal => ({ tone, label, pulse })

const MISSION: Record<MissionStatus, Signal> = {
  starting: sig('working', 'Starting', true),
  working: sig('working', 'Working', true),
  'needs-input': sig('attention', 'Needs you', true),
  waiting: sig('review', 'Ready for you'),
  failed: sig('error', 'Failed'),
  ended: sig('neutral', 'Ended')
}

export const missionSignal = (s: MissionStatus): Signal => MISSION[s]

const CONTAINER_STOPPED = sig('attention', 'Container stopped')

/** A mission's signal on its card: one waiting on a stopped container says so, rather than a plain Needs you. */
export const missionCardSignal = (m: { status: MissionStatus; containerStopped?: string }): Signal =>
  m.containerStopped && m.status === 'needs-input' ? CONTAINER_STOPPED : MISSION[m.status]

const NODE: Record<NodeStatus, Signal> = {
  pending: sig('neutral', 'Waiting'),
  running: sig('working', 'Running', true),
  approval: sig('attention', 'Needs you', true),
  done: sig('done', 'Done'),
  failed: sig('error', 'Failed')
}

export const nodeSignal = (s: NodeStatus): Signal => NODE[s]

const RUN: Record<RunStatus, Signal> = {
  running: sig('working', 'Running', true),
  paused: sig('attention', 'Paused'),
  done: sig('done', 'Done'),
  failed: sig('error', 'Failed'),
  stopped: sig('neutral', 'Stopped')
}

/** A factory run; one waiting for an approval click needs the human. */
export const runSignal = (s: RunStatus, waitingForApproval = false): Signal => (s === 'running' && waitingForApproval ? NODE.approval : RUN[s])

// Ctrl+C (SIGINT) exits: 130 on POSIX shells, STATUS_CONTROL_C_EXIT on Windows. Shown as "stopped", not failed.
const INTERRUPTED = new Set([130, 0xc000013a, -1073741510])

/** A GitHub Actions run, as `gh run list` reports it. */
export function ghRunSignal(r: { status: string; conclusion: string }): Signal {
  if (r.status !== 'completed') return r.status === 'in_progress' ? sig('working', 'Running', true) : sig('neutral', 'Queued', true)
  if (r.conclusion === 'success') return sig('done', 'Passed')
  if (r.conclusion === 'cancelled' || r.conclusion === 'skipped' || r.conclusion === 'neutral') return sig('neutral', r.conclusion === 'skipped' ? 'Skipped' : 'Cancelled')
  return sig('error', 'Failed')
}

/** The CI runs on a pull request's head commit (the review list's dot). */
export function prChecksSignal(c: PrChecks): Signal {
  if (c === 'passed') return sig('done', 'Checks passed')
  if (c === 'failed') return sig('error', 'Checks failed')
  if (c === 'running') return sig('working', 'Checks running', true)
  return sig('neutral', 'No checks on the head commit')
}

/** A PR I gave a verdict on: new commits since then want another look. */
export function prSinceSignal(s: 'changed' | 'reviewed'): Signal {
  return s === 'changed' ? sig('review', 'Changed since your review') : sig('neutral', 'Reviewed')
}

/** Ctrl+C, not a crash: the user stopped it. */
export const wasInterrupted = (code: number | undefined): boolean => code !== undefined && INTERRUPTED.has(code)

const PASS: Record<PassOutcome, Signal> = {
  done: sig('done', 'Done'),
  unchanged: sig('neutral', 'Changed nothing'),
  'check-failed': sig('attention', 'Check failed'),
  failed: sig('error', 'Failed'),
  limited: sig('attention', 'Usage limit'),
  stopped: sig('neutral', 'Stopped')
}

/** One pass of a repeated mission (src/shared/repeat.ts); a pass without an outcome is still going. */
export const passSignal = (o: PassOutcome | undefined): Signal => (o ? PASS[o] : sig('working', 'Running', true))

/** A terminal process (runtimes, tasks). */
export function processSignal(status: 'idle' | 'starting' | 'running' | 'exited' | undefined, exitCode?: number): Signal {
  if (status === 'running') return sig('working', 'Running', true)
  if (status === 'starting') return sig('neutral', 'Starting', true)
  if (status === 'exited' && exitCode !== undefined && exitCode !== 0 && !INTERRUPTED.has(exitCode)) return sig('error', `Exited with code ${exitCode}`)
  if (status === 'exited') return sig('neutral', exitCode === 0 ? 'Finished' : 'Stopped')
  return sig('neutral', 'Not running')
}

/** Drives counters, sorting and notifications: the human has to act. */
export const needsYou = (s: Signal): boolean => s.tone === 'attention' || s.tone === 'error'

/** A project-context note whose files changed or went away since it was written: worth a human look. */
export const staleSignal = (s: ContextStale): Signal => sig('attention', s.why === 'missing' ? `${s.path} is gone` : `${s.path} changed since`)

/** A pull request's review decision (gh's reviewDecision). */
export function prReviewSignal(decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null): Signal {
  if (decision === 'APPROVED') return sig('done', 'Approved')
  if (decision === 'CHANGES_REQUESTED') return sig('attention', 'Changes requested')
  if (decision === 'REVIEW_REQUIRED') return sig('review', 'Needs review')
  return sig('neutral', 'No review')
}

const SPEC: Record<SpecStatus, Signal> = {
  draft: sig('neutral', 'Draft'),
  review: sig('attention', 'In review'),
  agreed: sig('review', 'Agreed'),
  building: sig('working', 'Building'),
  done: sig('done', 'Done')
}

/** A spec's state (src/shared/specs.ts): in review waits on people, agreed is ready to split, building has issues out. */
export const specSignal = (s: SpecStatus): Signal => SPEC[s]
