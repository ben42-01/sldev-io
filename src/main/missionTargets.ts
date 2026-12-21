import type { HookInfo } from '@shared/types'
import { COMMANDS_SCRIPT, type WorkspaceTarget } from '@shared/workspaceTarget'
import { containerProblem } from '@shared/containers'
import { USAGE_UNAVAILABLE } from '@shared/usage'
import * as proc from './exec'
import { existsSync, mkdirSync, promises as fsp, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { hookInfo, hookInfoFor, lastAssistantIn, lastAssistantText, MAILBOX_DIR, REPLY_TAIL, watchMailbox } from './hooks'
import { whichAsync } from './editors'
import { containerState } from './docker'
import { localCodex, type ClaudeWhere, type CodexWhere, type LogSource } from './usage'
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
    const mailbox = project ? mailboxDir(project) : undefined
    const info = hookInfoFor(target, { toTarget: (p) => proc.targetPath(target, p), mailbox })
    if (!info?.settingsPath || !mailbox) return info
    const why = await mailboxUnwritable(target, mailbox)
    return why ? { port: info.port, token: info.token, noHooks: why } : info
  }
  // the read also sets the drive root targetPath maps the app's files with
  const interop = (await wsl.distroEnvReady(target.distro)).interop !== false
  return hookInfoFor(target, { toTarget: (p) => proc.targetPath(target, p), interop, interopOff: wsl.interopOffNote(target.distro) })
}

/**
 * The app makes the mailbox folder as this computer's user. A container that runs as another uid can't create the relay's
 * and the MCP script's files there, and hooks and the sldev tools would fail without a word: say why and how to fix it.
 * Only a clear "not writable" counts; a container that can't be asked (stopped) is the start's problem, not this one.
 */
