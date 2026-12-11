import { useEffect, useState } from 'react'
import type { ProjectTarget } from '@shared/types'
import { projectTargetKey } from '@shared/workspaceTarget'

/**
 * Where the open project's processes run, for the hint under its name. Asked once per folder (main warms its
 * distro caches while answering); the renderer only shows it and never builds a command from it.
 */

export type TargetState = { loading: true } | { loading: false; target: ProjectTarget | null; error: string }

const known = new Map<string, Promise<ProjectTarget>>()

export function projectTarget(folder: string): Promise<ProjectTarget> {
  let p = known.get(folder)
  if (!p) {
    p = window.api.project.target(folder)
    // a failure is asked again next time, not remembered
    p.catch(() => known.delete(folder))
    known.set(folder, p)
  }
  return p
}

const keys = new Map<string, string>()

/**
 * The target key (`local`, `wsl:<distro>`) of a folder, for what's kept per target: installed agents, hook info.
 * A folder whose target couldn't be read counts as local, as main's resolver would run it.
 */
export async function targetKeyFor(folder: string): Promise<string> {
  const key = await projectTarget(folder).then(projectTargetKey, () => 'local')
  keys.set(folder, key)
  return key
}

/** The key targetKeyFor last found for a folder, for synchronous callers (failover, a card's menu); undefined until asked. */
export function knownTargetKey(folder: string | undefined): string | undefined {
  return folder ? keys.get(folder) : undefined
}

/**
 * Host paths as `folder`'s agent sees them, for prompts that name a file: in a WSL distro `\\wsl.localhost\…` and
 * `C:\…` become the distro's paths, so an agent there can open them. A folder known to be local gets its paths back
 * exactly as given, with no call to main, so local prompts stay byte for byte what they were. The app itself keeps
 * reading the host paths.
 */
export async function agentPaths(folder: string, hostPaths: string[]): Promise<string[]> {
  if (!hostPaths.length) return hostPaths
  const key = knownTargetKey(folder) ?? (await targetKeyFor(folder))
  if (key === 'local') return hostPaths
  return window.api.project.targetPaths(folder, hostPaths)
}

/** One path through agentPaths. */
export async function agentPath(folder: string, hostPath: string): Promise<string> {
  return (await agentPaths(folder, [hostPath]))[0]
}

export function useProjectTarget(folder: string | null): TargetState {
  const [state, setState] = useState<TargetState>({ loading: true })
  useEffect(() => {
    if (!folder) return setState({ loading: false, target: null, error: '' })
    let live = true
    setState({ loading: true })
    projectTarget(folder).then(
      (target) => live && setState({ loading: false, target, error: '' }),
      (e) => live && setState({ loading: false, target: null, error: String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '') })
    )
    return () => {
      live = false
    }
  }, [folder])
  return state
}

/** The hint's short line (with a command to show as code), its long form (the title), or null for a local project. */
export function targetHint(t: ProjectTarget): { text: string; command?: string; title: string } | null {
  if (t.kind === 'local') return null
  if (t.version === 1) {
    return {
      text: 'WSL 1 distro: runs on Windows. Convert with',
      command: `wsl --set-version ${t.distro} 2`,
      title: `${t.distro} is a WSL 1 distro, so this project's git, terminals and scripts run on Windows, through the network share. sldev runs projects in WSL 2 distros only. Convert it in PowerShell: wsl --set-version ${t.distro} 2`
    }
  }
  const base = `Git, terminals, scripts, tasks and agents run in the WSL distro ${t.distro}.`
  if (t.interop === false) {
    return {
      text: `Runs in WSL · ${t.distro} · interop off: agents can't report back. Set [interop] enabled=true in /etc/wsl.conf, then run`,
      command: 'wsl --shutdown',
      title: `${base} WSL interop is off there, so agents can't run the hooks and sldev tools that report back: missions are followed from their terminal. To turn it on, set [interop] enabled=true in ${t.distro}'s /etc/wsl.conf, run wsl --shutdown, then restart sldev-io.`
    }
  }
  return t.pathNote ? { text: `Runs in WSL · ${t.distro} · PATH not read`, title: `${base} ${t.pathNote}` } : { text: `Runs in WSL · ${t.distro}`, title: base }
}
