import { FolderOpen, Plus, Server, SquareTerminal, X } from 'lucide-react'
import { REMOTE_GROUP, type SessionRow } from '@shared/sessions'
import { focusPanel, getDockApi } from '../dock/dockApi'
import { closeTabs, tabMenu } from '../dock/TabMenus'
import { shortcutLabel, staticCommands } from '../lib/commands'
import { showNewSession } from '../lib/newSession'
import { basename, tildify } from '../lib/paths'
import { renameActiveTab } from '../lib/prefix'
import { getAgent } from '../state/agents'
import { useSessions, type Session } from '../state/sessions'
import { useStore } from '../state/store'
import { pickRootFolder, workspace } from '../state/workspace'
import { showContextMenu } from './ContextMenu'
import { ViewShell } from './RuntimesView'
import { ProjectHint } from './Sidebar'
import { StatusDot } from './StatusDot'

/**
 * Every open terminal by project: which agent works, which one asks what, and where. Like the CLI's sidebar, it
 * stays in place while tabs come and go, and a row's number is its shortcut.
 */
export function SessionsView({ home }: { home: string }): React.JSX.Element {
  const { groups, active } = useSessions()
  const root = useStore(workspace, (w) => w.rootFolder)
  const key = shortcutLabel(staticCommands().find((c) => c.id === 'sessions.new')!)
  return (
    <ViewShell title="Sessions">
      {root && <ProjectHint root={root} />}
      <div className="view-scroll sessions" data-testid="sessions">
        {root ? (
          <button className="session-new" onClick={() => showNewSession()}>
            <Plus size={14} /> <span>New session</span> <kbd>{key}</kbd>
          </button>
        ) : (
          <button className="session-new" onClick={() => void pickRootFolder()}>
            <FolderOpen size={14} /> <span>Open a project</span>
          </button>
        )}
        {groups.map((g) => (
          <section key={g.key} className="session-group" aria-label={g.key === REMOTE_GROUP ? 'Remote' : basename(g.key)}>
            <header className="session-head" title={g.key === REMOTE_GROUP ? undefined : g.key}>
              <span>{g.key === REMOTE_GROUP ? 'Remote' : basename(g.key)}</span>
              {g.key !== REMOTE_GROUP && (
                <button className="icon-btn" title={`New session in ${basename(g.key)}`} aria-label={`New session in ${basename(g.key)}`} onClick={() => showNewSession(g.key)}>
                  <Plus size={13} />
                </button>
              )}
            </header>
            {g.rows.map((s) => (
              <Row key={s.id} s={s} active={s.id === active} home={home} />
            ))}
          </section>
        ))}
        {!groups.length && root && <p className="session-empty">Agents and shells you open are listed here, with what each one is doing.</p>}
      </div>
    </ViewShell>
  )
}

function Row({ s, active, home }: { s: SessionRow<Session>; active: boolean; home: string }): React.JSX.Element {
  const m = s.mission
  const asks = m?.status === 'needs-input' ? m.notification : undefined
  const sub = m
    ? (asks ?? [getAgent(m.options.agent).name, s.signal.label, m.worktree?.branch].filter(Boolean).join(' · '))
    : s.run
      ? [s.signal.label, ...s.run.ports.map((p) => `:${p}`)].join(' · ')
      : s.cwd ? tildify(s.cwd, home) : ''
  const panel = (): ReturnType<NonNullable<ReturnType<typeof getDockApi>>['getPanel']> => getDockApi()?.getPanel(s.id)
  return (
    <div
      className={`session-row${active ? ' active' : ''}${s.child ? ' child' : ''}`}
      onContextMenu={(e) => {
        const p = panel()
        if (p) showContextMenu(e, tabMenu(p, () => (p.api.setActive(), renameActiveTab())))
      }}
    >
      <button type="button" className="session-pick" aria-current={active || undefined} title={`${s.title}\n${sub}`} onClick={() => focusPanel(s.id)}>
        <span className="session-mark">
          {s.kind === 'shell' ? <SquareTerminal size={13} /> : s.kind === 'remote' ? <Server size={13} /> : <StatusDot signal={s.signal} small />}
        </span>
        <span className="session-title">{s.title}</span>
        {s.n <= 9 && <span className="session-n">{s.n}</span>}
        <span className={`session-sub${asks ? ' asks' : ''}`}>{sub}</span>
        {m?.stats && m.stats.insertions + m.stats.deletions > 0 && (
          <span className="session-stat">
            {m.stats.insertions > 0 && <span className="add">+{m.stats.insertions}</span>}
            {m.stats.deletions > 0 && <span className="del">−{m.stats.deletions}</span>}
          </span>
        )}
      </button>
      <button type="button" className="icon-btn session-close" title={`Close ${s.title}`} aria-label={`Close ${s.title}`} onClick={() => { const p = panel(); if (p) void closeTabs([p]) }}>
        <X size={12} />
      </button>
    </div>
  )
}
