import * as childProcess from 'child_process'
import type { ChildProcess, ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'child_process'
import * as pty from 'node-pty'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute } from 'path'
import type { PtyCreateOptions } from '@shared/types'
import type { ContainerSetting } from '@shared/types'
import { containerSettingFor, resolveByPurpose, shellArgv, targetForPath, toHost, toTarget, wrapArgv, WSL_PATH_VAR, type HostCommand, type PathOptions, type TargetPurpose, type WorkspaceTarget, type WrapOptions } from '@shared/workspaceTarget'
import { resolveLaunch, windowsShellLaunch, type Launch, type LaunchFs } from './launch'

/**
 * The one module in src/main that starts processes: child_process and node-pty are imported here and nowhere
 * else (test/exec.test.ts checks). Each call says which target the process belongs to; a local target takes
 * exactly the code path the app had before targets existed. No electron import: the CLI bundles this.
 */

export type { TargetPurpose, WorkspaceTarget } from '@shared/workspaceTarget'
export type IPty = pty.IPty

const LOCAL: WorkspaceTarget = { kind: 'local' }

export type Resolver = (cwd: string | undefined, purpose: TargetPurpose) => WorkspaceTarget
const localResolver: Resolver = () => LOCAL
let resolver: Resolver = localResolver

/** Which target a folder belongs to. The CLI never sets a resolver, so it stays local. */
export function setTargetResolver(fn: Resolver | null): void {
  resolver = fn ?? localResolver
}

export function targetFor(cwd: string | undefined, purpose: TargetPurpose): WorkspaceTarget {
  return resolver(cwd, purpose)
}

/** WSL can run here: on Windows, or on Linux/macOS only with the test switch SLDEV_WSL_ON_LINUX=1. */
export function wslAvailable(): boolean {
  return process.platform === 'win32' || process.env.SLDEV_WSL_ON_LINUX === '1'
}

/**
 * The test host root (SLDEV_E2E_WSL_ROOT) under the Linux switch only: `<root>/<distro>/…` stands for
 * `\\wsl.localhost\<distro>\…`. On Windows, and without the switch, real UNC handling alone. For a WSL target, also
 * the distro's drive mount root once the PATH read found one (until then `/mnt/`, the default).
 */
export function pathOptions(target?: WorkspaceTarget): PathOptions {
  const driveRoot = target?.kind === 'wsl' ? driveRoots.get(target.distro.toLowerCase()) : undefined
  const root = driveRoot ? { driveRoot } : {}
  if (process.platform === 'win32' || process.env.SLDEV_WSL_ON_LINUX !== '1') return root
  const testRoot = process.env.SLDEV_E2E_WSL_ROOT
  return testRoot && isAbsolute(testRoot) ? { testRoot, ...root } : root
}

/** each distro's drive mount root (`/mnt/`, `/`…) as its PATH read found it (src/main/wsl.ts) */
const driveRoots = new Map<string, string>()

export function setDistroDriveRoot(distro: string, root: string | null): void {
  if (root) driveRoots.set(distro.toLowerCase(), root)
  else driveRoots.delete(distro.toLowerCase())
}

/**
 * wsl.exe, or the stand-in SLDEV_WSL_EXE names. Off the WSL path entirely outside Windows unless a test also sets
 * SLDEV_WSL_ON_LINUX=1, so a stray variable can't send a Linux user's commands anywhere.
 */
function wslOptions(target?: WorkspaceTarget): WrapOptions & { wslExe: string } {
  const exe = process.env.SLDEV_WSL_EXE
  if (process.platform === 'win32') return { wslExe: exe && isAbsolute(exe) ? exe : 'wsl.exe', ...pathOptions(target) }
  if (process.env.SLDEV_WSL_ON_LINUX !== '1') throw new Error(`WSL projects need Windows; this is ${process.platform}.`)
  if (!exe || !isAbsolute(exe)) throw new Error('SLDEV_WSL_ON_LINUX needs SLDEV_WSL_EXE: the absolute path of a wsl.exe stand-in.')
  return { wslExe: exe, ...pathOptions(target) }
}