async function mailboxUnwritable(target: DockerTarget, mailbox: string): Promise<string | null> {
  const inside = proc.targetPath(target, mailbox)
  const r = await proc.exec(target, ['sh', '-c', 'test -w "$1" || exit 42', 'sh', inside], undefined, { timeout: 15000 }).catch(() => null)
  // 42: the test said no (1 is also what exec gives for a docker that couldn't start or was killed)
  if (r?.code !== 42) return null
  const owner = statSync(mailbox, { throwIfNoEntry: false })
  const who = target.user ? `user ${target.user}` : 'default user'
  const fix = owner ? `Run the container as the folder's owner (${owner.uid}:${owner.gid}), or let that user write ${inside}.` : `Run the container as the folder's owner, or let that user write ${inside}.`
  return `The container ${target.container}'s ${who} can't write ${inside}, so agents there can't report back. ${fix}`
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

/** A brief file is kept a day after its mission is gone: a mission being created right now isn't in the store yet. */
const BRIEF_KEEP_MS = 24 * 60 * 60_000

/**
 * At startup: remove `<userData>/briefs/<id>.md` files whose mission no longer exists and that are older than a day, the
 * way the mailbox sweep does for a container's briefs. A known mission's brief stays (it may be resumed or relaunched).
 */
export async function sweepBriefFiles(userData: string, known: (id: string) => boolean, now = Date.now()): Promise<number> {
  const dir = join(userData, 'briefs')
  const names = await fsp.readdir(dir).catch(() => [] as string[])
  let removed = 0
  for (const name of names) {
    const m = /^([\w-]+)\.md$/.exec(name)
    if (!m || known(m[1])) continue
    const file = join(dir, name)
    const st = await fsp.stat(file).catch(() => null)
    if (!st?.isFile() || now - st.mtimeMs < BRIEF_KEEP_MS) continue
    await fsp.rm(file, { force: true })
    removed++
  }
  return removed
}

/** Follow every container project's mailbox from startup, so a mission resumed after a restart is heard again. */
export function watchContainerMailboxes(): void {
  for (const folder of proc.containerFolders()) watchMailbox(mailboxDir(folder))
}

type DockerTarget = Extract<WorkspaceTarget, { kind: 'docker' }>

/** Rejects with the reason (Start it) when a container project's container isn't running: never this computer's answer instead. */
async function runningContainer(target: DockerTarget): Promise<void> {
  const problem = containerProblem(target.container, await containerState(target.container))
  if (problem) throw new Error(problem)
}

/**
 * agents:installed: which of `bins` are on PATH here, in the folder's distro (one wsl.exe call), or in its container
 * (one `docker exec`, the PATH agents start with there; a stopped container rejects with the reason).
 */
export async function installedAgents(bins: string[], folder?: string): Promise<string[]> {
  const target = await targetOf(folder)
  if (target.kind === 'wsl') return wsl.installedIn(target.distro, bins)
  if (target.kind === 'docker') {
    await runningContainer(target)
    const asked = bins.filter((b) => typeof b === 'string' && b && !b.startsWith('-'))
    if (!asked.length) return []
    const r = await proc.exec(target, ['sh', '-c', COMMANDS_SCRIPT, 'sh', ...asked], undefined, { timeout: 15000 })
    if (r.code !== 0) throw new Error(`Couldn't check the agents in the container ${target.container}: ${r.stderr.trim() || `exit ${r.code}`}`)
    const found = new Set(r.stdout.split('\n').map((l) => l.split('\t')[0].trim()))
    return asked.filter((b) => found.has(b))
  }
  const found = await Promise.all(bins.map((b) => (b ? whichAsync(b) : null)))
  return bins.filter((_b, i) => !!found[i])
}

/**
 * Host paths as the folder's target sees them (prompts name files this way). Identity for a local folder; a WSL one
 * waits for the drive root or rejects; a container's maps through its mounts (a path outside them rejects).
 */
export async function targetPaths(folder: string, paths: string[]): Promise<string[]> {
  const target = await targetOf(folder)
  if (target.kind === 'docker') return paths.map((p) => proc.targetPath(target, p))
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

/**
 * Codex's sessions for a mission's folder: this machine's, the distro's (unknown when its home wasn't read), or the
 * container's ($CODEX_HOME or ~/.codex there, read through `docker exec`; `unavailable` when it can't be asked).
 */
export const codexWhere: CodexWhere = async (cwd) => {
  const target = proc.targetFor(cwd, 'run')
  if (target.kind === 'local') return localCodex(cwd)
  if (target.kind === 'docker') {
    const r = await proc.exec(target, ['sh', '-c', 'printf "%s" "${CODEX_HOME:-$HOME/.codex}"'], undefined, { timeout: 15000 }).catch(() => null)
    const home = r?.code === 0 ? r.stdout.trim() : ''
    if (!home.startsWith('/')) return USAGE_UNAVAILABLE
    const inside = proc.targetPath(target, cwd)
    // a CODEX_HOME the container mounts from here is read here
    const host = hostIfMounted(target, home)
    return host ? { home: host, cwd: inside } : { home, cwd: inside, logs: containerLogs(target) }
  }
  const env = await wsl.distroEnv(target.distro)
  if (!env?.codexHome) return null
  return { home: proc.hostPath(target, env.codexHome, cwd), cwd: proc.targetPath(target, cwd) }
}

/** A container path under one of its mounts, as this computer's path; null when only the container has it. */
function hostIfMounted(target: DockerTarget, p: string): string | null {
  try {
    return proc.hostPath(target, p)
  } catch {
    return null
  }
}

/**
 * Where a mission's Claude transcript is read. Hooks store a container's transcript_path as this computer's path when
 * a mount covers it (`~/.claude` mounted from the host included): read here then. Otherwise it's the container's own
 * file, read through `docker exec`.
 */
export const claudeWhere: ClaudeWhere = (cwd, path) => {
  const target = proc.targetFor(cwd, 'run')
  if (target.kind !== 'docker') return null
  try {
    proc.targetPath(target, path)
    return null
  } catch {
    return containerLogs(target)
  }
}

/**
 * missions:lastReply: Claude's last reply from a mission's transcript, read again after the Stop hook. A container's own
 * transcript (outside every mount) is read through `docker exec`, its last REPLY_TAIL bytes only; the rest here.
 */
export async function lastReplyFor(path: string, cwd?: string, logs: ClaudeWhere = claudeWhere): Promise<string | undefined> {
  const source = cwd ? logs(cwd, path) : null
  if (!source) return lastAssistantText(path)
  try {
    const { size } = await source.read(path, Number.MAX_SAFE_INTEGER, 0)
    const from = Math.max(0, size - REPLY_TAIL)
    const { bytes } = await source.read(path, from, REPLY_TAIL)
    return lastAssistantIn(bytes.toString('utf8'))
  } catch {
    // the container stopped or the file went away: no late reply, the report stays
    return undefined
  }
}

/**
 * A container's logs, read only from where the last read stopped: the size, then at most `max` bytes from the offset
 * (`tail -c +<offset+1> | head -c`), so a poll moves only what was appended. One `docker exec` a read, as the
 * container's user.
 */
const READ_SCRIPT = [
  '[ -r "$1" ] || exit 3',
  's=$(wc -c < "$1" | tr -d " ")',
  'printf "%s\\n" "$s"',
  'n=$((s - $2 + 1)); [ "$n" -gt "$3" ] && n=$3',
  '[ "$n" -gt 0 ] && tail -c +"$2" "$1" | head -c "$n"',
  'exit 0'
].join('\n')
const LIST_SCRIPT = 'for d; do for f in "$d"/*.jsonl; do [ -f "$f" ] && printf "%s\\t%s\\n" "$(wc -c < "$f" | tr -d " ")" "$f"; done; done; exit 0'

export function containerLogs(target: DockerTarget): LogSource {
  return {
    key: `docker:${target.container}`,
    async read(path, offset, max) {
      const out = await execBytes(target, ['sh', '-c', READ_SCRIPT, 'sh', path, String(offset + 1), String(max)])
      const nl = out.indexOf(0x0a)
      const size = Number(out.subarray(0, Math.max(0, nl)).toString())
      if (nl < 0 || !Number.isFinite(size)) throw new Error(`Couldn't read ${path} in the container ${target.container}`)
      return { size, bytes: out.subarray(nl + 1) }
    },
    async list(dirs) {
      if (!dirs.length) return []
      const out = (await execBytes(target, ['sh', '-c', LIST_SCRIPT, 'sh', ...dirs])).toString()
      return out
        .split('\n')
        .map((l) => l.split('\t'))
        .filter((p) => p.length === 2 && p[1].endsWith('.jsonl'))
        .map(([size, path]) => ({ path, size: Number(size) }))
    }
  }
}

/** A program's stdout as bytes (a log's chunk can end inside a character); rejects on a failure or after 15 s. */
function execBytes(target: WorkspaceTarget, argv: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof proc.spawnProcess>
    try {
      child = proc.spawnProcess(target, argv, undefined)
    } catch (e) {
      return reject(e)
    }
    const chunks: Buffer[] = []
    const timer = setTimeout(() => child.kill(), 15000)
    child.stdout.on('data', (b: Buffer) => chunks.push(b))
    child.stderr.resume()
    child.stdin.end()
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Buffer.concat(chunks))
      else reject(new Error(`exit ${code}`))
    })
  })
}
