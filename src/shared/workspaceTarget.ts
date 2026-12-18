import type { ContainerSetting, ProjectTarget } from './types'

/**
 * Where a project's processes run: on this machine, in a WSL distro, or in a running Docker container that mounts
 * the project. Pure: no fs, no env, no process. src/main/exec.ts is the only place that turns a target into a spawn;
 * everything here is the mapping it needs (paths both ways, the argv for wsl.exe and `docker exec`, wsl.exe's list
 * output).
 */

export type WorkspaceTarget =
  | { kind: 'local' }
  | { kind: 'wsl'; distro: string }
  | DockerTarget

/**
 * A running container whose bind mounts hold the project. `mounts`: host folder → where the container sees it.
 * `user`: `uid:gid` (or a name) every process runs as (`docker exec -u`), so files written in the mount stay owned by
 * the host's user; absent, the container's default user.
 */
export interface DockerTarget {
  kind: 'docker'
  container: string
  mounts: { host: string; inside: string }[]
  user?: string
}

export interface PathOptions {
  /**
   * Tests only (main passes it when SLDEV_WSL_ON_LINUX=1): `<testRoot>/<distro>/<linux path>` is the host form of a
   * distro path, as `\\wsl.localhost\<distro>\…` is on Windows. Absent, UNC handling is exactly as without it.
   */
  testRoot?: string
  /**
   * Where the distro mounts Windows drives, as `wslpath -u 'C:\'` prints it minus `c/` (`/mnt/`, or `/` for
   * `[automount] root=/`). Absent: `/mnt/`, exactly as before the root was read.
   */
  driveRoot?: string
}

/** The default drive mount root, and the form every root is compared in: leading and trailing `/`. */
export const DEFAULT_DRIVE_ROOT = '/mnt/'

/** `root` as `/…/`; anything that isn't an absolute path counts as the default. */
export function driveRootOf(root: string | undefined): string {
  if (!root || !root.startsWith('/') || /[\r\n\0\\]/.test(root)) return DEFAULT_DRIVE_ROOT
  return `/${root.split('/').filter(Boolean).map((p) => `${p}/`).join('')}`
}

export interface WrapOptions extends PathOptions {
  /** the wsl.exe to run (tests point it at a fake); main reads it from SLDEV_WSL_EXE */
  wslExe?: string
  /** the docker CLI to run; `docker` from PATH when absent */
  dockerExe?: string
  /**
   * Docker: the names of the variables the spawn adds, each passed as `-e NAME` with no value, so `docker` takes the
   * value from its own environment (the spawn's env) and no token shows on a command line. A name with `=` throws.
   */
  env?: readonly string[]
  /** Docker: a terminal (`-t`); ptys only, never a piped process */
  tty?: boolean
}

export interface HostCommand {
  file: string
  args: string[]
  /** where the host process starts; undefined for wsl, whose folder goes in `--cd` */
  cwd: string | undefined
}

/** The variable main passes the distro's interactive PATH in (read once with `bash -lic`, see src/main/wsl.ts). */
export const WSL_PATH_VAR = 'SLDEV_WSL_PATH'

/**
 * Sets PATH from SLDEV_WSL_PATH when main passed one: nvm puts node on PATH in .bashrc, which `bash -lc` skips. The
 * value comes in through the environment, never quoted into the script.
 */
export const PATH_PRELUDE = `[ -n "$${WSL_PATH_VAR}" ] && PATH="$${WSL_PATH_VAR}"`

/**
 * The script `bash -lc` runs: it execs its own arguments, so the program gets them exactly as given (no shell
 * parses them) and still starts with the login shell's PATH (or the distro's PATH, above). `sldev` is only $0,
 * the name in error messages.
 */
export const EXEC_ARGS = `${PATH_PRELUDE}; exec "$@"`

