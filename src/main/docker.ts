import { homedir } from 'os'
import { realpath, stat } from 'fs/promises'
import type { ContainerProjectTarget, ContainerSetting, DockerAction, DockerContainer, DockerList } from '@shared/types'
import { containerCandidates, containerProblem, INSPECT_FORMAT, parseInspect, type ContainerCandidate, type ContainerChoices, type ContainerStatus } from '@shared/containers'
import type { WorkspaceTarget } from '@shared/workspaceTarget'
import { whichAsync } from './editors'
import * as proc from './exec'
import { keepGitFileRelative, run } from './git'

const ID = /^[0-9a-f]{6,64}$/

function labels(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of raw.split(',')) {
    const i = pair.indexOf('=')
    if (i > 0) out[pair.slice(0, i)] = pair.slice(i + 1)
  }
  return out
}

/** Parse `docker ps --format '{{json .}}'`, one JSON object per line. */
export function parseContainers(stdout: string): DockerContainer[] {
  const list: DockerContainer[] = []
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    try {
      const c = JSON.parse(line) as Record<string, string>
      const l = labels(c.Labels ?? '')
      const ports = c.Ports ?? ''
      list.push({
        id: c.ID,
        name: (c.Names ?? '').split(',')[0],
        image: c.Image,
        state: c.State,
        status: c.Status,
        ports,
        hostPorts: [...new Set([...ports.matchAll(/:(\d+)->/g)].map((m) => Number(m[1])))],
        project: l['com.docker.compose.project'] || undefined,
        service: l['com.docker.compose.service'] || undefined
      })
    } catch {
      // skip lines that aren't JSON (warnings)
    }
  }
  return list
}

export async function listContainers(): Promise<DockerList> {
  if (!(await whichAsync('docker'))) return { available: false, error: 'Docker is not installed.', containers: [] }
  const r = await run('docker', ['ps', '-a', '--format', '{{json .}}'], homedir(), 15000)
  if (r.code !== 0) return { available: false, error: r.stderr.trim().split('\n')[0] || 'Could not reach the Docker daemon.', containers: [] }
  return { available: true, containers: parseContainers(r.stdout) }
}

export async function containerAction(id: string, action: DockerAction): Promise<void> {
  if (!ID.test(id) || !['start', 'stop', 'restart', 'rm'].includes(action)) throw new Error('Invalid container action')
  const r = await run('docker', [action, id], homedir(), 60000)
  if (r.code !== 0) throw new Error(r.stderr.trim() || `docker ${action} failed`)
}

// the same rule as a target's container name (src/shared/workspaceTarget.ts): never starting with `-`
const NAME = /^[A-Za-z0-9][\w.-]*$/

/**
 * A container by name, as Docker sees it now: running, stopped, gone or Docker not answering. Asked on every use
 * (a container recreated under the same name has a new id), on this computer: docker is never run in a container.
 */
export async function containerState(name: string): Promise<ContainerStatus> {
  if (!NAME.test(name)) return { state: 'missing' }
  const r = await run('docker', ['inspect', '--type', 'container', '--format', INSPECT_FORMAT, name], homedir(), 15000)
  return parseInspect(r.code, r.stdout, r.stderr)
}

/**
 * The target that runs `cwd`'s project (terminals, typed commands, setup, checks), once it can: a container project's
 * container must be running, or this rejects with the reason (Start it), never falling back to this computer.
 * Local and WSL folders get their target as before.
 */
export async function readyTarget(cwd: string | undefined): Promise<WorkspaceTarget> {
  const target = proc.targetFor(cwd, 'run')
  if (target.kind !== 'docker') return target
  const problem = containerProblem(target.container, await containerState(target.container))
  if (problem) throw new Error(problem)
  // a host `git worktree repair`/`move` may have made an in-repo worktree's .git absolute again, which the container's
  // git can't follow: put it back before a terminal, mission or check starts there (nothing to do anywhere else)
  await keepGitFileRelative(cwd).catch(() => false)
  return target
}

/** project:target for a container project: its container, and whether it runs now (with the reason when not). */
export async function containerProjectTarget(container: string): Promise<ContainerProjectTarget> {
  const status = await containerState(container)
  const problem = containerProblem(container, status)
  return { kind: 'docker', container, running: status.state === 'running', state: status.state, ...(problem ? { problem } : {}) }
}

/** Starts a project's container by name (the Start button next to "isn't running"). */
export async function startContainer(name: string): Promise<void> {
  const status = await containerState(name)
  if (status.state === 'running') return
  if (!status.id) throw new Error(containerProblem(name, status) ?? `Couldn't find the container "${name}".`)
  await containerAction(status.id, 'start')
}

/**
 * The running containers that bind-mount `folder` (or a parent of it), for the "Run in container" picker, with the
 * mapping and the user filled in: the container's own user, else the owner (uid:gid) of the folder on this computer,
 * so files written in the mount stay the host user's. Docker projects run on Linux only (Decision 7).
 */
export async function containersForFolder(folder: string, platform: NodeJS.Platform = process.platform): Promise<ContainerChoices> {
  if (platform !== 'linux') return { kind: 'unsupported', platform }
  if (!folder.startsWith('/')) return { kind: 'ok', candidates: [] }
  if (!(await whichAsync('docker'))) return { kind: 'no-docker', error: 'Docker is not installed.' }
  const ps = await run('docker', ['ps', '-q', '--no-trunc'], homedir(), 15000)
  if (ps.code !== 0) return { kind: 'no-docker', error: ps.stderr.trim().split('\n')[0] || 'Could not reach the Docker daemon.' }
  const ids = ps.stdout.split(/\s+/).filter((id) => ID.test(id))
  if (!ids.length) return { kind: 'ok', candidates: [] }
  const r = await run('docker', ['inspect', '--type', 'container', ...ids], homedir(), 15000)
  // a container that stopped between ps and inspect makes inspect fail for it but still print the others
  if (r.code !== 0 && !r.stdout.trim()) return { kind: 'no-docker', error: r.stderr.trim().split('\n')[0] || 'docker inspect failed.' }
  const real = await realpath(folder).catch(() => folder)
  const found = containerCandidates(r.stdout, folder, [real])
  const owner = found.some((c) => !c.user) ? await stat(folder).then((s) => `${s.uid}:${s.gid}`, () => undefined) : undefined
  return { kind: 'ok', candidates: found.map((c) => (c.user || !owner ? c : { ...c, user: owner })) }
}

/** The setting a picked candidate saves: looked up again now, so only a running container that mounts the folder is saved. */
export async function containerSettingFrom(folder: string, container: string): Promise<ContainerSetting> {
  const choices = await containersForFolder(folder)
  if (choices.kind === 'unsupported') throw new Error('Docker projects run on Linux only.')
  if (choices.kind === 'no-docker') throw new Error(choices.error)
  const c: ContainerCandidate | undefined = choices.candidates.find((x) => x.container === container)
  if (!c) throw new Error(`The container "${container}" isn't running or doesn't mount ${folder}.`)
  return { kind: 'docker', container: c.container, mounts: c.mounts, ...(c.user ? { user: c.user } : {}) }
}