/** The wsl.exe to run for distro-wide calls (`-l -v`); throws where WSL can't run. */
export function wslExe(): string {
  return wslOptions().wslExe
}

/** A host path as the target sees it (toTarget with the test root). */
export function targetPath(target: WorkspaceTarget, hostPath: string): string {
  return toTarget(target, hostPath, pathOptions(target))
}

/**
 * A path the target printed → the host's (toHost with the test root). A relative path is left as it is. `like`: a
 * host path whose UNC form (`\\wsl$\…`) the result keeps, usually the folder the command ran in.
 */
export function hostPath(target: WorkspaceTarget, p: string, like?: string): string {
  return target.kind === 'local' || !p.startsWith('/') ? p : toHost(target, p, { ...pathOptions(target), like })
}

/**
 * The resolver the app sets: a folder in a WSL distro runs there (a WSL 1 distro stays local), anything else is
 * local. Without Windows or the test switch every folder is local, so a stray UNC-looking string never throws.
 */
export function pathResolver(versions: () => ReadonlyMap<string, 1 | 2> | undefined): Resolver {
  // both purposes alike: a distro's git and gh are the distro's
  return (cwd) => targetForPath(cwd, { wsl: wslAvailable(), versions: versions(), ...pathOptions() })
}

/**
 * The resolver the app sets on Linux: a folder with a container setting (the projectTargets store, read on every call
 * so a change applies at once) runs the project in the container and the app's own work here; every other folder is
 * `byPath`'s, both purposes alike. Off Linux settings are ignored: Docker projects run on Linux only.
 */
export function containerResolver(settings: () => Readonly<Record<string, ContainerSetting>>, byPath: Resolver, platform: NodeJS.Platform = process.platform): Resolver {
  if (platform !== 'linux') {
    containerSettings = null
    return byPath
  }
  containerSettings = settings
  return (cwd, purpose) => resolveByPurpose(cwd, purpose, settings(), (p) => byPath(p, purpose))
}

/** the settings the container resolver reads (null off Linux, or before one is set: no folder is a container's) */
let containerSettings: (() => Readonly<Record<string, ContainerSetting>>) | null = null

/**
 * The project folder whose container setting covers `cwd` (itself, a parent, or for a worktree in
 * `<repo>/.sldev/worktrees` the main checkout's folder), or null when it runs no container. Its `.sldev` is where a
 * container project keeps what the container must reach (the hook mailbox).
 */
export function containerFolder(cwd: string | undefined): string | null {
  return containerSettings ? (containerSettingFor(cwd, containerSettings())?.folder ?? null) : null
}

/** Every folder with a container setting (none off Linux). */
export function containerFolders(): string[] {
  if (!containerSettings) return []
  return Object.entries(containerSettings())
    .filter(([key, s]) => s?.kind === 'docker' && key.startsWith('/'))
    .map(([key]) => key.replace(/\/+$/, '') || '/')
}

/** each distro's PATH as its interactive login shell has it (src/main/wsl.ts reads it once); passed to non-interactive spawns */
const distroPaths = new Map<string, string>()

export function setDistroPath(distro: string, path: string | null): void {
  if (path) distroPaths.set(distro.toLowerCase(), path)
  else distroPaths.delete(distro.toLowerCase())
}

/** The host-side program, arguments and folder for an argv in a target, given the env the spawn will have. */
function hostCommand(target: WorkspaceTarget, argv: string[], cwd: string | undefined, env: NodeJS.ProcessEnv | undefined): HostCommand {
  return target.kind === 'local' ? wrapArgv(target, argv, cwd) : wrapArgv(target, argv, cwd, wrapOptions(target, env))
}

/**
 * What wrapArgv/shellArgv need for a non-local target: wsl.exe and the path options for WSL; for docker the names of
 * the variables the spawn adds (`-e NAME`, values from the env the docker CLI is spawned with) and the test's docker.
 */
function wrapOptions(target: WorkspaceTarget, env: NodeJS.ProcessEnv | undefined, tty = false): WrapOptions {
  if (target.kind !== 'docker') return wslOptions(target)
  // a name with `=` (Windows' hidden `=C:` entries) would read as NAME=value on docker's command line
  return { env: addedNames(env).filter((k) => !k.includes('=')), tty }
}

