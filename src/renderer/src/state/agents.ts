import { useEffect } from 'react'
import { allAgents, findAgent, installedBin, setInstalledBins, type AgentDef } from '../lib/agents'
import { createStore, useStore } from './store'
import { workspace } from './workspace'
import { knownTargetKey, targetKeyFor } from './project'

/**
 * bins found per target key (`local`: this computer's PATH; `wsl:<distro>`: a WSL project's distro); a key is
 * missing until its first check
 */
const installed = createStore<{ bins: Record<string, string[]> }>({ bins: {} })

const allBins = (): string[] => allAgents(workspace.get().customAgents).flatMap((a) => [a.bin, ...(a.aliases ?? [])])

/** Checks which agents are installed: on this computer, or (with a folder) where that folder's processes run. */
export async function refreshInstalledAgents(folder?: string): Promise<string> {
  const key = folder ? await targetKeyFor(folder) : 'local'
  const found = await window.api.agents.installed(allBins(), key === 'local' ? undefined : folder)
  setInstalledBins(found, key)
  installed.set((s) => ({ bins: { ...s.bins, [key]: found } }))
  return key
}

/** The folder's target key, with its installed agents checked once (a mission starting there names its alias). */
export async function ensureInstalledAgents(folder: string): Promise<string> {
  const key = await targetKeyFor(folder)
  if (!installed.get().bins[key]) await refreshInstalledAgents(folder).catch(() => undefined)
  return key
}

export interface AgentEntry extends AgentDef {
  /** undefined while detection is pending */
  installed?: boolean
}

/**
 * The agents with whether each is installed: on this computer, or with a folder (the project a mission is for) where
 * its processes run. Checked again each time a component using it mounts.
 */
export function useAgents(folder?: string | null): AgentEntry[] {
  const custom = useStore(workspace, (w) => w.customAgents)
  const all = useStore(installed, (s) => s.bins)
  useEffect(() => {
    void refreshInstalledAgents(folder ?? undefined)
  }, [custom, folder])
  // until the folder's target is known, nothing is said either way
  const key = folder ? knownTargetKey(folder) : 'local'
  const bins = key ? all[key] : undefined
  return allAgents(custom).map((a) => ({ ...a, installed: bins ? !!installedBin(a, key) : undefined }))
}

export const getAgent = (id: string | undefined): AgentDef => findAgent(id, workspace.get().customAgents)
