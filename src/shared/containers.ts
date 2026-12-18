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