/** Host variables that must not replace the distro's own (WSL builds its PATH itself), or that only mean something on Windows. */
const HOST_ONLY = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'WSLENV'])

/**
 * The env for a process started through wsl.exe. wsl.exe passes only the variables WSLENV names into the distro, so
 * every variable the caller set on top of the app's own environment (GIT_TERMINAL_PROMPT, CI, a mission's hook
 * port…) is added to WSLENV with `/u` (Windows → Linux only), next to whatever WSLENV already lists. Values go
 * across as they are: translating host paths in them (`/p`) is for whoever sets them. Undefined stays undefined.
 */
export function wslEnv<T extends NodeJS.ProcessEnv>(env: T | undefined): T | undefined {
  if (!env) return env
  const listed = (env.WSLENV ?? process.env.WSLENV ?? '').split(':').filter(Boolean)
  const names = new Set(listed.map((e) => e.split('/')[0].toUpperCase()))
  const added = addedNames(env).filter((k) => !names.has(k.toUpperCase()))
  if (!added.length) return env
  return { ...env, WSLENV: [...listed, ...added.map((k) => `${k}/u`)].join(':') }
}

/**
 * The variables a spawn sets on top of the app's own environment (GIT_TERMINAL_PROMPT, CI, a mission's hook token…),
 * without the host-only ones. They're what has to cross into a target that doesn't inherit the host's environment:
 * WSLENV lists them for a distro, `docker exec -e NAME` for a container (no value on the command line: docker reads it
 * from the env it's spawned with).
 */
export function addedNames(env: NodeJS.ProcessEnv | undefined): string[] {
  if (!env) return []
  return Object.keys(env).filter((k) => env[k] !== undefined && env[k] !== process.env[k] && !HOST_ONLY.has(k.toUpperCase()))
}

/** The env for a spawn in `target`: as given locally; in WSL with the distro's PATH (when read) and WSLENV naming what crosses. */
function targetEnv<T extends NodeJS.ProcessEnv>(target: WorkspaceTarget, env: T | undefined): T | undefined {
  if (target.kind !== 'wsl') return env
  const path = distroPaths.get(target.distro.toLowerCase())
  return wslEnv(path ? ({ ...(env ?? process.env), [WSL_PATH_VAR]: path } as unknown as T) : env)
}

/** Drops undefined options, so Node's own defaults apply exactly as when a caller left them out. */
function defined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

export interface ExecOptions {
  timeout?: number
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
}

export type ExecError = Error & { code?: string | number; killed?: boolean }

export interface ExecOutput {
  /** the exit code; 1 for a program that couldn't start, was killed or overflowed */
  code: number
  stdout: string
  stderr: string
  /** killed: by the timeout, or after too much output */
  killed: boolean
  /** more output than maxBuffer (what came so far is in stdout) */
  overflow: boolean
  /** execFile's own error, for callers that tell its kinds apart */
  error: ExecError | null
}

/** A program and its arguments, run to the end with its output buffered (execFile, no shell). */
export function exec(target: WorkspaceTarget, argv: string[], cwd: string | undefined, opts: ExecOptions = {}): Promise<ExecOutput> {
  let cmd: HostCommand
  try {
    cmd = hostCommand(target, argv, cwd, opts.env)
  } catch (e) {
    return Promise.reject(e)
  }
  return new Promise((resolve) => {
    // windowsHide: from a process without a console (the CLI daemon, the app) every call would otherwise flash a
    // console window of its own on Windows
    const options = defined({ cwd: cmd.cwd, timeout: opts.timeout, maxBuffer: opts.maxBuffer, windowsHide: true, env: targetEnv(target, opts.env) })
    childProcess.execFile(cmd.file, cmd.args, options, (err, stdout, stderr) => {
      const e = err as ExecError | null
      resolve({
        code: e ? (typeof e.code === 'number' ? e.code : 1) : 0,
        stdout,
        stderr,
        killed: !!e?.killed,
        overflow: e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        error: e
      })
    })
  })
}