// `\\?\UNC\` is the long-path form Node gives for long paths and some realpath results
const UNC = /^((?:[\\/]{2}\?[\\/]UNC[\\/]|[\\/]{2})(?:wsl\.localhost|wsl\$)([\\/])([^\\/]+))(?:[\\/](.*))?$/i
const DRIVE = /^([A-Za-z]):(?:[\\/](.*))?$/

/**
 * `\\wsl.localhost\Ubuntu\home\ann` (or `\\wsl$\…`, `\\?\UNC\wsl.localhost\…`, any case, either slash) → its distro
 * and Linux path. With a test root, `<root>/Ubuntu/home/ann` too.
 */
export function isWslPath(hostPath: string, opts: PathOptions = {}): { distro: string; path: string } | null {
  const m = UNC.exec(hostPath)
  if (m) return { distro: m[3], path: linuxPath(m[4] ?? '') }
  const under = underRoot(hostPath, opts)
  if (under === null) return null
  const [distro, ...rest] = under.split('/').filter(Boolean)
  return distro && /^[\w.-]+$/.test(distro) ? { distro, path: linuxPath(rest.join('/')) } : null
}

const trimRoot = (root: string): string => root.replace(/\/+$/, '')

/** what follows the test root in `p` ('' for the root itself), or null when there's no test root or p isn't under it */
function underRoot(p: string, opts: PathOptions): string | null {
  if (!opts.testRoot) return null
  const root = trimRoot(opts.testRoot)
  if (p === root) return ''
  return p.startsWith(`${root}/`) ? p.slice(root.length + 1) : null
}

/** `a\b/c\` → `/a/b/c`; the root stays `/` */
function linuxPath(rest: string): string {
  const parts = rest.split(/[\\/]+/).filter(Boolean)
  return `/${parts.join('/')}`
}

/** A host path → the same folder or file as the target sees it. Identity for local. */
export function toTarget(target: WorkspaceTarget, hostPath: string, opts: PathOptions = {}): string {
  switch (target.kind) {
    case 'local':
      return hostPath
    case 'docker':
      return throughMounts(target, hostPath, 'host', 'inside')
    case 'wsl': {
      const unc = isWslPath(hostPath, opts)
      if (unc) {
        if (unc.distro.toLowerCase() !== target.distro.toLowerCase()) throw new Error(`${hostPath} is in the WSL distro ${unc.distro}, not ${target.distro}.`)
        return unc.path
      }
      const drive = DRIVE.exec(hostPath)
      if (drive) return `${driveRootOf(opts.driveRoot)}${drive[1].toLowerCase()}${drive[2] ? linuxPath(drive[2]) : ''}`
      // Taken as a Linux path already. On Windows a host path like this means the root of the current drive, so
      // callers must pass absolute host paths (C:\…, \\wsl.localhost\…), never rely on this.
      if (hostPath.startsWith('/')) return hostPath
      throw new Error(`${hostPath} can't be reached from the WSL distro ${target.distro}.`)
    }
  }
}

export interface HostOptions extends PathOptions {
  /**
   * A host path the result should look like: when it's a UNC path in the same distro, its head (`\\wsl$\Ubuntu`,
   * `\\?\UNC\wsl.localhost\Ubuntu`, either slash) is kept, so a path git printed for a project opened as `\\wsl$\…`
   * compares equal to the project's own folder. Without it, `\\wsl.localhost\<distro>\…`.
   */
  like?: string
}

/**
 * A path inside the target → where the host finds it. Identity for local. With a test root, a path already under it
 * is left as it is: the fake wsl.exe doesn't chroot, so git in it prints host paths. A Linux name containing `\`
 * (legal there) doesn't survive the trip: the host reads it as a separator.
 */
