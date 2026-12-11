import type { ProjectTarget, WslDistro } from '@shared/types'
import { COMMANDS_SCRIPT, DEFAULT_DRIVE_ROOT, isWslPath, parseDistroVersions, parseFoundCommands, type WorkspaceTarget } from '@shared/workspaceTarget'
import * as proc from './exec'

/**
 * What main knows about the WSL distros: their versions (`wsl.exe -l -v`, read once), each distro's PATH as its
 * interactive login shell has it (read once per distro, handed to spawns by exec.ts) and its $HOME. No electron
 * import. Off Windows without the test switch there are no distros and every folder is local.
 */

const LOCAL: ProjectTarget = { kind: 'local' }
const MARK = '__SLDEV_PATH__'
const PATH_TIMEOUT_MS = 8000

let list: Promise<WslDistro[]> | null = null
let versions: Map<string, 1 | 2> | undefined

/** The distros, read once (again after a failure). Empty where WSL can't run. */
export function distros(): Promise<WslDistro[]> {
  if (!proc.wslAvailable()) return Promise.resolve([])
  list ??= readDistros().then(
    (d) => {
      versions = new Map(d.map((x) => [x.name.toLowerCase(), x.version]))
      return d
    },
    (e) => {
      list = null
      throw e
    }
  )
  return list
}