/** A program whose output is read as it comes (progress, counting). Throws when the target can't run here. */
export function spawnProcess(target: WorkspaceTarget, argv: string[], cwd: string | undefined, opts: Omit<SpawnOptionsWithoutStdio, 'cwd'> = {}): ChildProcessWithoutNullStreams {
  const cmd = hostCommand(target, argv, cwd, opts.env)
  return childProcess.spawn(cmd.file, cmd.args, defined({ ...opts, cwd: cmd.cwd, env: targetEnv(target, opts.env) }))
}

export interface ShellOptions {
  timeout?: number
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
}

/** A typed command line run to the end: the platform shell locally, `bash -lc` in WSL, `sh -lc` in a container. */
export function execShell(target: WorkspaceTarget, command: string, cwd: string, opts: ShellOptions = {}): Promise<{ error: ExecError | null; stdout: string; stderr: string }> {
  let wsl: string[] | null
  try {
    wsl = target.kind === 'local' ? null : shellArgv(target, command, cwd, wrapOptions(target, opts.env))
  } catch (e) {
    return Promise.reject(e)
  }
  return new Promise((resolve) => {
    const done = (error: childProcess.ExecException | null, stdout: string, stderr: string): void => resolve({ error, stdout, stderr })
    const options = defined({ timeout: opts.timeout, maxBuffer: opts.maxBuffer, windowsHide: true, env: targetEnv(target, opts.env) })
    if (!wsl) childProcess.exec(command, { cwd, ...options }, done)
    else childProcess.execFile(wsl[0], wsl.slice(1), options, done)
  })
}

/**
 * A typed command line whose output is read as it comes. `detached` gives it its own process group on Unix, so a
 * timeout can kill what the shell started too.
 */
export function spawnShell(target: WorkspaceTarget, command: string, cwd: string, opts: { env?: NodeJS.ProcessEnv; detached?: boolean } = {}): ChildProcessWithoutNullStreams {
  const wsl = target.kind === 'local' ? null : shellArgv(target, command, cwd, wrapOptions(target, opts.env))
  if (!wsl) return childProcess.spawn(command, defined({ cwd, shell: true, detached: opts.detached, env: opts.env, windowsHide: true }))
  return childProcess.spawn(wsl[0], wsl.slice(1), defined({ detached: opts.detached, env: targetEnv(target, opts.env), windowsHide: true }))
}

/**
 * A GUI program (an editor) started and left to run on its own. A .cmd/.bat shim on Windows needs a shell; then
 * windowsHide hides only that cmd.exe, never the editor it starts.
 */
export function spawnDetached(argv: string[]): void {
  const [file, ...args] = argv
  const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)
  const child = childProcess.spawn(file, args, { detached: true, stdio: 'ignore', shell: viaShell, windowsHide: viaShell })
  child.on('error', () => {})
  child.unref()
}

/**
 * Runs a login shell once and returns what it printed, or null when it failed or didn't finish in time (then its
 * whole process group is killed: a profile can start things of its own).
 */
