import type { WorkspaceTarget } from './workspaceTarget'
import { shellQuote, type ShellKind } from './argv'

/**
 * The arguments an editor is started with, per editor family and per where the file lives. Pure: src/main/editors.ts
 * detects the editors and spawns them. Editors are found on this computer; a file in a WSL distro opens in a VS
 * Code-family editor's WSL remote (`--remote wsl+<distro>` with the distro's path: VS Code refuses plain
 * `\\wsl.localhost` paths outside a remote unless the user allowed that host), and in any other editor by its UNC path.
 */

export const VSCODE_FAMILY = ['cursor', 'vscode', 'vscode-insiders', 'windsurf']
export const JETBRAINS = ['idea', 'webstorm', 'pycharm', 'goland', 'rustrover']

/** A file or folder as the host names it, and, when it lives in a target that isn't local, as that target does. */
export interface EditorFile {
  host: string
  target: WorkspaceTarget
  /** the path inside the target (a distro path); unused for a local file */
  inTarget?: string
}

/** VS Code's remote for a file, when the editor opens it through one: `wsl+Ubuntu`. */
function remoteOf(id: string, f: Pick<EditorFile, 'target' | 'inTarget'>): string | null {
  return VSCODE_FAMILY.includes(id) && f.target.kind === 'wsl' && f.inTarget ? `wsl+${f.target.distro}` : null
}

/** Arguments that open `file` at `line:col` for each editor family. */
export function gotoArgs(id: string, file: string, line: number, col: number): string[] {
  if (VSCODE_FAMILY.includes(id)) return ['-g', `${file}:${line}:${col}`]
  if (['zed', 'sublime'].includes(id)) return [`${file}:${line}:${col}`]
  if (JETBRAINS.includes(id)) return ['--line', String(line), '--column', String(col), file]
  return [file]
}

/** The arguments after the editor's executable that open a file (at a line) or folder. Local: exactly as always. */
export function editorLaunch(id: string, f: EditorFile, line?: number, col = 1): string[] {
  const remote = remoteOf(id, f)
  const path = remote ? f.inTarget! : f.host
  const args = line ? gotoArgs(id, path, line, col) : [path]
  return remote ? ['--remote', remote, ...args] : args
}

/** The editor's own side-by-side diff of two files, or null when it has none. */
export function diffArgs(id: string, left: string, right: string): string[] | null {
  if (VSCODE_FAMILY.includes(id)) return ['--diff', left, right]
  if (JETBRAINS.includes(id)) return ['diff', left, right]
  return null
}

/** Whether a diff of a file in `f`'s target goes through the remote: then both sides must be the target's paths. */
export const diffInRemote = (id: string, f: Pick<EditorFile, 'target' | 'inTarget'>): boolean => !!remoteOf(id, f)

/** The diff's arguments: through the remote, `left` and `right` are the target's paths. */
export function editorDiff(id: string, f: Pick<EditorFile, 'target' | 'inTarget'>, left: string, right: string): string[] | null {
  const args = diffArgs(id, left, right)
  const remote = remoteOf(id, f)
  return args && remote ? ['--remote', remote, ...args] : args
}

/**
 * The shell command a terminal editor runs at a line (in a terminal panel, which starts where the file's project runs,
 * in the shell `kind`). The file is quoted so nothing in its name expands: a repo file named `$(cmd).ts` stays a name.
 */
export function terminalGotoCommand(cmd: string, file: string, line: number, kind: ShellKind = 'posix'): string {
  return cmd === 'hx' || cmd === 'helix' ? `${cmd} ${shellQuote(`${file}:${line}`, kind)}` : `${cmd} +${line} ${shellQuote(file, kind)}`
}
