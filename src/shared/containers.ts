import type { ContainerState } from './types'

/**
 * A container project's container as Docker sees it right now, and what to say when it can't run anything. Pure:
 * src/main/docker.ts runs `docker inspect`, the renderer reads the reason back to offer Start. A stopped container is
 * never a reason to run the project here instead (Decision 4 of the Docker workspaces spec).
 */

/** The format docker inspect is asked for: `<id> <running>`. */
export const INSPECT_FORMAT = '{{.Id}} {{.State.Running}}'

export interface ContainerStatus {
  state: ContainerState
  /** the container's id now (a recreated container has a new one), when it exists */
  id?: string
  /** Docker's own words when it didn't answer */
  detail?: string
}

/** `docker inspect --type container --format INSPECT_FORMAT <name>`'s exit code and output → the container's state. */
export function parseInspect(code: number, stdout: string, stderr: string): ContainerStatus {
  if (code === 0) {
    const [id, running] = stdout.trim().split(/\s+/)
    if (id && /^[0-9a-f]{12,64}$/.test(id) && (running === 'true' || running === 'false')) return { state: running === 'true' ? 'running' : 'stopped', id }
    return { state: 'unavailable', detail: stdout.trim().split('\n')[0] || 'docker inspect printed nothing' }
  }
  const err = stderr.trim()
  if (/no such (container|object)/i.test(err)) return { state: 'missing' }
  return { state: 'unavailable', detail: err.split('\n')[0] || `docker inspect exited with ${code}` }
}

/** Why nothing ran in a project's container, or null while it runs. The stopped sentence is what containerToStart reads. */
export function containerProblem(container: string, status: ContainerStatus): string | null {
  switch (status.state) {
    case 'running':
      return null
    case 'stopped':
      return `The container "${container}" isn't running, so nothing was started: this project's commands run only in it, never on this computer. Start it and try again.`
    case 'missing':
      return `There's no container named "${container}" (removed or renamed?), so nothing was started: this project's commands run only in it. Create it again under that name, or change the project's container.`
    case 'unavailable':
      return `Docker didn't answer (${status.detail ?? 'no reason given'}), so nothing was started in the container "${container}".`
  }
}

const STOPPED = /The container "([A-Za-z0-9][\w.-]*)" isn't running, so nothing was started/

/** The container an error says is stopped (so a Start button can start it), or null for any other error. */
export function containerToStart(message: string | null | undefined): string | null {
  return (message && STOPPED.exec(message)?.[1]) || null
}

/**
 * A running container the "Run in container" picker offers for a folder: one that bind-mounts the folder or a parent
 * of it. `mounts` is the mapping the setting saves: the folder itself first (a parent's mount mapped down to it), then
 * any bind of a folder inside it. `user` is the container's configured user; absent when it names none, and main
 * then uses the owner of the mounted folder (Decision 6 of the Docker workspaces spec).
 */
export interface ContainerCandidate {
  container: string
  image: string
  mounts: { host: string; inside: string }[]
  user?: string
}

/** `/a/b/` → `/a/b`; the root stays `/` */
const trimmed = (p: string): string => p.replace(/\/+$/, '') || '/'

const under = (p: string, base: string): boolean => p === base || base === '/' || p.startsWith(`${base}/`)

const join = (base: string, rest: string): string => (rest ? `${base === '/' ? '' : base}${rest}` : base)

/**
 * `docker inspect <running ids…>`'s JSON → the containers that bind-mount `folder` (or a parent), in the order given.
 * `aliases` are other spellings of the folder Docker may report (its real path behind a symlink); the mapping keeps
 * `folder`, the path the project was opened at. Volumes, tmpfs and stopped containers are never offered.
 */
export function containerCandidates(inspectJson: string, folder: string, aliases: string[] = []): ContainerCandidate[] {
  let list: unknown
  try {
    list = JSON.parse(inspectJson)
  } catch {
    return []
  }
  if (!Array.isArray(list) || !folder.startsWith('/')) return []
  const target = trimmed(folder)
  const spellings = [...new Set([target, ...aliases.filter((a) => a.startsWith('/')).map(trimmed)])]
  const out: ContainerCandidate[] = []
  for (const c of list as Array<Record<string, any>>) {
    if (!c || c.State?.Running !== true) continue
    const name = String(c.Name ?? '').replace(/^\//, '')
    if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) continue
    const binds = (Array.isArray(c.Mounts) ? c.Mounts : []).filter(
      (m: any) => m?.Type === 'bind' && typeof m.Source === 'string' && m.Source.startsWith('/') && typeof m.Destination === 'string' && m.Destination.startsWith('/')
    ) as Array<{ Source: string; Destination: string }>
    // the deepest bind holding the folder decides where the container sees it
    let best: { spelling: string; source: string; inside: string } | null = null
    for (const m of binds) {
      const source = trimmed(m.Source)
      for (const s of spellings) if (under(s, source) && (!best || source.length > best.source.length)) best = { spelling: s, source, inside: trimmed(m.Destination) }
    }
    if (!best) continue
    const mounts = [{ host: target, inside: join(best.inside, best.spelling.slice(best.source === '/' ? 0 : best.source.length)) }]
    // binds of folders inside this one (node_modules from elsewhere, a nested checkout) keep their own place
    for (const m of binds) {
      const source = trimmed(m.Source)
      const s = spellings.find((sp) => source !== sp && under(source, sp))
      if (!s) continue
      const host = join(target, source.slice(s === '/' ? 0 : s.length))
      if (!mounts.some((x) => x.host === host)) mounts.push({ host, inside: trimmed(m.Destination) })
    }
    const user = typeof c.Config?.User === 'string' ? c.Config.User.trim() : ''
    out.push({ container: name, image: String(c.Config?.Image ?? ''), mounts, ...(user ? { user } : {}) })
  }
  return out
}

/** What the picker gets for a folder: the containers it can choose, or why there are none to choose from. */
export type ContainerChoices =
  | { kind: 'unsupported'; platform: string }
  | { kind: 'no-docker'; error: string }
  | { kind: 'ok'; candidates: ContainerCandidate[] }
