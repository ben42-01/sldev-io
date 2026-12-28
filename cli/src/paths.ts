import { createHash } from 'crypto'
import { lstatSync, mkdirSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { posix, win32 } from 'path'

const pathFor = (platform: NodeJS.Platform): typeof posix => (platform === 'win32' ? win32 : posix)

/** The per-user config folder of `name`: XDG on Linux, Application Support on macOS, %APPDATA% on Windows. */
function userFolder(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  const { join } = pathFor(platform)
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', name)
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), name)
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), name)
}

/**
 * The CLI's own folder: its config (config.json), user mission kinds, the context index and its runtime
 * files (socket, hook relay, MCP script and endpoint). The CLI and the app share code, not state, so this is
 * never the app's folder. `SLDEV_DATA_DIR` overrides it.
 */
export function dataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  return env.SLDEV_DATA_DIR || userFolder('sldev', env, platform, home)
}

/**
 * The sldev-io app's data folder (Electron's userData). The CLI only ever reads it, and only in
 * `sldev clean --orphans`, so it never removes a worktree the app's missions, runs or automations use.
 * `SLDEV_APP_DATA_DIR` overrides it.
 */
export function appDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  return env.SLDEV_APP_DATA_DIR || userFolder('sldev-io', env, platform, home)
}

/**
 * Where sldev 0.4 and older kept their runtime files: a `cli` folder in the app's data folder (or in
 * `SLDEV_DATA_DIR`, which meant the app's folder then). Only looked at to find a daemon left running there.
 */
export function legacyRuntimeDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  return pathFor(platform).join(env.SLDEV_DATA_DIR || userFolder('sldev-io', env, platform, home), 'cli')
}

/**
 * Unix sockets have a short path limit (104 bytes on macOS); a long data folder gets its socket in a folder of its
 * own in the temp folder. Other users can write to that one, so use `readySocketPath` before listening or connecting.
 */
export function socketPath(dir = dataDir(), platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `\\\\.\\pipe\\sldev-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`
  const p = posix.join(dir, 'daemon.sock')
  return p.length < 100 ? p : posix.join(tmpdir(), `sldev-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`, 'daemon.sock')
}

/**
 * socketPath, safe to use: a socket folder in the temp folder is created owner-only, and one that is already there
 * must be a real folder (no link), this user's, and closed to everyone else. Its name is predictable, so without
 * this another user could put a socket of theirs there and be sent the prompts.
 */
export function readySocketPath(dir = dataDir()): string {
  const socket = socketPath(dir)
  if (process.platform === 'win32' || socket === posix.join(dir, 'daemon.sock')) return socket
  const folder = posix.dirname(socket)
  try {
    mkdirSync(folder, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const s = lstatSync(folder)
  if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) {
    throw new Error(`${folder} isn't a private folder of yours, so sldev won't use it for its socket. Remove it, or set SLDEV_DATA_DIR to a shorter path`)
  }
  return socket
}
