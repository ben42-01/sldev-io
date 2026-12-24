import { installedBin } from '@shared/agents'
import { getKind } from '../state/missionKinds'
import { allAgents } from './agents'
import { openTerminal } from '../dock/dockApi'
import { openNewMission } from '../components/MissionsView'
import { ensureInstalledAgents } from '../state/agents'
import { startMission } from '../state/missions'
import { showPicker, type PickItem } from '../state/picker'
import { activeSession } from '../state/sessions'
import { pickRootFolder, workspace } from '../state/workspace'
import { basename } from './paths'
import { errText, showNotice } from './removals'

/**
 * New session: an agent at its prompt, or a shell, one Enter away (the mission form is for a written brief). It is
 * a Freeform mission without a prompt, so its status, resume and review work like any other's.
 */
export async function startAgentSession(agentId: string, root: string, worktree = false): Promise<void> {
  const { id, name, readOnly } = getKind('freeform')
  try {
    await startMission({ prompt: '', root, options: { agent: agentId }, worktree, kind: { id, name, readOnly } })
  } catch (e) {
    showNotice("Couldn't start the agent", errText(e))
  }
}

/** The agents installed where the project runs, the default one first. */
async function agentItems(root: string): Promise<PickItem[]> {
  const key = await ensureInstalledAgents(root)
  const { customAgents, defaultAgent } = workspace.get()
  return allAgents(customAgents)
    .filter((a) => !!installedBin(a, key))
    .sort((a, b) => Number(b.id === defaultAgent) - Number(a.id === defaultAgent))
    .map((a) => ({ id: `agent:${a.id}`, label: a.name, category: 'Agent', run: () => void startAgentSession(a.id, root), ctrl: () => void startAgentSession(a.id, root, true) }))
}

export function showNewSession(folder?: string): void {
  const root = folder ?? activeSession()?.mission?.root ?? workspace.get().rootFolder
  if (!root) return void pickRootFolder()
  const others: PickItem[] = [
    { id: 'shell', label: 'Shell', category: 'Terminal', run: () => void openTerminal({ cwd: root }) },
    // the form works on the open project
    ...(root === workspace.get().rootFolder ? [{ id: 'mission', label: 'Mission with a brief…', category: 'Agent', run: () => openNewMission() }] : [])
  ]
  showPicker({
    placeholder: `New session in ${basename(root)}…`,
    hint: 'Ctrl+Enter: agent in a new worktree',
    items: agentItems(root).then((agents) => [...agents, ...others], () => others)
  })
}