export function toHost(target: WorkspaceTarget, targetPath: string, opts: HostOptions = {}): string {
  switch (target.kind) {
    case 'local':
      return targetPath
    case 'docker':
      return throughMounts(target, targetPath, 'inside', 'host')
    case 'wsl': {
      if (!targetPath.startsWith('/')) throw new Error(`${targetPath} isn't an absolute path in the WSL distro ${target.distro}.`)
      if (underRoot(targetPath, opts) !== null) return targetPath
      const parts = targetPath.split('/').filter(Boolean)
      if (opts.testRoot) return [trimRoot(opts.testRoot), target.distro, ...parts].join('/')
      // drives are mounted lowercase; /mnt/C is an ordinary (case-sensitive) folder
      const root = driveRootOf(opts.driveRoot).split('/').filter(Boolean)
      const letter = parts[root.length]
      if (root.every((r, i) => parts[i] === r) && /^[a-z]$/.test(letter ?? '')) return `${letter.toUpperCase()}:\\${parts.slice(root.length + 1).join('\\')}`
      const like = opts.like ? UNC.exec(opts.like) : null
      if (like && like[3].toLowerCase() === target.distro.toLowerCase()) return [like[1], ...parts].join(like[2])
      return `\\\\wsl.localhost\\${target.distro}\\${parts.join('\\')}`
    }
  }
}

/**
 * How the host starts `argv` in the target. Local: exactly the argv and folder the caller gave. WSL:
 * `wsl.exe -d <distro> --cd <dir> --exec bash -lc 'exec "$@"' sldev …argv`. `--exec`, not `--`: after `--`
 * wsl.exe hands the rest to the distro's default shell, which would parse quotes, `$` and globs in a prompt.
 * Docker: `docker exec -i [-t] [-u <user>] [-w <dir inside>] [-e NAME…] <container> …argv`; docker execs the argv
 * itself, no shell. Elements are never joined, quoted or escaped here.
 */
export function wrapArgv(target: WorkspaceTarget, argv: string[], cwd: string | undefined, opts: WrapOptions = {}): HostCommand {
  if (!argv.length || !argv[0]) throw new Error('Nothing to run')
  switch (target.kind) {
    case 'local':
      return { file: argv[0], args: argv.slice(1), cwd }
    case 'docker':
      return { file: dockerExe(opts), args: [...dockerHead(target, cwd, opts), ...argv], cwd: undefined }
    case 'wsl':
      return { file: wslExe(opts), args: [...wslHead(target, cwd, opts), '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', ...argv], cwd: undefined }
  }
}

/**
 * A typed command line (runtime, task, setup) for a target: the one place a string is a shell command, as it is
 * for local ones. Null for local: callers keep today's platform shell. In WSL it runs as the argv `bash -c
 * <command>` through the same exec script as any argv: the command is parsed exactly as typed, and the inner bash
 * gets one simple command to exec. A two-line script (prelude, then the command) made bash before 5.1 fork the
 * command, so a kill reached bash and left the command running in the distro. In a container: `sh -lc <command>`
 * after the same `docker exec` head as an argv (sh, since a container may have no bash).
 */
export function shellArgv(target: WorkspaceTarget, command: string, cwd?: string, opts: WrapOptions = {}): string[] | null {
  switch (target.kind) {
    case 'local':
      return null
    case 'docker':
      return [dockerExe(opts), ...dockerHead(target, cwd, opts), 'sh', '-lc', command]
    case 'wsl':
      return [wslExe(opts), ...wslHead(target, cwd, opts), '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', 'bash', '-c', command]
  }
}

export interface ResolveOptions extends PathOptions {
  /** WSL can run here: Windows, or the test switch on Linux. Off, every folder is local. */
  wsl: boolean
  /** distro versions from `wsl.exe -l -v` by lowercase name; a distro not in it (not loaded yet) counts as WSL 2 */
  versions?: ReadonlyMap<string, 1 | 2>
}

/**
 * Where a folder's processes run, from its path alone: in its distro for a WSL path, except a WSL 1 distro, which
 * stays local (Windows git on the UNC path, as before W1). Everything else is local.
 */