async function readDistros(): Promise<WslDistro[]> {
  const r = await proc.exec({ kind: 'local' }, [proc.wslExe(), '-l', '-v'], undefined, { timeout: 15000 })
  if (r.code === 0) return parseDistroVersions(r.stdout)
  // Windows without WSL (no wsl.exe), or WSL with no distro installed (exits non-zero with its "no installed
  // distributions" text, Wsl/…DISTRO_NOT_FOUND, or the install help of an inbox wsl.exe): no distros, not an error.
  // A timeout or another Wsl/ error code still is one.
  if (r.error?.code === 'ENOENT') return []
  const text = `${r.stdout}\n${r.stderr}`.replace(/\0/g, '')
  if (!r.killed && !parseDistroVersions(r.stdout).length && (!/Wsl\//.test(text) || /DISTRO_NOT_FOUND/.test(text))) return []
  throw new Error(`wsl.exe -l -v failed: ${r.stderr.replace(/\0/g, '').trim() || `exit ${r.code}`}`)
}

/** Versions by lowercase name for the synchronous resolver; undefined until loaded (a WSL path then counts as WSL 2). */
export const knownVersions = (): ReadonlyMap<string, 1 | 2> | undefined => versions

/** The distros a project can be cloned into: WSL 2 only. */
export async function cloneDistros(): Promise<WslDistro[]> {
  return (await distros()).filter((d) => d.version === 2)
}

/** What one `bash -lic` tells about a distro. */
export interface DistroEnv {
  /** its interactive login PATH */
  path: string
  /** false when the distro can't start Windows programs ([interop] enabled=false); undefined when it didn't say */
  interop?: boolean
  /** where Codex keeps its sessions there: $CODEX_HOME, else $HOME/.codex (a distro path) */
  codexHome?: string
  /** where Windows drives are mounted (`/mnt/`, `/` for `[automount] root=/`); undefined when wslpath didn't say */
  driveRoot?: string
}

const envs = new Map<string, Promise<DistroEnv | null>>()

/**
 * The script: the PATH, whether interop is registered (WSL leaves the WSLInterop binfmt out when it's off; newer
 * versions name it WSLInterop-late; nothing when binfmt_misc isn't mounted at all), Codex's home and the drive mount
 * root (`wslpath -u 'C:\'` minus `c/`; nothing when wslpath fails), each followed by a mark so whatever the shell
 * prints around them is ignored. Fixed: nothing is quoted into it.
 */
const ENV_SCRIPT = [
  `printf '%s%s%s' ${MARK} "$PATH" ${MARK}`,
  // without binfmt_misc mounted nothing can be said (an old distro): no flag, which counts as on
  'i=0; for f in /proc/sys/fs/binfmt_misc/WSLInterop*; do [ -e "$f" ] && i=1; done; [ -e /proc/sys/fs/binfmt_misc/register ] || i=',
  `printf 'interop=%s%s' "$i" ${MARK}`,
  `printf '%s%s' "\${CODEX_HOME:-$HOME/.codex}" ${MARK}`,
  `d=$(wslpath -u 'C:\\' 2>/dev/null) || d=; d=\${d%/}; case $d in */c) d=\${d%c} ;; *) d= ;; esac`,
  `printf '%s%s' "$d" ${MARK}`
].join('; ')

/**
 * The distro's PATH from `bash -lic` (nvm and the like set it in .bashrc, which `bash -lc` skips), with its interop
 * flag and Codex's home from the same call. Null when it fails or times out: spawns then keep `bash -lc`'s PATH.
 * Read once per distro (again after a failure).
 */
export function distroEnv(distro: string, timeoutMs = PATH_TIMEOUT_MS): Promise<DistroEnv | null> {
  const key = distro.toLowerCase()
  let p = envs.get(key)
  if (!p) {
    p = readEnv(distro, timeoutMs).then((env) => {
      proc.setDistroPath(distro, env?.path ?? null)
      proc.setDistroDriveRoot(distro, env?.driveRoot ?? null)
      // a failed read (a cold distro start with nvm in .bashrc can pass the timeout) is tried again next time
      if (!env) envs.delete(key)
      return env
    })
    envs.set(key, p)
  }
  return p
}

/** The distro's PATH (see distroEnv), or null when it couldn't be read. */
export async function distroPath(distro: string, timeoutMs = PATH_TIMEOUT_MS): Promise<string | null> {
  return (await distroEnv(distro, timeoutMs))?.path ?? null
}

/** Whether the distro can run Windows programs; an unknown answer (a failed read, an old distro) counts as yes. */
export async function distroInterop(distro: string): Promise<boolean> {
  return (await distroEnv(distro))?.interop !== false
}

async function readEnv(distro: string, timeoutMs: number): Promise<DistroEnv | null> {
  try {
    const r = await proc.exec({ kind: 'wsl', distro }, ['bash', '-lic', ENV_SCRIPT], undefined, { timeout: timeoutMs, maxBuffer: 1024 * 1024 })
    return r.killed ? null : parseDistroEnv(r.stdout)
  } catch {
    return null
  }
}

/** The value between the first two marks, when it looks like a PATH. */
export function parseMarkedPath(out: string): string | null {
  const parts = out.split(MARK)
  if (parts.length < 3) return null
  const path = parts[1].trim()
  return path.startsWith('/') && !/[\r\n\0]/.test(path) ? path : null
}

/**
 * The PATH read's whole answer: the PATH, then `interop=1|0`, then Codex's home, then the drive mount root, each closed
 * by a mark. A part that is missing or garbled is left out (unknown), never guessed: no interop flag counts as interop
 * on, no drive root as `/mnt/`.
 */
export function parseDistroEnv(out: string): DistroEnv | null {
  const path = parseMarkedPath(out)
  if (!path) return null
  const parts = out.split(MARK)
  const flag = /^interop=([01])$/.exec((parts[2] ?? '').trim())
  const codex = parts.length > 4 ? parts[3].trim() : ''
  const root = parts.length > 5 ? parts[4].trim() : ''
  return {
    path,
    ...(flag ? { interop: flag[1] === '1' } : {}),
    ...(codex.startsWith('/') && !/[\r\n\0]/.test(codex) ? { codexHome: codex } : {}),
    ...(/^\/([^/\\\s\0]+\/)*$/.test(root) ? { driveRoot: root } : {})
  }
}

/**
 * Which of `bins` are commands in the distro, with its PATH from the PATH read: one wsl.exe call for all of them.
 * Asked again each time the window asks (the Agents tab, the New mission form opening), never cached here.
 */
export async function installedIn(distro: string, bins: string[]): Promise<string[]> {
  const asked = bins.filter((b) => typeof b === 'string' && b && !b.startsWith('-'))
  if (!asked.length) return []
  const env = await distroEnv(distro)
  const r = await proc.exec({ kind: 'wsl', distro }, ['sh', '-c', COMMANDS_SCRIPT, 'sh', ...asked], undefined, { timeout: 15000 })
  if (r.code !== 0) throw new Error(`Couldn't check the agents in ${distro}: ${r.stderr.trim() || `exit ${r.code}`}`)
  return parseFoundCommands(r.stdout, asked, env?.driveRoot)
}

/** The distro user's home as a host path (`\\wsl.localhost\<distro>\home\ann`), for cloning into it. */
export async function distroHome(distro: string): Promise<string> {
  const target: WorkspaceTarget = { kind: 'wsl', distro }
  const r = await proc.exec(target, ['printenv', 'HOME'], undefined, { timeout: 15000 })
  const home = r.stdout.trim()
  if (r.code !== 0 || !home.startsWith('/')) throw new Error(`Couldn't read $HOME in ${distro}: ${r.stderr.trim() || `exit ${r.code}`}`)
  return proc.hostPath(target, home)
}

/**
 * Where `folder`'s processes run, for the project hint. Loads the distro versions and the distro's PATH first, so
 * both caches are warm before the project's first command.
 */
export async function projectTarget(folder: string): Promise<ProjectTarget> {
  if (!folder || !proc.wslAvailable()) return LOCAL
  const w = isWslPath(folder, proc.pathOptions())
  if (!w) return LOCAL
  const listed = await distros().catch(() => [] as WslDistro[])
  const d = listed.find((x) => x.name.toLowerCase() === w.distro.toLowerCase())
  const distro = d?.name ?? w.distro
  if (d?.version === 1) return { kind: 'wsl', distro, version: 1 }
  const env = await distroEnv(distro)
  const interop = env?.interop === false ? { interop: false as const } : {}
  return env ? { kind: 'wsl', distro, version: 2, ...interop } : { kind: 'wsl', distro, version: 2, pathNote: `Couldn't read ${distro}'s PATH from bash -lic: programs from nvm (node, npm) may not be found.` }
}

/** What to tell about a distro without interop: what it costs and how to turn it on. */
export function interopOffNote(distro: string): string {
  return `WSL interop is off in ${distro}, so agents there can't run the hooks and sldev tools that report back to sldev-io. To turn it on, set [interop] enabled=true in ${distro}'s /etc/wsl.conf, run wsl --shutdown, then restart sldev-io.`
}

/**
 * A host path as the target names it, once a WSL distro's drive mount root is known: until its PATH read lands,
 * `C:\…` would map to `/mnt/c/…`, which doesn't exist on a distro with `[automount] root=/`. Cached after the first read.
 */
export async function targetPathReady(target: WorkspaceTarget, p: string): Promise<string> {
  if (target.kind === 'wsl') await distroEnv(target.distro).catch(() => null)
  return proc.targetPath(target, p)
}

/** Where the distro mounts Windows drives: `/mnt/` until its PATH read says otherwise (or when it couldn't). */
export async function distroDriveRoot(distro: string): Promise<string> {
  return (await distroEnv(distro))?.driveRoot ?? DEFAULT_DRIVE_ROOT
}

/** Forget what was read (tests). */
export function resetWslCaches(): void {
  list = null
  versions = undefined
  for (const k of envs.keys()) {
    proc.setDistroPath(k, null)
    proc.setDistroDriveRoot(k, null)
  }
  envs.clear()
}
