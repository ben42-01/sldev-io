import type { ProjectTarget, WslDistro } from '@shared/types'
import { isWslPath, parseDistroVersions, type WorkspaceTarget } from '@shared/workspaceTarget'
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

const paths = new Map<string, Promise<string | null>>()

/**
 * The distro's PATH from `bash -lic` (nvm and the like set it in .bashrc, which `bash -lc` skips), between marks
 * so whatever the shell prints around it is ignored. Null when it fails or times out: spawns then keep `bash -lc`'s
 * PATH. Read once per distro (again after a failure); the script is fixed, nothing is quoted into it.
 */
export function distroPath(distro: string, timeoutMs = PATH_TIMEOUT_MS): Promise<string | null> {
  const key = distro.toLowerCase()
  let p = paths.get(key)
  if (!p) {
    p = readPath(distro, timeoutMs).then((path) => {
      proc.setDistroPath(distro, path)
      // a failed read (a cold distro start with nvm in .bashrc can pass the timeout) is tried again next time
      if (!path) paths.delete(key)
      return path
    })
    paths.set(key, p)
  }
  return p
}

async function readPath(distro: string, timeoutMs: number): Promise<string | null> {
  try {
    const r = await proc.exec({ kind: 'wsl', distro }, ['bash', '-lic', `printf '%s%s%s' ${MARK} "$PATH" ${MARK}`], undefined, { timeout: timeoutMs, maxBuffer: 1024 * 1024 })
    return r.killed ? null : parseMarkedPath(r.stdout)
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
  const path = await distroPath(distro)
  return path ? { kind: 'wsl', distro, version: 2 } : { kind: 'wsl', distro, version: 2, pathNote: `Couldn't read ${distro}'s PATH from bash -lic: programs from nvm (node, npm) may not be found.` }
}

/** Forget what was read (tests). */
export function resetWslCaches(): void {
  list = null
  versions = undefined
  for (const k of paths.keys()) proc.setDistroPath(k, null)
  paths.clear()
}