export function targetForPath(path: string | undefined, opts: ResolveOptions): WorkspaceTarget {
  if (!path || !opts.wsl) return { kind: 'local' }
  const w = isWslPath(path, opts)
  if (!w) return { kind: 'local' }
  return opts.versions?.get(w.distro.toLowerCase()) === 1 ? { kind: 'local' } : { kind: 'wsl', distro: w.distro }
}

/**
 * Why a process starts, which decides where it runs in a container project: `app` is the app's own work on the
 * project (git, gh, docker, editors, the code map and context readers), which stays on this computer; `run` executes
 * the project (terminals, typed commands, agents, setup, checks) and goes into the container. A WSL folder runs both
 * in its distro, a local one both here.
 */
export type TargetPurpose = 'app' | 'run'

/** `/a/b/` → `/a/b` (the root stays `/`) */
const folderOf = (p: string): string => p.replace(/\/+$/, '') || '/'

/**
 * Where a docker project's worktrees go, under its main checkout: inside the folder the container mounts (the usual
 * `../.sldev-worktrees/<repo>/` isn't), git-ignored by a `.gitignore` holding `*` in it.
 */
export const IN_REPO_WORKTREES = '.sldev/worktrees'

const IN_REPO_WORKTREE = /^(\/.*)\/\.sldev\/worktrees\/[^/]+(?=\/|$)/

/** The worktree folder a path is in when it's under some `<repo>/.sldev/worktrees/<folder>` (the innermost), else null. */
export function inRepoWorktreeRoot(path: string): string | null {
  return IN_REPO_WORKTREE.exec(path.replace(/\/+$/, ''))?.[0] ?? null
}

/**
 * The container setting a folder falls under: its own, or the nearest parent folder's (a subfolder opened as a
 * project, a worktree inside the repo), the deepest one winning. POSIX paths only: Docker projects run on Linux. A folder in one of a docker
 * project's worktrees (`<repo>/.sldev/worktrees/<folder>/<sub>`) that no setting covers by its path is the project's
 * as `<repo>/<sub>` is, so a project opened in a subfolder of its repository runs its worktrees in its container too.
 */
export function containerSettingFor(path: string | undefined, settings: Readonly<Record<string, ContainerSetting>>): { folder: string; setting: ContainerSetting } | null {
  if (!path || !path.startsWith('/')) return null
  const own = settingByPath(path, settings)
  if (own) return own
  const m = IN_REPO_WORKTREE.exec(folderOf(path))
  return m ? settingByPath(m[1] + folderOf(path).slice(m[0].length), settings) : null
}

function settingByPath(path: string, settings: Readonly<Record<string, ContainerSetting>>): { folder: string; setting: ContainerSetting } | null {
  const p = folderOf(path)
  let best: { folder: string; setting: ContainerSetting } | null = null
  for (const [key, setting] of Object.entries(settings)) {
    if (setting?.kind !== 'docker' || !key.startsWith('/')) continue
    const folder = folderOf(key)
    const under = p === folder || folder === '/' || p.startsWith(`${folder}/`)
    if (under && (!best || folder.length > best.folder.length)) best = { folder, setting }
  }
  return best
}

/**
 * Where a folder's process runs, by purpose: a folder with a container setting runs the project (`run`) in the
 * container, by its name, and the app's own work (`app`) here. Any other folder goes to `byPath` (local or WSL) for
 * both purposes, exactly as before settings existed.
 */
export function resolveByPurpose(
  path: string | undefined,
  purpose: TargetPurpose,
  settings: Readonly<Record<string, ContainerSetting>>,
  byPath: (path: string | undefined) => WorkspaceTarget
): WorkspaceTarget {
  const found = containerSettingFor(path, settings)
  if (!found) return byPath(path)
  if (purpose === 'app') return { kind: 'local' }
  const { container, mounts, user } = found.setting
  return { kind: 'docker', container, mounts: mounts.map((m) => ({ host: m.host, inside: m.inside })), ...(user ? { user } : {}) }
}

