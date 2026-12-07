import type { WorkspaceTarget } from './workspaceTarget'

/**
 * Why gh couldn't answer, said for where it runs. A WSL project's gh runs in its distro and never falls back to the
 * Windows one, so the message names the distro; a local folder's messages are exactly the ones the app always had.
 */

export type GhProblem = 'missing' | 'auth'

export interface GhResult {
  code: number
  stderr: string
}

/** The sentence for a problem in `target`. */
export function ghProblemMessage(problem: GhProblem, target: WorkspaceTarget): string {
  if (target.kind === 'wsl') {
    return problem === 'missing' ? `The GitHub CLI (gh) isn't installed in the WSL distro ${target.distro}.` : `Not logged in to GitHub in the WSL distro ${target.distro}. Run \`gh auth login\` there.`
  }
  return problem === 'missing' ? 'The GitHub CLI (gh) is not installed.' : 'Not logged in to GitHub. Run `gh auth login`.'
}

/** In the distro, bash says a missing program with exit 127 (`exec: gh: not found`); here the spawn fails with ENOENT. */
function missing(r: GhResult, target: WorkspaceTarget): boolean {
  if (target.kind === 'wsl') return r.code === 127 || /ENOENT|command not found|\bgh: not found/i.test(r.stderr)
  return /ENOENT|not found/i.test(r.stderr)
}

/** `gh auth status`'s answer → the problem, or null when gh is there and logged in. */
export function authStatusProblem(r: GhResult, target: WorkspaceTarget): GhProblem | null {
  if (r.code === 0) return null
  return missing(r, target) ? 'missing' : 'auth'
}

/**
 * Any other gh call's failure in a WSL folder, when it is one of the two problems: the Post review button, the board's
 * issue import and the automations' triggers call gh without asking `auth status` first. Null for anything else, and
 * always for a local folder, whose errors stay gh's own.
 */
export function ghCallProblem(r: GhResult, target: WorkspaceTarget): GhProblem | null {
  if (r.code === 0 || target.kind !== 'wsl') return null
  if (missing(r, target)) return 'missing'
  return /gh auth login|not logged in/i.test(r.stderr) ? 'auth' : null
}
