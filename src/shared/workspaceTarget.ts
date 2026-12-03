/**
 * Where a project's processes run: on this machine, in a WSL distro, or (later) in a container. Pure: no fs,
 * no env, no process. src/main/exec.ts is the only place that turns a target into a spawn; everything here
 * is the mapping it needs (paths both ways, the argv for wsl.exe, wsl.exe's list output).
 */

export type WorkspaceTarget =
  | { kind: 'local' }
  | { kind: 'wsl'; distro: string }
  | { kind: 'docker'; container: string; mounts: { host: string; inside: string }[] }

export interface WrapOptions {
  /** the wsl.exe to run (tests point it at a fake); main reads it from SLDEV_WSL_EXE */
  wslExe?: string
}

export interface HostCommand {
  file: string
  args: string[]
  /** where the host process starts; undefined for wsl, whose folder goes in `--cd` */
  cwd: string | undefined
}

const DOCKER = "Docker projects aren't supported yet"

/**
 * The script `bash -lc` runs: it execs its own arguments, so the program gets them exactly as given (no shell
 * parses them) and still starts with the login shell's PATH. `sldev` is only $0, the name in error messages.
 */
export const EXEC_ARGS = 'exec "$@"'

// `\\?\UNC\` is the long-path form Node gives for long paths and some realpath results
const UNC = /^(?:[\\/]{2}\?[\\/]UNC[\\/]|[\\/]{2})(wsl\.localhost|wsl\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/i
const DRIVE = /^([A-Za-z]):(?:[\\/](.*))?$/

/** `\\wsl.localhost\Ubuntu\home\ann` (or `\\wsl$\…`, `\\?\UNC\wsl.localhost\…`, any case, either slash) → its distro and Linux path. */
export function isWslPath(hostPath: string): { distro: string; path: string } | null {
  const m = UNC.exec(hostPath)
  return m ? { distro: m[2], path: linuxPath(m[3] ?? '') } : null
}

/** `a\b/c\` → `/a/b/c`; the root stays `/` */
function linuxPath(rest: string): string {
  const parts = rest.split(/[\\/]+/).filter(Boolean)
  return `/${parts.join('/')}`
}

/** A host path → the same folder or file as the target sees it. Identity for local. */
export function toTarget(target: WorkspaceTarget, hostPath: string): string {
  switch (target.kind) {
    case 'local':
      return hostPath
    case 'docker':
      throw new Error(DOCKER)
    case 'wsl': {
      const unc = isWslPath(hostPath)
      if (unc) {
        if (unc.distro.toLowerCase() !== target.distro.toLowerCase()) throw new Error(`${hostPath} is in the WSL distro ${unc.distro}, not ${target.distro}.`)
        return unc.path
      }
      const drive = DRIVE.exec(hostPath)
      if (drive) return `/mnt/${drive[1].toLowerCase()}${drive[2] ? linuxPath(drive[2]) : ''}`
      // Taken as a Linux path already. On Windows a host path like this means the root of the current drive, so
      // callers must pass absolute host paths (C:\…, \\wsl.localhost\…), never rely on this.
      if (hostPath.startsWith('/')) return hostPath
      throw new Error(`${hostPath} can't be reached from the WSL distro ${target.distro}.`)
    }
  }
}

/** A path inside the target → where the host finds it. Identity for local. */
export function toHost(target: WorkspaceTarget, targetPath: string): string {
  switch (target.kind) {
    case 'local':
      return targetPath
    case 'docker':
      throw new Error(DOCKER)
    case 'wsl': {
      if (!targetPath.startsWith('/')) throw new Error(`${targetPath} isn't an absolute path in the WSL distro ${target.distro}.`)
      const parts = targetPath.split('/').filter(Boolean)
      // drives are mounted lowercase; /mnt/C is an ordinary (case-sensitive) folder
      if (parts[0] === 'mnt' && /^[a-z]$/.test(parts[1] ?? '')) return `${parts[1].toUpperCase()}:\\${parts.slice(2).join('\\')}`
      return `\\\\wsl.localhost\\${target.distro}\\${parts.join('\\')}`
    }
  }
}

/**
 * How the host starts `argv` in the target. Local: exactly the argv and folder the caller gave. WSL:
 * `wsl.exe -d <distro> --cd <dir> --exec bash -lc 'exec "$@"' sldev …argv`. `--exec`, not `--`: after `--`
 * wsl.exe hands the rest to the distro's default shell, which would parse quotes, `$` and globs in a prompt.
 * Elements are never joined, quoted or escaped here.
 */
export function wrapArgv(target: WorkspaceTarget, argv: string[], cwd: string | undefined, opts: WrapOptions = {}): HostCommand {
  if (!argv.length || !argv[0]) throw new Error('Nothing to run')
  switch (target.kind) {
    case 'local':
      return { file: argv[0], args: argv.slice(1), cwd }
    case 'docker':
      throw new Error(DOCKER)
    case 'wsl':
      return { file: wslExe(opts), args: [...wslHead(target, cwd), '--exec', 'bash', '-lc', EXEC_ARGS, 'sldev', ...argv], cwd: undefined }
  }
}

/**
 * A typed command line (runtime, task, setup) for a target: the one place a string is a shell command, as it is
 * for local ones. Null for local: callers keep today's platform shell.
 */
export function shellArgv(target: WorkspaceTarget, command: string, cwd?: string, opts: WrapOptions = {}): string[] | null {
  switch (target.kind) {
    case 'local':
      return null
    case 'docker':
      throw new Error(DOCKER)
    case 'wsl':
      return [wslExe(opts), ...wslHead(target, cwd), '--exec', 'bash', '-lc', command]
  }
}

const wslExe = (opts: WrapOptions): string => opts.wslExe || 'wsl.exe'

/** Without a folder, `--cd ~`: otherwise wsl.exe translates the app's own working directory, wherever it started. */
function wslHead(target: { distro: string }, cwd: string | undefined): string[] {
  return ['-d', target.distro, '--cd', cwd ? toTarget({ kind: 'wsl', distro: target.distro }, cwd) : '~']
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