const wslExe = (opts: WrapOptions): string => opts.wslExe || 'wsl.exe'

const dockerExe = (opts: WrapOptions): string => opts.dockerExe || 'docker'

// docker's own rules for names (ids are hex, so they pass too): never starting with `-`, which docker would read as a flag
const CONTAINER_NAME = /^[A-Za-z0-9][\w.-]*$/
const ENV_NAME = /^[^=\0]+$/

/**
 * `exec -i [-t] [-u <user>] [-w <dir>] [-e NAME…] <container>`. Without a folder no `-w`: the container's own working
 * directory. Env names only, never `NAME=value` (the value would show in `ps` and in docker's logs).
 */
function dockerHead(target: DockerTarget, cwd: string | undefined, opts: WrapOptions): string[] {
  if (!CONTAINER_NAME.test(target.container)) throw new Error(`"${target.container}" isn't a container name.`)
  const head = ['exec', '-i']
  if (opts.tty) head.push('-t')
  if (target.user) head.push('-u', target.user)
  if (cwd) head.push('-w', toTarget(target, cwd))
  for (const name of opts.env ?? []) {
    if (!ENV_NAME.test(name)) throw new Error(`"${name}" isn't a variable name: only names go on docker's command line.`)
    head.push('-e', name)
  }
  head.push(target.container)
  return head
}

/** `/a/b/` → `/a/b`; `/` → `` (so `${base}/rest` still reads right) */
const noTrailing = (p: string): string => p.replace(/\/+$/, '')

/**
 * A path from one side of a container's mounts to the other: the mount whose `from` folder holds it most deeply wins,
 * so a mount nested in another (`/repo` and `/repo/node_modules`) maps to its own place. Absolute POSIX paths only
 * (Docker projects run on Linux); outside every mount, it throws.
 */
function throughMounts(target: DockerTarget, p: string, from: 'host' | 'inside', to: 'host' | 'inside'): string {
  const side = from === 'host' ? 'on this computer' : 'in the container'
  if (!p.startsWith('/')) throw new Error(`${p} isn't an absolute path ${side}.`)
  let best: { base: string; to: string } | null = null
  for (const m of target.mounts) {
    if (!m[from].startsWith('/') || !m[to].startsWith('/')) continue
    const base = noTrailing(m[from])
    if ((p === base || p === `${base}/` || p.startsWith(`${base}/`) || base === '') && (!best || base.length > best.base.length)) best = { base, to: noTrailing(m[to]) }
  }
  if (!best) throw new Error(`${p} isn't in a folder the container ${target.container} mounts, so it can't be reached ${from === 'host' ? 'from the container' : 'from this computer'}.`)
  const rest = noTrailing(p.slice(best.base.length))
  return `${best.to}${rest}` || '/'
}

/** Without a folder, `--cd ~`: otherwise wsl.exe translates the app's own working directory, wherever it started. */
function wslHead(target: { distro: string }, cwd: string | undefined, opts: PathOptions): string[] {
  return ['-d', target.distro, '--cd', cwd ? toTarget({ kind: 'wsl', distro: target.distro }, cwd, opts) : '~']
}

/**
 * wsl.exe writes UTF-16LE (a BOM only sometimes) with NULs and CRLF. A string (exec()'s stdout, decoded as UTF-8)
 * still carries the NULs, and its BOM came out as two U+FFFD, not U+FEFF.
 */
function decode(out: Buffer | string): string {
  if (typeof out !== 'string') {
    const bom = out[0] === 0xff && out[1] === 0xfe
    let zeros = 0
    for (let i = 1; i < Math.min(out.length, 200); i += 2) if (out[i] === 0) zeros++
    out = bom || (out.length > 1 && zeros * 2 >= Math.min(out.length, 200) / 2) ? out.toString('utf16le') : out.toString('utf8')
  }
  return out.replace(/\u0000/g, '').replace(/^(\uFEFF|\uFFFD\uFFFD)/, '')
}

