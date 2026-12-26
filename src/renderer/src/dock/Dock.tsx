import { useEffect, useState } from 'react'
import { DockviewDefaultTab, DockviewReact, type IDockviewPanelHeaderProps, type DockviewReadyEvent, type DockviewTheme, type IDockviewHeaderActionsProps, type SerializedDockview } from 'dockview-react'
import 'dockview/dist/styles/dockview.css'
import { Columns2, Maximize2, Minimize2, Plus, Rows2 } from 'lucide-react'
import { TerminalPanel } from './TerminalPanel'
import { DiffPanel } from './DiffPanel'
import { NotePanel } from './NotePanel'
import { BoardPanel } from './BoardPanel'
import { MissionControlPanel } from './MissionControlPanel'
import { PreviewPanel } from './PreviewPanel'
import { SettingsPanel } from './SettingsPanel'
import { SetupPanel } from './SetupPanel'
import { PipelinePanel } from './PipelinePanel'
import { RecipesPanel } from './RecipesPanel'
import { DashboardPanel } from './DashboardPanel'
import { WhatsNewPanel } from './WhatsNewPanel'
import { AgentsPanel } from './AgentsPanel'
import { DiagramPanel } from './DiagramPanel'
import { GitHubStatsPanel } from './GitHubStatsPanel'
import { CommitPanel } from './CommitPanel'
import { DocsPanel } from './DocsPanel'
import { missions } from '../state/missions'
import { Welcome } from './Welcome'
import { applyTabLayout, onPanelRemoved, openTerminal, setDockApi } from './dockApi'
import { runs } from '../state/runs'
import { workspace } from '../state/workspace'
import { useStore } from '../state/store'
import { appearance } from '../lib/theme'
import { RunDot, StatusDot } from '../components/StatusDot'
import { missionCardSignal } from '@shared/status'
import { startupSetupCheck } from '../state/setup'
import { startupWhatsNew } from '../state/whatsNew'
import { showContextMenu } from '../components/ContextMenu'
import { TabListButton, tabMenu } from './TabMenus'

const DOCK_THEMES: Record<'dark' | 'light', DockviewTheme> = {
  dark: { name: 'sldev', className: 'dockview-theme-sldev', colorScheme: 'dark', gap: 0 },
  light: { name: 'sldev-light', className: 'dockview-theme-sldev', colorScheme: 'light', gap: 0 }
}
const components = { terminal: TerminalPanel, diff: DiffPanel, note: NotePanel, missions: MissionControlPanel, preview: PreviewPanel, settings: SettingsPanel, setup: SetupPanel, pipeline: PipelinePanel, recipes: RecipesPanel, dashboard: DashboardPanel, 'whats-new': WhatsNewPanel, agents: AgentsPanel, diagram: DiagramPanel, board: BoardPanel, 'github-stats': GitHubStatsPanel, commit: CommitPanel, docs: DocsPanel }

/** Default tab plus a status dot for panels running a runtime, task or mission. */
function Tab(props: IDockviewPanelHeaderProps): React.JSX.Element {
  const run = useStore(runs, (s) => s.byPanel[props.api.id])
  const missionId = useStore(missions, (s) => Object.keys(s.panels).find((k) => s.panels[k] === props.api.id))
  const missionStatus = useStore(missions, (s) => (missionId ? s.list.find((m) => m.id === missionId)?.status : undefined))
  // a mission whose start waits on a stopped container says so on its tab too
  const stoppedOn = useStore(missions, (s) => (missionId ? s.list.find((m) => m.id === missionId)?.containerStopped : undefined))
  const [renaming, setRenaming] = useState(false)
  useEffect(() => {
    const on = (e: Event): void => void ((e as CustomEvent<string>).detail === props.api.id && setRenaming(true))
    window.addEventListener('sldev:rename-tab', on)
    return () => window.removeEventListener('sldev:rename-tab', on)
  }, [props.api.id])
  const rename = (name: string | null): void => {
    setRenaming(false)
    // empty or unchanged keeps the old name; a chosen name sticks (shells stop retitling the tab)
    if (name?.trim() && name.trim() !== props.api.title) {
      props.api.setTitle(name.trim())
      props.api.updateParameters({ customTitle: name.trim() })
    }
  }
  return (
    <div
      className="tab-wrap"
      onDoubleClick={() => setRenaming(true)}
      onContextMenu={(e) => {
        const panel = props.containerApi.getPanel(props.api.id)
        if (panel && !renaming) showContextMenu(e, tabMenu(panel, () => setRenaming(true)))
      }}
      title="Double-click to rename, right-click for more"
    >
      {missionStatus ? <StatusDot signal={missionCardSignal({ status: missionStatus, containerStopped: stoppedOn })} /> : run && <RunDot run={run} />}
      {renaming ? (
        <input
          className="tab-rename"
          autoFocus
          defaultValue={props.api.title ?? ''}
          aria-label="Tab name"
          onFocus={(e) => e.currentTarget.select()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') rename(e.currentTarget.value)
            if (e.key === 'Escape') rename(null)
          }}
          onBlur={(e) => rename(e.currentTarget.value)}
        />
      ) : (
        <DockviewDefaultTab {...props} />
      )}
    </div>
  )
}

