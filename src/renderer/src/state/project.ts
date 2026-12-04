import { useEffect, useState } from 'react'
import type { ProjectTarget } from '@shared/types'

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
  const base = `Git, terminals, scripts and tasks run in the WSL distro ${t.distro}.`
  return t.pathNote ? { text: `Runs in WSL · ${t.distro} · PATH not read`, title: `${base} ${t.pathNote}` } : { text: `Runs in WSL · ${t.distro}`, title: base }
}