const lines = (out: Buffer | string): string[] =>
  decode(out)
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean)

/**
 * `wsl.exe -l -q`: one distro name per line. Distro names are letters, digits, `.`, `-` and `_`, so lines with spaces
 * (the "has no installed distributions" message wsl.exe prints instead) are dropped.
 */
export function parseDistroList(out: Buffer | string): string[] {
  return lines(out)
    .map((l) => l.replace(/^\*\s*/, ''))
    .filter((l) => /^[\w.-]+$/.test(l))
}

/**
 * `wsl.exe -l -v`. Its header and states are localized, so rows are read by shape: the name first, the version
 * (1 or 2) last; the header has no version and drops out. `*` marks the default distro.
 */
export function parseDistroVersions(out: Buffer | string): { name: string; version: 1 | 2; isDefault: boolean }[] {
  const rows: { name: string; version: 1 | 2; isDefault: boolean }[] = []
  for (const line of lines(out)) {
    const isDefault = line.startsWith('*')
    const cols = line.replace(/^\*\s*/, '').split(/\s+/)
    const last = cols[cols.length - 1]
    if (cols.length < 3 || (last !== '1' && last !== '2')) continue
    rows.push({ name: cols[0], version: last === '1' ? 1 : 2, isDefault })
  }
  return rows
}

/**
 * A string naming a target, for what's kept per target (installed agents, hook info): `local`, `wsl:<distro>`
 * (lowercase: distro names are case-insensitive), `docker:<container>`.
 */
export function targetKey(target: WorkspaceTarget): string {
  switch (target.kind) {
    case 'local':
      return 'local'
    case 'wsl':
      return `wsl:${target.distro.toLowerCase()}`
    case 'docker':
      return `docker:${target.container}`
  }
}

/** One word for `sh`: single quotes, a `'` inside as `'\''`. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** What a mission's hook relay reads from its environment: these must cross back from the distro to Windows. */
export const HOOK_ENV = ['SLDEV_HOOK_PORT', 'SLDEV_HOOK_TOKEN', 'SLDEV_MISSION_ID'] as const

/**
 * The hook command Linux Claude runs (with `sh`) in a WSL distro: the app's own executable on Windows, through
 * interop, as node, running the relay. WSLENV names what crosses back to the Windows process, unflagged so the
 * values go as they are; interop doesn't translate arguments, so the relay is given as Windows sees it, the
 * executable as the distro does (`/mnt/c/…`). The distro's own WSLENV is kept, but without our names: the mission's
 * env lists them flagged `/u` (the way in), and which of two entries for one name WSL takes isn't documented.
 */
export function interopHookCommand(exe: string, relay: string, event: string): string {
  const names = ['ELECTRON_RUN_AS_NODE', ...HOOK_ENV]
  const keep = `set -f; w=${names.join(':')}; IFS=:; for v in $WSLENV; do case \${v%%/*} in ${names.join('|')}|'') ;; *) w=$w:$v ;; esac; done; unset IFS`
  return `${keep}; ELECTRON_RUN_AS_NODE=1 WSLENV=$w ${shQuote(exe)} ${shQuote(relay)} ${event}`
}

/**
 * The script that prints which of its arguments are commands in the target, one per line: the name, a tab and what
 * `command -v` found (the path the distro would run).
 */
export const COMMANDS_SCRIPT = 'for b; do p=$(command -v "$b" 2>/dev/null) && printf "%s\\t%s\\n" "$b" "$p"; done; exit 0'

/**
 * A path on a Windows drive as WSL mounts it (`/mnt/c/…`). WSL appends the Windows PATH to a distro's by default, so an
 * agent installed only on Windows (npm's shim in `/mnt/c/Users/<user>/AppData/Roaming/npm`) is found there too, and
 * would run the Windows copy on the distro's paths: it doesn't count as installed in the distro.
 */