function GroupActions({ group, containerApi }: IDockviewHeaderActionsProps): React.JSX.Element {
  const [, rerender] = useState(0)
  useEffect(() => {
    const d = containerApi.onDidMaximizedGroupChange(() => rerender((n) => n + 1))
    const l = containerApi.onDidLayoutChange(() => rerender((n) => n + 1))
    return () => (d.dispose(), l.dispose())
  }, [containerApi])
  const max = group.api.isMaximized()
  const side = useStore(workspace, (w) => w.tabLayout === 'side')
  return (
    <div className="group-actions">
      <TabListButton group={group} side={side} />
      {(max || containerApi.groups.length > 1) && (
        <button
          className="icon-btn"
          title={max ? 'Restore the other splits' : 'Maximize this split (the others stay open behind it)'}
          aria-label={max ? 'Restore the other splits' : 'Maximize this split'}
          onClick={() => (max ? group.api.exitMaximized() : group.api.maximize())}
        >
          {max ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      )}
      <button className="icon-btn" title="New terminal in this group" aria-label="New terminal in this group" onClick={() => openTerminal({ referenceGroup: group.id })}>
        <Plus size={14} />
      </button>
      <button className="icon-btn" title="Split right" aria-label="Split right" onClick={() => openTerminal({ referenceGroup: group.id, direction: 'right' })}>
        <Columns2 size={14} />
      </button>
      <button className="icon-btn" title="Split down" aria-label="Split down" onClick={() => openTerminal({ referenceGroup: group.id, direction: 'below' })}>
        <Rows2 size={14} />
      </button>
    </div>
  )
}

async function onReady(e: DockviewReadyEvent): Promise<void> {
  const api = e.api
  setDockApi(api)
  api.onDidRemovePanel((p) => onPanelRemoved(p.id))

  // Restore the previous layout; terminals come back as fresh shells in the same directories.
  const saved = (await window.api.layout.load()) as SerializedDockview | null
  if (saved) {
    try {
      api.fromJSON(saved)
    } catch {
      api.clear()
    }
  }
  // saved layouts carry each group's header position; the setting wins
  applyTabLayout()
  api.onDidAddGroup(() => applyTabLayout())
  let tabLayout = workspace.get().tabLayout
  workspace.subscribe(() => {
    if (workspace.get().tabLayout === tabLayout) return
    tabLayout = workspace.get().tabLayout
    applyTabLayout()
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  api.onDidLayoutChange(() => {
    clearTimeout(timer)
    timer = setTimeout(() => void window.api.layout.save(api.toJSON()), 500)
  })
  // before the setup check, which marks setupSeen on a first launch
  void startupWhatsNew().then(startupSetupCheck)
}

export function Dock(): React.JSX.Element {
  const theme = useStore(appearance, (a) => a.theme)
  return (
    <DockviewReact
      className="dock"
      theme={DOCK_THEMES[theme]}
      components={components}
      defaultRenderer="always"
      watermarkComponent={Welcome}
      defaultTabComponent={Tab}
      rightHeaderActionsComponent={GroupActions}
      // our own list (TabListButton) shows every tab, with status and close, rather than only the hidden ones
      disableTabsOverflowList
      onReady={(e) => void onReady(e)}
    />
  )
}