export function loginShellOutput(shell: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const child = childProcess.spawn(shell, args, { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    let out = ''
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // already gone
      }
      resolve(null)
    }, timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

/**
 * Replaces child_process.fork on the module object node-pty reads at call time (pty.ts's hideForkedWindows). Only
 * the wrap is handed out, never the module, so nothing else can start a process past the guard.
 */
export function patchFork(wrap: (fork: ForkFn) => ForkFn): void {
  const cp = (childProcess as { default?: typeof childProcess }).default ?? childProcess
  cp.fork = wrap(cp.fork)
}
export type ForkFn = typeof childProcess.fork
export type { ChildProcess }

let shellOverride: string | null = null

export function setShellOverride(shell: string | null): void {
  shellOverride = shell?.trim() || null
}

export function defaultShell(platform: NodeJS.Platform = process.platform): { shell: string; args: string[] } {
  if (shellOverride) return { shell: shellOverride, args: platform === 'win32' ? [] : ['-l'] }
  if (platform === 'win32') {
    return { shell: process.env.COMSPEC?.toLowerCase().includes('pwsh') ? 'pwsh.exe' : 'powershell.exe', args: [] }
  }
  const shell = process.env.SHELL || (existsSync('/bin/zsh') && process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  // Login shell so PATH from ~/.profile, ~/.zprofile etc. is present (important when launched from a GUI).
  return { shell, args: ['-l'] }
}

/** The machine ptyLaunch describes; tests swap it to describe Windows. */
export interface LaunchSystem {
  platform?: NodeJS.Platform
  fs?: LaunchFs
}

/** A container's interactive shell: docker exec sets no SHELL, and a slim image may have no bash. */
const DOCKER_SHELL = 'exec "${SHELL:-$(command -v bash || echo sh)}" -l'

export interface PtyLaunch extends Launch {
  cwd: string
  /** set for a WSL target (the env with WSLENV naming what crosses into the distro) and a docker one; spawn with it */
  env?: Record<string, string>
}

/**
 * What node-pty spawns for a terminal: a shell, a typed command line or an argv. Locally that's the shell, the
 * agent's own program (resolveLaunch: .exe/.cmd handling) and the folder (home when it's gone). In WSL it's
 * wsl.exe with the argv after `--exec`, so only wsl.exe itself is looked up, and the folder goes in `--cd`. In a
 * container it's `docker exec -it` with the variables the terminal adds named in `-e`, the folder in `-w`.
 */
export function ptyLaunch(target: WorkspaceTarget, opts: PtyCreateOptions, env: Record<string, string>, sys: LaunchSystem = {}): PtyLaunch {
  const platform = sys.platform ?? process.platform
  if (target.kind !== 'local') {
    const wslOpts = wrapOptions(target, env, true)
    let argv: string[]
    // A mission's agent starts only once the distro's PATH was read (the renderer waits for its hook info, which
    // reads it): without it the first `claude` on bash -lc's PATH can be the Windows one under the drive root.
    if (target.kind === 'wsl' && Array.isArray(opts.command) && opts.env?.SLDEV_MISSION_ID && !distroPaths.has(target.distro.toLowerCase())) {
      throw new Error(`${target.distro}'s PATH isn't read yet (the distro may still be starting), so the agent wasn't started there. Try again in a moment.`)
    }
    if (Array.isArray(opts.command)) {
      const w = wrapArgv(target, opts.command, opts.cwd, wslOpts)
      argv = [w.file, ...w.args]
    } else {
      // no command: the distro user's own shell, as a login shell
      argv = shellArgv(target, opts.command || (target.kind === 'docker' ? DOCKER_SHELL : 'exec "${SHELL:-bash}" -l'), opts.cwd, wslOpts)!
    }
    // an interactive shell builds its own PATH from .bashrc; a command gets the distro's PATH read at the start
    return { ...resolveLaunch(argv, env, platform, sys.fs), cwd: homedir(), env: opts.command || target.kind === 'docker' ? targetEnv(target, env) : wslEnv(env) }
  }
  const def = defaultShell(platform)
  let file = opts.shell ?? def.shell
  let args: string[] | string = opts.args ?? (opts.shell ? [] : def.args)
  if (Array.isArray(opts.command)) {
    // each argument reaches the program as-is: no shell parses the prompt
    ;({ file, args } = resolveLaunch(opts.command, env, platform, sys.fs))
  } else if (opts.command) {
    if (platform === 'win32') {
      // a .ps1 runs in the same PowerShell the terminals use
      const ps = /(^|[\\/])(pwsh|powershell)(\.exe)?$/i.test(def.shell) ? def.shell : undefined
      ;({ file, args } = windowsShellLaunch(opts.command, env, ps, sys.fs))
    } else {
      // env already comes from the resolved login shell (see shellEnv.ts), so no -l needed
      args = ['-c', opts.command]
    }
  }
  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir()
  return { file, args, cwd }
}

export function ptySpawn(file: string, args: string[] | string, opts: pty.IPtyForkOptions): IPty {
  return pty.spawn(file, args, opts)
}
