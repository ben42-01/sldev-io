import type { HookInfo } from '@shared/types'
import type { WorkspaceTarget } from '@shared/workspaceTarget'
import * as proc from './exec'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { hookInfo, hookInfoFor, MAILBOX_DIR, watchMailbox } from './hooks'
import { whichAsync } from './editors'
import { localCodex, type CodexWhere } from './usage'
import * as wsl from './wsl'

/**
 * What a mission needs from its folder's target, for index.ts's handlers: the hook info its agent starts with, which
 * agents are installed there, and paths both ways. A local folder gets exactly what it got before targets existed.
 * No electron import.
 */

/** The target of a folder, with the distro versions loaded first (a WSL 1 distro's folder stays local). */
async function targetOf(folder: string | undefined): Promise<WorkspaceTarget> {
  if (!folder || proc.targetFor(folder, 'run').kind === 'local') return { kind: 'local' }
  await wsl.distros().catch(() => [])
  return proc.targetFor(folder, 'run')
}

/**
 * missions:hookInfo. Without a folder (Settings), or for a local one: this machine's. A WSL distro's waits for its env
 * (a cold start) and rejects when it can't be read, so its agent never starts with a guessed drive root or interop.
 */
export async function missionHookInfo(folder?: string): Promise<HookInfo | null> {
  const target = await targetOf(folder)
  if (target.kind === 'local') return hookInfo()
  if (target.kind === 'docker') {
    const project = proc.containerFolder(folder)
    return hookInfoFor(target, { toTarget: (p) => proc.targetPath(target, p), mailbox: project ? mailboxDir(project) : undefined })
  }
  // the read also sets the drive root targetPath maps the app's files with
  const interop = (await wsl.distroEnvReady(target.distro)).interop !== false
  return hookInfoFor(target, { toTarget: (p) => proc.targetPath(target, p), interop, interopOff: wsl.interopOffNote(target.distro) })
}

/** A container project's hook mailbox: in the folder its setting is for, the main checkout for every worktree (Decision 8). */
export const mailboxDir = (project: string): string => join(project, ...MAILBOX_DIR)

/**
 * missions:briefFile: a brief too long for a command line, written where the folder's agent can read it, and its path as
 * that agent sees it. Here and in a WSL distro (through /mnt/c): `<userData>/briefs/<id>.md`. In a container, userData is
 * outside every mount, so the brief goes into the project's mailbox folder as `<id>.brief.md`, which the mailbox sweep
 * removes with the mission's other files.
 */
export function writeBriefFile(userData: string, id: string, text: string, folder?: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error('Bad mission id')
  const project = folder ? proc.containerFolder(folder) : null
  if (folder && project && proc.targetFor(folder, 'run').kind === 'docker') {
    const dir = mailboxDir(project)
    mkdirSync(dir, { recursive: true })
    // git-ignored like the rest of .sldev/runs (a .gitignore someone wrote stays theirs)
    const ignore = join(dir, '..', '.gitignore')
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n')
    const file = join(dir, `${id}.brief.md`)
    writeFileSync(file, text)
    return targetPathFor(folder, file)
  }
  const dir = join(userData, 'briefs')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.md`)
  writeFileSync(file, text)
  return folder ? targetPathFor(folder, file) : file
}

/** Follow every container project's mailbox from startup, so a mission resumed after a restart is heard again. */
export function watchContainerMailboxes(): void {
  for (const folder of proc.containerFolders()) watchMailbox(mailboxDir(folder))
}

/** agents:installed: which of `bins` are on PATH here, or in the folder's distro (one wsl.exe call). */
export async function installedAgents(bins: string[], folder?: string): Promise<string[]> {
  const target = await targetOf(folder)
  if (target.kind === 'wsl') return wsl.installedIn(target.distro, bins)
  const found = await Promise.all(bins.map((b) => (b ? whichAsync(b) : null)))
  return bins.filter((_b, i) => !!found[i])
}

/** Host paths as the folder's target sees them (prompts name files this way). Identity for a local folder; a WSL one waits for the drive root or rejects. */
export async function targetPaths(folder: string, paths: string[]): Promise<string[]> {
  const target = await targetOf(folder)
  return target.kind === 'local' ? paths : Promise.all(paths.map((p) => wsl.targetPathReady(target, p)))
}

/** A path the folder's agent gave (a hook's transcript_path, a tool's argument) → the host's; keeps the folder's UNC head. */
export function hostPathFor(folder: string, p: string): string {
  return proc.hostPath(proc.targetFor(folder, 'run'), p, folder)
}

/** A host path as the folder's agent sees it. */
export function targetPathFor(folder: string, p: string): string {
  return proc.targetPath(proc.targetFor(folder, 'run'), p)
}

/** Codex's sessions for a mission's folder: this machine's, or the distro's (unknown when its home wasn't read). */
export const codexWhere: CodexWhere = async (cwd) => {
  const target = proc.targetFor(cwd, 'run')
  if (target.kind === 'local') return localCodex(cwd)
  if (target.kind !== 'wsl') return null
  const env = await wsl.distroEnv(target.distro)
  if (!env?.codexHome) return null
  return { home: proc.hostPath(target, env.codexHome, cwd), cwd: proc.targetPath(target, cwd) }
}
