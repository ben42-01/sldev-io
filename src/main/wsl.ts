import type { ProjectTarget, WslDistro } from '@shared/types'
import { COMMANDS_SCRIPT, isWslPath, parseDistroVersions, parseFoundCommands, type WorkspaceTarget } from '@shared/workspaceTarget'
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

/** One PATH read's outcome: the env, or why there is none (`timedOut`: wsl.exe was killed, as on a cold distro start). */
type EnvRead = { env: DistroEnv } | { env: null; timedOut: boolean; reason: string }

/**
 * reads in flight with the time their own limit runs out, and the successful one once it lands (`until` 0); a
 * failure is dropped, so the next caller reads again
 */
const envs = new Map<string, { p: Promise<EnvRead>; until: number }>()
/** distros whose last read failed, so a later success is announced (the project hint drops its note) */
const failedOnce = new Set<string>()
/** how many distroEnvReady calls are in progress per distro, and the distros the window was told are starting */
const waits = new Map<string, number>()
const announced = new Set<string>()

/** What a distro is doing, for the window: `starting` once a read timed out and the longer wait began. */
export type DistroState = 'starting' | 'ready' | 'failed'
let onState: ((distro: string, state: DistroState) => void) | undefined

/** Where index.ts hears that a distro is starting, came up or didn't (sent to the window as wsl:distro). */
export function onDistroState(cb: ((distro: string, state: DistroState) => void) | undefined): void {
  onState = cb
}

/**
 * The first read's limit and the whole cold-start wait. The test switch (SLDEV_WSL_ON_LINUX=1) lets tests and e2e
 * shorten them with SLDEV_WSL_PATH_TIMEOUT_MS and SLDEV_WSL_COLD_START_MS; a real install always uses 8 s and 60 s.
 */
const COLD_START_MS = 60_000
const limitMs = (name: string, fallback: number): number => {
  if (process.env.SLDEV_WSL_ON_LINUX !== '1') return fallback
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}
const pathTimeoutMs = (): number => limitMs('SLDEV_WSL_PATH_TIMEOUT_MS', PATH_TIMEOUT_MS)
const coldStartMs = (): number => limitMs('SLDEV_WSL_COLD_START_MS', COLD_START_MS)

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
 * One read of the distro's env, shared while in flight and kept once it succeeded. A caller with less time left than
 * the read in flight waits only its own limit (then counts as timed out), never the longer one it joined.
 */
function readOnce(distro: string, timeoutMs: number): Promise<EnvRead> {
  const key = distro.toLowerCase()
  let e = envs.get(key)
  if (!e) {
    const entry = {
      until: Date.now() + timeoutMs,
      p: readEnv(distro, timeoutMs).then((r) => {
        proc.setDistroPath(distro, r.env?.path ?? null)
        proc.setDistroDriveRoot(distro, r.env?.driveRoot ?? null)
        if (!r.env) {
          // a failed read (a cold distro start with nvm in .bashrc can pass the timeout) is tried again next time
          if (envs.get(key) === entry) envs.delete(key)
          failedOnce.add(key)
        } else {
          entry.until = 0
          if (failedOnce.delete(key)) onState?.(distro, 'ready')
        }
        return r
      })
    }
    envs.set(key, entry)
    return entry.p
  }
  if (e.until <= Date.now() + timeoutMs) return e.p
  const shared = e.p
  return new Promise<EnvRead>((resolve) => {
    const t = setTimeout(() => resolve({ env: null, timedOut: true, reason: `no answer within ${Math.round(timeoutMs / 100) / 10} s` }), timeoutMs)
    void shared.then((r) => {
      clearTimeout(t)
      resolve(r)
    })
  })
}

/**
 * The distro's PATH from `bash -lic` (nvm and the like set it in .bashrc, which `bash -lc` skips), with its interop
 * flag and Codex's home from the same call. Null when it fails or times out: spawns then keep `bash -lc`'s PATH.
 * Read once per distro (again after a failure). Fine for git, terminals and the project hint; what an agent starts
 * with goes through distroEnvReady, which never guesses.
 */
export async function distroEnv(distro: string, timeoutMs = pathTimeoutMs()): Promise<DistroEnv | null> {
  return (await readOnce(distro, timeoutMs)).env
}

/**
 * The distro's env for what an agent starts with (hook info, installed agents, prompt paths), or an error saying why
 * not. A read that times out is a distro still starting (≈36 s after `wsl --shutdown` on a real machine): it is read
 * again until COLD_START_MS has passed since this call began. Each caller gets its whole wait (one that joins late
 * doesn't inherit an earlier caller's nearly spent one), while the reads themselves are shared. The window hears
 * `starting` once a read timed out and `failed` when the last caller gives up. Any other failure throws at
 * once. Nothing from a failure is kept: the next call reads again.
 */
