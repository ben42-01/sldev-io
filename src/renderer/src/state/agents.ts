import { useEffect, useState } from 'react'
import { allAgents, findAgent, installedBin, setInstalledBins, type AgentDef } from '../lib/agents'
import { createStore, useStore } from './store'
import { workspace } from './workspace'
import { installPlace } from '@shared/workspaceTarget'
import { knownTargetKey, projectTarget, targetKeyFor } from './project'

/**
 * bins found per target key (`local`: this computer's PATH; `wsl:<distro>`: a WSL project's distro); a key is
 * missing until its first check. `failed`: why the last check of a key failed (a distro that won't start).
 */
const installed = createStore<{ bins: Record<string, string[]>; failed: Record<string, string> }>({ bins: {}, failed: {} })

const allBins = (): string[] => allAgents(workspace.get().customAgents).flatMap((a) => [a.bin, ...(a.aliases ?? [])])

const reason = (e: unknown): string => String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')

/**
 * Checks which agents are installed: on this computer, or (with a folder) where that folder's processes run. A
 * failure is kept for the forms to show (useAgentCheckError) and rejects.
 */
export async function refreshInstalledAgents(folder?: string): Promise<string> {
  const key = folder ? await targetKeyFor(folder) : 'local'
  try {
    const found = await window.api.agents.installed(allBins(), key === 'local' ? undefined : folder)
    setInstalledBins(found, key)
    installed.set((s) => ({ bins: { ...s.bins, [key]: found }, failed: omit(s.failed, key) }))
  } catch (e) {
    if (key === 'local') installed.set((s) => ({ failed: { ...s.failed, [key]: reason(e) } }))
    else {
      // a distro that didn't answer (a cold start): no list is kept from before, so nothing is offered on a guess,
      // and the next check (the form opening again, a mission starting) asks main again
      setInstalledBins([], key)
      installed.set((s) => ({ bins: omit(s.bins, key), failed: { ...s.failed, [key]: reason(e) } }))
    }
    throw e
  }
  return key
}

function omit<T>(r: Record<string, T>, key: string): Record<string, T> {
  if (!(key in r)) return r
  const { [key]: _gone, ...rest } = r
  return rest
}

/** first checks in flight per key, so missions starting together (and startup's N folders) ask main once */
const checking = new Map<string, Promise<unknown>>()

/** The folder's target key, with its installed agents checked once (a mission starting there names its alias). */
export async function ensureInstalledAgents(folder: string): Promise<string> {
  const key = await targetKeyFor(folder)
  if (installed.get().bins[key]) return key
  let p = checking.get(key)
  if (!p) {
    p = refreshInstalledAgents(folder)
      .catch(() => undefined)
      .finally(() => checking.delete(key))
    checking.set(key, p)
  }
  await p
  return key
}

/**
 * Refuses an agent that isn't installed in the WSL distro `folder` runs in, before anything is made: one-click starts
 * (Map project, Explain, Board cards, factory stages) skip the form that says so, and the agent would only fail in its
 * terminal. A list known from before is checked once more first (it may have been installed since). Local folders,
 * and a distro whose check failed, aren't refused: a guess there could block an agent that works.
 */
export async function requireInstalled(agent: AgentDef, folder: string): Promise<void> {
  const key = await ensureInstalledAgents(folder)
  if (key === 'local' || !installed.get().bins[key] || installedBin(agent, key)) return
  await refreshInstalledAgents(folder).catch(() => undefined)
  if (!installed.get().bins[key] || installedBin(agent, key)) return
  const where = installPlace(await projectTarget(folder).catch(() => null))
  throw new Error(`${agent.name} isn't ${where}, where this project runs. Install it there (\`${agent.bin}\`), or pick another agent.`)
}

export interface AgentEntry extends AgentDef {
  /** undefined while detection is pending */
  installed?: boolean
  /** for lists: ` (not installed)` on this computer, ` (not in Ubuntu)` for a WSL project's distro, ` (not in the container)`, else '' */
  missing: string
}

/**
 * The agents with whether each is installed: on this computer, or with a folder (the project a mission is for) where
 * its processes run. Checked again each time a component using it mounts, and when the folder's target changes (not
 * on every change of the folder: a typed path changes it on each key, and each check of a distro is a wsl.exe call).
 */
export function useAgents(folder?: string | null): AgentEntry[] {
  const custom = useStore(workspace, (w) => w.customAgents)
  const all = useStore(installed, (s) => s.bins)
  const [at, setAt] = useState<{ key: string; folder?: string } | undefined>(folder ? undefined : LOCAL)
  useEffect(() => {
    if (!folder) return setAt((a) => (a?.key === 'local' ? a : LOCAL))
    let live = true
    // the first answer at once; after that, once the typing stops
    const t = setTimeout(() => void targetKeyFor(folder).then((key) => live && setAt((a) => (a?.key === key ? a : { key, folder }))), at ? 250 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [folder])
  useEffect(() => {
    // a failure is in the store (useAgentCheckError); nothing else to do here
    if (at) refreshInstalledAgents(at.key === 'local' ? undefined : at.folder).catch(() => undefined)
  }, [custom, at])
  // the distro's name as it is spelled (the key is lower case), for saying where an agent is missing
  const [distro, setDistro] = useState('')
  useEffect(() => {
    let live = true
    setDistro('')
    if (at?.folder && at.key !== 'local') void projectTarget(at.folder).then((t) => live && t.kind === 'wsl' && setDistro(t.distro), () => undefined)
    return () => {
      live = false
    }
  }, [at])
  // until the folder's target is known, nothing is said either way
  const key = folder ? knownTargetKey(folder) : 'local'
  const bins = key ? all[key] : undefined
  const missing = !key || key === 'local' ? ' (not installed)' : key.startsWith('docker:') ? ' (not in the container)' : ` (not in ${distro || 'the WSL distro'})`
  return allAgents(custom).map((a) => {
    const installed = bins ? !!installedBin(a, key) : undefined
    return { ...a, installed, missing: installed === false ? missing : '' }
  })
}

const LOCAL = { key: 'local' }

/** Why the agents where `folder` runs couldn't be checked (this computer's without one), or ''. */
export function useAgentCheckError(folder?: string | null): string {
  const failed = useStore(installed, (s) => s.failed)
  const key = folder ? knownTargetKey(folder) : 'local'
  return (key && failed[key]) || ''
}

export const getAgent = (id: string | undefined): AgentDef => findAgent(id, workspace.get().customAgents)
