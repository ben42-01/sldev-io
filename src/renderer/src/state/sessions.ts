import { useMemo } from 'react'
import type { DockviewApi } from 'dockview-react'
import type { Mission } from '@shared/types'
import { groupSessions, stepSession, type SessionGroup, type SessionInput, type SessionRow } from '@shared/sessions'
import { missionCardSignal, processSignal } from '@shared/status'
import { focusPanel, TERMINAL_PREFIX, whenDockReady, type TerminalPanelParams } from '../dock/dockApi'
import { terminalCwd } from '../lib/terminals'
import { missions } from './missions'
import { runs, type Run } from './runs'
import { createStore, useStore } from './store'
import { workspace } from './workspace'

/** The open terminals as the Sessions view lists them: what the dock has, joined with missions and runs. */

interface OpenPanel {
  id: string
  title: string
  cwd?: string
  missionId?: string
  remote: boolean
}

const panels = createStore<{ list: OpenPanel[]; active: string | null }>({ list: [], active: null })

export interface Session extends SessionInput {
  title: string
  cwd?: string
  mission?: Mission
  run?: Run
}

function read(api: DockviewApi): void {
  const list = api.panels
    .filter((p) => p.id.startsWith(TERMINAL_PREFIX))
    .map((p): OpenPanel => {
      const params = (p.params ?? {}) as TerminalPanelParams
      return { id: p.id, title: p.title ?? 'terminal', cwd: terminalCwd(p.id) ?? params.cwd, missionId: params.missionId, remote: !!params.sshConnectionId }
    })
  const active = api.activePanel?.id ?? null
  const cur = panels.get()
  // the dock reports far more changes (every resize) than this list has
  if (active !== cur.active || JSON.stringify(list) !== JSON.stringify(cur.list)) panels.set({ list, active })
}

const titles = new Map<string, { dispose: () => void }>()

/** Follows the dock from here on (called once by App: at import time the dock module may not be ready yet). */
export function initSessions(): void {
  whenDockReady((api) => {
    const watch = (): void => {
      for (const p of api.panels) if (!titles.has(p.id)) titles.set(p.id, p.api.onDidTitleChange(() => read(api)))
      read(api)
    }
    api.onDidAddPanel(watch)
    api.onDidRemovePanel((p) => {
      titles.get(p.id)?.dispose()
      titles.delete(p.id)
      read(api)
    })
    api.onDidActivePanelChange(() => read(api))
    api.onDidLayoutChange(watch)
    watch()
  })
}

function build(open: OpenPanel[], list: Mission[], byPanel: Record<string, Run>, panelOf: Record<string, string>, projects: string[]): SessionGroup<Session>[] {
  const sessions = open.map((p): Session => {
    const mission = p.missionId ? list.find((m) => m.id === p.missionId) : undefined
    const run = byPanel[p.id]
    const base = { id: p.id, title: p.title, cwd: p.cwd }
    if (mission) return { ...base, kind: 'agent', folder: mission.root, mission, parent: mission.delegate && panelOf[mission.delegate.lead], signal: missionCardSignal(mission) }
    if (p.remote) return { ...base, kind: 'remote', signal: processSignal(undefined) }
    if (run) return { ...base, kind: run.runtimeId ? 'runtime' : 'task', folder: p.cwd, run, signal: processSignal(run.status, run.exitCode) }
    return { ...base, kind: 'shell', folder: p.cwd, signal: processSignal(undefined) }
  })
  return groupSessions(sessions, projects)
}

const projectsOf = (root: string | null, recent: string[]): string[] => (root ? [root, ...recent] : recent)

export function useSessions(): { groups: SessionGroup<Session>[]; active: string | null } {
  const { list: open, active } = useStore(panels, (s) => s)
  const list = useStore(missions, (s) => s.list)
  const panelOf = useStore(missions, (s) => s.panels)
  const byPanel = useStore(runs, (s) => s.byPanel)
  const root = useStore(workspace, (w) => w.rootFolder)
  const recent = useStore(workspace, (w) => w.recentFolders)
  const groups = useMemo(() => build(open, list, byPanel, panelOf, projectsOf(root, recent)), [open, list, byPanel, panelOf, root, recent])
  return { groups, active }
}

/** Every session in the list's order: the numbers on the rows. */
export function sessionRows(): SessionRow<Session>[] {
  const w = workspace.get()
  return build(panels.get().list, missions.get().list, runs.get().byPanel, missions.get().panels, projectsOf(w.rootFolder, w.recentFolders)).flatMap((g) => g.rows)
}

export const activeSession = (): SessionRow<Session> | undefined => sessionRows().find((s) => s.id === panels.get().active)

export function goToSession(n: number): boolean {
  const s = sessionRows()[n - 1]
  return !!s && focusPanel(s.id)
}

export function cycleSession(by: 1 | -1): void {
  const id = stepSession(sessionRows().map((s) => s.id), panels.get().active, by)
  if (id) focusPanel(id)
}