export async function distroEnvReady(distro: string): Promise<DistroEnv> {
  const key = distro.toLowerCase()
  const started = Date.now()
  const limit = coldStartMs()
  waits.set(key, (waits.get(key) ?? 0) + 1)
  let r: EnvRead | undefined
  try {
    r = await readOnce(distro, pathTimeoutMs())
    while (!r.env) {
      if (!r.timedOut) throw new Error(`Couldn't read ${distro}'s PATH from bash -lic: ${r.reason}`)
      const left = limit - (Date.now() - started)
      if (left <= 0) throw new Error(coldStartMessage(distro, limit))
      if (!announced.has(key)) {
        announced.add(key)
        onState?.(distro, 'starting')
      }
      r = await readOnce(distro, left)
    }
    return r.env
  } finally {
    const n = (waits.get(key) ?? 1) - 1
    if (n > 0) waits.set(key, n)
    else {
      waits.delete(key)
      // the last caller gave up (a success already said `ready`, in readOnce)
      if (announced.delete(key) && !r?.env) onState?.(distro, 'failed')
    }
  }
}

/** Why an agent didn't start in a distro that didn't answer in time, and what to do. */
export function coldStartMessage(distro: string, limit = coldStartMs()): string {
  const s = Math.round(limit / 1000)
  return `${distro} didn't answer within ${s} s (a WSL distro can take a while to start after wsl --shutdown or a reboot). Try again in a moment.`
}

/** The distro's PATH (see distroEnv), or null when it couldn't be read. */
export async function distroPath(distro: string, timeoutMs = pathTimeoutMs()): Promise<string | null> {
  return (await distroEnv(distro, timeoutMs))?.path ?? null
}

async function readEnv(distro: string, timeoutMs: number): Promise<EnvRead> {
  try {
    const r = await proc.exec({ kind: 'wsl', distro }, ['bash', '-lic', ENV_SCRIPT], undefined, { timeout: timeoutMs, maxBuffer: 1024 * 1024 })
    if (r.killed) return { env: null, timedOut: true, reason: `no answer within ${Math.round(timeoutMs / 100) / 10} s` }
    const env = parseDistroEnv(r.stdout)
    if (env) return { env }
    const err = r.stderr.replace(/\0/g, '').trim().split('\n').slice(-3).join(' ')
    return { env: null, timedOut: false, reason: err || (r.code ? `exit ${r.code}` : 'no PATH in its output') }
  } catch (e) {
    return { env: null, timedOut: false, reason: e instanceof Error ? e.message : String(e) }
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
  // never with a guessed drive root: a Windows install under it isn't the distro's
  const env = await distroEnvReady(distro)
  const r = await proc.exec({ kind: 'wsl', distro }, ['sh', '-c', COMMANDS_SCRIPT, 'sh', ...asked], undefined, { timeout: 15000 })
  if (r.code !== 0) throw new Error(`Couldn't check the agents in ${distro}: ${r.stderr.trim() || `exit ${r.code}`}`)
  return parseFoundCommands(r.stdout, asked, env.driveRoot)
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
  return env ? { kind: 'wsl', distro, version: 2, ...interop } : { kind: 'wsl', distro, version: 2, pathNote: pathNote(distro) }
}

/** The hint's note while a distro's PATH isn't read; dropped once a later read succeeds (wsl:distro `ready`). */
const pathNote = (distro: string): string =>
  `Couldn't read ${distro}'s PATH from bash -lic yet: the distro may still be starting (the first start after wsl --shutdown or a reboot takes a while). Until it answers, programs from nvm (node, npm) may not be found, and missions wait for it.`

/** What to tell about a distro without interop: what it costs and how to turn it on. */
export function interopOffNote(distro: string): string {
  return `WSL interop is off in ${distro}, so agents there can't run the hooks and sldev tools that report back to sldev-io. To turn it on, set [interop] enabled=true in ${distro}'s /etc/wsl.conf, run wsl --shutdown, then restart sldev-io.`
}

/**
 * A host path as the target names it, once a WSL distro's drive mount root is known: until its PATH read lands,
 * `C:\…` would map to `/mnt/c/…`, which doesn't exist on a distro with `[automount] root=/`. Waits like
 * distroEnvReady and rejects when the distro doesn't answer: never the `/mnt/` guess.
 */
export async function targetPathReady(target: WorkspaceTarget, p: string): Promise<string> {
  if (target.kind === 'wsl') await distroEnvReady(target.distro)
  return proc.targetPath(target, p)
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
  failedOnce.clear()
  waits.clear()
  announced.clear()
}
