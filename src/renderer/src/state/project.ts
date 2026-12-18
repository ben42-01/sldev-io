import { useEffect, useState } from 'react'
import type { ProjectTarget } from '@shared/types'
import { projectTargetKey } from '@shared/workspaceTarget'
import { clearToast, toast } from '../components/Toast'
import type { TargetPlace } from '../lib/terminals'
import { createStore, useStore } from './store'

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
    // the key is recorded for the hint's folder too, so a distro coming up refreshes it (onDistroState)
    // a failure is asked again next time, not remembered
    p.then(
      (t) => keys.set(folder, projectTargetKey(t)),
      () => known.delete(folder)
    )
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

/**
 * WSL distros starting now (lowercase name → name): main says `starting` once a distro's PATH read timed out and
 * missions wait for it, then `ready` or `failed`. `version` bumps when a distro came up, so hints ask again.
 */
const distros = createStore<{ starting: Record<string, string>; version: number }>({ starting: {}, version: 0 })

/** what the toast says while a distro starts; the same text takes it down */
export const waitingText = (distro: string): string => `Waiting for ${distro} to start…`

/**
 * Starts waiting on a distro now, per lowercase name: the toast is for the place someone started a mission from, so
 * a warm-up nobody asked for (restored missions at startup, the agent check) only changes the Launch button.
 */
const shownWaits = new Map<string, number>()

/**
 * Runs `wait` (a mission start or resume that needs `key`'s hook info) with the waiting toast up while its distro
 * is starting. A local key just runs it.
 */
export async function whileShown<T>(key: string, wait: () => Promise<T>): Promise<T> {
  if (!key.startsWith('wsl:')) return wait()
  const d = key.slice(4)
  shownWaits.set(d, (shownWaits.get(d) ?? 0) + 1)
  const starting = distros.get().starting[d]
  if (starting) toast(waitingText(starting), 65_000)
  try {
    return await wait()
  } finally {
    const n = (shownWaits.get(d) ?? 1) - 1
    if (n > 0) shownWaits.set(d, n)
    else {
      shownWaits.delete(d)
      const name = distros.get().starting[d]
      if (name) clearToast(waitingText(name))
    }
  }
}

/** Listens for main's distro states (once, at startup), and asks containers again when the window comes back. */
export function watchDistros(): void {
  window.api.wsl.onDistro(({ distro, state }) => onDistroState(distro, state))
  // a container started or stopped outside the app (a terminal, docker compose) shows in the hint on return
  window.addEventListener('focus', () => refreshContainerTargets())
}

/** Container folders' targets are asked again (whether their container runs changes outside the app). */
export function refreshContainerTargets(): void {
  let any = false
  for (const [folder, k] of keys) {
    if (!k.startsWith('docker:')) continue
    known.delete(folder)
    any = true
  }
  if (any) distros.set((s) => ({ version: s.version + 1 }))
}

/**
 * A folder's "Run in container" setting changed: every folder's target is asked again (a parent's setting covers its
 * subfolders and worktrees), so the hint, agents and hook info follow at once. Open terminals keep where they started,
 * and say so with a Restart button (never restarted without that click).
 */
export async function setProjectContainer(folder: string, container: string | null): Promise<void> {
  const before = await placeOf(folder)
  try {
    await window.api.project.setContainer(folder, container)
  } finally {
    known.clear()
    // the folders asked about before learn their new key (missions' agents and hook info go by it)
    for (const f of [...keys.keys()]) void projectTarget(f).catch(() => undefined)
    distros.set((s) => ({ version: s.version + 1 }))
  }
  const after = await placeOf(folder)
  // loaded here, not at the top: this module stays free of xterm (unit tests import it in node)
  if (before && after && before.key !== after.key) (await import('../lib/terminals')).noteProjectMoved(folder, before, after)
}

/** Where `folder` runs now as a TargetPlace, or null when its target couldn't be read. */
async function placeOf(folder: string): Promise<TargetPlace | null> {
  const t = await projectTarget(folder).catch(() => null)
  return t && { key: projectTargetKey(t), label: targetPlace(t) }
}

/** Where a target runs, as a sentence says it: `on this computer`, `in the container dev`, `in the WSL distro Ubuntu`. */
export function targetPlace(t: ProjectTarget): string {
  if (t.kind === 'docker') return `in the container ${t.container}`
  return t.kind === 'wsl' && t.version === 2 ? `in the WSL distro ${t.distro}` : 'on this computer'
}

/** The Start button next to "isn't running": starts the container by name, then the hints ask again. */
export async function startProjectContainer(container: string): Promise<void> {
  try {
    await window.api.docker.startByName(container)
  } finally {
    refreshContainerTargets()
  }
}

/** One distro state from main: the wait is shown while it lasts; a distro that came up drops its folders' cached targets. */
export function onDistroState(distro: string, state: 'starting' | 'ready' | 'failed'): void {
  const key = distro.toLowerCase()
  if (state === 'starting') {
    distros.set((s) => ({ starting: { ...s.starting, [key]: distro } }))
    // up for as long as the wait can last, and only while a start waits; the refusal itself is shown where it was started
    if (shownWaits.get(key)) toast(waitingText(distro), 65_000)
    return
  }
  distros.set((s) => {
    const { [key]: _gone, ...starting } = s.starting
    return { starting }
  })
  clearToast(waitingText(distro))
  if (state !== 'ready') return
  // the hint said the PATH wasn't read: ask again for this distro's folders
  for (const [folder, k] of keys) if (k === `wsl:${key}`) known.delete(folder)
  distros.set((s) => ({ version: s.version + 1 }))
}

/** The distro `folder` runs in while it is starting (missions there wait for it), else null. */
export function distroStarting(folder: string | null | undefined): string | null {
  const key = knownTargetKey(folder ?? undefined)
  return key?.startsWith('wsl:') ? (distros.get().starting[key.slice(4)] ?? null) : null
}

/** distroStarting, as a hook: what the New mission form's Launch button says while it waits. */
export function useDistroStarting(folder: string | null | undefined): string | null {
  useStore(distros, (s) => s.starting)
  return distroStarting(folder)
}

export function useProjectTarget(folder: string | null): TargetState {
  const [state, setState] = useState<TargetState>({ loading: true })
  const version = useStore(distros, (s) => s.version)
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
  }, [folder, version])
  return state
}

/**
 * The hint's short line (with a command to show as code), its long form (the title), the container a Start button
 * starts, or null for a local project.
 */
export function targetHint(t: ProjectTarget): { text: string; command?: string; title: string; start?: string } | null {
  if (t.kind === 'local') return null
  if (t.kind === 'docker') {
    const base = `Terminals, scripts, tasks, checks and agents run in the container ${t.container}; git, gh and the files stay on this computer.`
    if (t.running) return { text: `Runs in container · ${t.container}`, title: base }
    const text =
      t.state === 'stopped'
        ? `Container ${t.container} isn't running: nothing of this project runs until it's started`
        : t.state === 'missing'
          ? `No container named ${t.container}: nothing of this project runs until there is one`
          : `Docker didn't answer: nothing runs in ${t.container}`
    return { text, title: `${base} ${t.problem ?? ''}`.trim(), ...(t.state === 'stopped' ? { start: t.container } : {}) }
  }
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
  return t.pathNote ? { text: `Runs in WSL · ${t.distro} · may still be starting (PATH not read)`, title: `${base} ${t.pathNote}` } : { text: `Runs in WSL · ${t.distro}`, title: base }
}