export function onWindowsDrive(path: string, driveRoot?: string): boolean {
  const root = driveRootOf(driveRoot)
  return path.startsWith(root) && /^[a-z]\//.test(path.slice(root.length))
}

/** That script's output: the names it printed, only those that were asked, without the ones found on a Windows drive. */
export function parseFoundCommands(out: string, asked: string[], driveRoot?: string): string[] {
  const found = new Set<string>()
  for (const line of out.split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    const name = (tab < 0 ? line : line.slice(0, tab)).trim()
    if (name && !(tab >= 0 && onWindowsDrive(line.slice(tab + 1).trim(), driveRoot))) found.add(name)
  }
  return asked.filter((b) => b && found.has(b))
}

/** The target key (targetKey) of what `project:target` answered: a WSL 1 distro's folder runs locally. */
export function projectTargetKey(t: ProjectTarget): string {
  if (t.kind === 'docker') return `docker:${t.container}`
  return t.kind === 'wsl' && t.version === 2 ? targetKey({ kind: 'wsl', distro: t.distro }) : 'local'
}

/** Where an agent is missing, for "`claude` isn't …" hints: `on your PATH`, `installed in the WSL distro Ubuntu`, or a container. */
export function installPlace(t: ProjectTarget | null | undefined): string {
  if (t?.kind === 'docker') return `installed in the container ${t.container}`
  return t?.kind === 'wsl' && t.version === 2 ? `installed in the WSL distro ${t.distro}` : 'on your PATH'
}

const LONG_DRIVE = /^[\\/]{2}\?[\\/](?=[A-Za-z]:)/

/**
 * One spelling of a host path for comparing: `/` and `\` alike, no trailing separator, a Windows drive or UNC path
 * in one case, and the heads of one distro's UNC paths (`\\wsl$`, `\\wsl.localhost`, `\\?\UNC\…`) as one. A Linux
 * path (the distro's part of a UNC path too) keeps its case: it is case-sensitive there.
 */
function canonicalPath(p: string, opts: PathOptions): string {
  const w = isWslPath(p, opts)
  if (w) return `//wsl/${w.distro.toLowerCase()}${w.path === '/' ? '' : w.path}`
  const s = p.replace(LONG_DRIVE, '')
  const unc = /^[\\/]{2}[^\\/]/.test(s)
  const one = (unc ? '/' : '') + s.replace(/[\\/]+/g, '/')
  // the root of a drive or of the file system keeps its separator
  const trimmed = /^([A-Za-z]:)?\/$/.test(one) ? one : one.replace(/\/+$/, '')
  return unc || /^[A-Za-z]:/.test(trimmed) ? trimmed.toLowerCase() : trimmed
}

/**
 * Whether two host paths name the same place, however git or the app spelled them: git on Windows prints
 * `C:/Users/…` where the app has `C:\Users\…`, and a project opened as `\\wsl$\…` meets git's `\\wsl.localhost\…`.
 * Two different paths stay different.
 */
export function samePath(a: string, b: string, opts: PathOptions = {}): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return canonicalPath(a, opts) === canonicalPath(b, opts)
}

/**
 * Where work in a worktree starts: the opened project's folder inside it (`sub`), or its top. A worktree holds the
 * whole repository, so a project opened at `repo/packages/app` runs its agents, setup and checks in
 * `<worktree>/packages/app`, never at the worktree's top, where its scripts aren't.
 */
export function inWorktree(wt: { path: string; sub?: string }): string {
  if (!wt.sub) return wt.path
  const sep = wt.path.includes('\\') ? '\\' : '/'
  return `${wt.path.replace(/[\\/]+$/, '')}${sep}${wt.sub.split('/').join(sep)}`
}

/** A local Windows path git printed (`C:/Users/a`) in the app's spelling (`C:\Users\a`); anything else as it is. */
export function windowsSlashes(p: string): string {
  return /^[A-Za-z]:\//.test(p) ? p.replace(/\//g, '\\') : p
}
