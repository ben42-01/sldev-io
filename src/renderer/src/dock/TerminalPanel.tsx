import { useEffect, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import { ClipboardCopy, ClipboardPaste, Copy, Eraser, RotateCw, TextSelect } from 'lucide-react'
import {
  attachTerminal,
  clearTerminal,
  copyTerminalBuffer,
  copyTerminalSelection,
  detachTerminal,
  ensureTerminal,
  focusTerminal,
  holdCommand,
  onTerminalEvent,
  pasteIntoTerminal,
  restartTerminal,
  selectAllInTerminal,
  setTerminalListeners as setListeners,
  terminalBlocked,
  terminalHasSelection,
  terminalMoved
} from '../lib/terminals'
import { ContainerStartButton } from '../components/ContainerStart'
import { refreshContainerTargets } from '../state/project'
import { showContextMenu, type MenuItem } from '../components/ContextMenu'
import { consumeFresh, type TerminalPanelParams } from './dockApi'
import { linkPanel } from '../state/runs'
import { isLive, linkMissionPanel, missionEnv, missionResumeCommand, resumeWhenKnown, useMission } from '../state/missions'
import { StageActivity } from '../components/StageActivity'
import { TerminalSearch } from './TerminalSearch'
import { basename } from '../lib/paths'

export function TerminalPanel(props: IDockviewPanelProps<TerminalPanelParams>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const id = props.api.id

  useEffect(() => {
    const { cwd, initialInput, runtimeId, taskId, missionId, env, sshConnectionId, displayCommand } = props.params
    const fresh = consumeFresh(id)
    // restored mission panels resume the agent session instead of re-sending the prompt
    const command = missionId && !fresh ? (missionResumeCommand(missionId) ?? props.params.command) : props.params.command
    // a restored runtime/task panel waits for Enter instead of re-running its command on app start
    // hook port/token change every app start, so missions always get a fresh env
    ensureTerminal(id, { cwd, initialInput, command, displayCommand: command === props.params.command ? displayCommand : undefined, env: missionId ? missionEnv(missionId) : env, sshConnectionId, autostart: (!command && !sshConnectionId) || fresh })
    linkPanel(id, { runtimeId, taskId })
    if (missionId) linkMissionPanel(missionId, id)
    // a mission in a WSL distro resumes with the distro's hook settings, known once its target is: Enter waits for them
    if (missionId && !fresh) holdCommand(id, () => resumeWhenKnown(missionId))
    const baseTitle = props.api.title ?? 'terminal'
    setTerminalListeners({ id, keepTitle: !!command || !!sshConnectionId, baseTitle, setTitle: (t) => !props.api.getParameters<TerminalPanelParams>().customTitle && props.api.setTitle(t) })
    attachTerminal(id, ref.current!)
    const active = props.api.onDidActiveChange((e) => e.isActive && focusTerminal(id))
    // Sessions are disposed when the panel is *closed* (see Dock), not on unmount,
    // so a remount during drag/re-dock just re-attaches the live terminal.
    return () => {
      active.dispose()
      detachTerminal(id)
    }
  }, [id])

  return (
    <div className="terminal-panel">
      <TerminalSearch id={id} panelApi={props.api} />
      <ContainerStoppedStrip id={id} />
      <MovedStrip id={id} mission={!!props.params.missionId} />
      {props.params.missionId && <PrintModeStrip missionId={props.params.missionId} />}
      <div className="terminal-mount" ref={ref} onContextMenu={(e) => showContextMenu(e, terminalMenu(id))} />
    </div>
  )
}

/**
 * The terminal didn't start because its project's container isn't running (main refused it rather than run it on
 * this computer): Start starts the container and then this terminal's command again.
 */
function ContainerStoppedStrip({ id }: { id: string }): React.JSX.Element | null {
  const [container, setContainer] = useState(() => terminalBlocked(id))
  useEffect(
    () =>
      onTerminalEvent((e) => {
        if (e.id !== id || e.type !== 'blocked') return
        setContainer(e.container ?? undefined)
        // the project hint may still say it runs
        if (e.container) refreshContainerTargets()
      }),
    [id]
  )
  if (!container) return null
  return (
    <div className="terminal-blocked-strip" role="status">
      <span>
        The container <b>{container}</b> isn’t running, so nothing was started here: this project runs only in it.
      </span>
      <ContainerStartButton container={container} then={() => restartTerminal(id)} />
    </div>
  )
}

/**
 * The project moved (Settings → Project → Run in container) while this terminal ran: it keeps running where it
 * started until someone clicks Restart. A mission's terminal gets no Restart (that would send its prompt again):
 * a follow-up starts where the project runs now.
 */
function MovedStrip({ id, mission }: { id: string; mission: boolean }): React.JSX.Element | null {
  const [moved, setMoved] = useState(() => terminalMoved(id))
  useEffect(() => onTerminalEvent((e) => e.id === id && e.type === 'moved' && setMoved(e.moved ?? undefined)), [id])
  if (!moved) return null
  return (
    <div className="terminal-blocked-strip" role="status" data-testid="terminal-moved">
      <span>
        Started <b>{moved.from.label}</b>; this project now runs <b>{moved.to.label}</b>.
        {mission && ' Follow-ups start there.'}
      </span>
      {!mission && (
        <button className="btn sm" onClick={() => restartTerminal(id)} title={`Stop this terminal and start it again ${moved.to.label}`}>
          <RotateCw size={12} /> Restart
        </button>
      )}
    </div>
  )
}

/**
 * A print-mode agent writes nothing to its terminal until it exits, so an opened stage looked like
 * nothing was happening. Say why, show what it is doing, and how to get a session you can watch.
 */
function PrintModeStrip({ missionId }: { missionId: string }): React.JSX.Element | null {
  const m = useMission(missionId)
  if (!m?.options.print || !isLive(m.status)) return null
  return (
    <div className="terminal-print-strip" role="status">
      <div>
        <b>Print mode:</b> the agent works unattended and prints its answer when it ends, so this terminal stays quiet until then.
        {m.factory && ' To watch and steer a stage live, run it interactively (New factory run → "Run every agent stage interactively", or interactive: true in the recipe).'}
      </div>
      <StageActivity missionId={missionId} className="terminal-print-activity" />
    </div>
  )
}

const isMac = window.api.platform === 'darwin'

function terminalMenu(id: string): MenuItem[] {
  const after = (fn: () => void) => () => {
    fn()
    focusTerminal(id)
  }
  return [
    { label: 'Copy', icon: <Copy size={14} />, shortcut: isMac ? '⌘C' : 'Ctrl+C', disabled: !terminalHasSelection(id), run: after(() => copyTerminalSelection(id)) },
    { label: 'Paste', icon: <ClipboardPaste size={14} />, shortcut: isMac ? '⌘V' : window.api.platform === 'win32' ? 'Ctrl+V' : 'Ctrl+Shift+V', run: after(() => pasteIntoTerminal(id)) },
    { label: 'Select all', icon: <TextSelect size={14} />, run: after(() => selectAllInTerminal(id)) },
    { label: 'Copy all output', icon: <ClipboardCopy size={14} />, run: after(() => copyTerminalBuffer(id)) },
    { type: 'separator' },
    { label: 'Clear', icon: <Eraser size={14} />, run: after(() => clearTerminal(id)) }
  ]
}

function setTerminalListeners(o: { id: string; keepTitle: boolean; baseTitle: string; setTitle: (t: string) => void }): void {
  setListeners(o.id, {
    // Shells and agent CLIs set the window title (e.g. Claude Code shows the current task);
    // runtime and task panels keep their own name.
    onTitle: (t) => !o.keepTitle && o.setTitle(tabTitle(t) || o.baseTitle)
  })
}

/** Shorten shell titles like `user@host: ~/dev/project` to `project`; keep anything else (agent task titles). */
function tabTitle(raw: string): string {
  const t = raw.trim()
  const prompt = /^[^@\s]+@[^:\s]+:\s*(.+)$/.exec(t)
  const s = prompt ? basename(prompt[1]) : t
  return s.length > 48 ? s.slice(0, 47) + '…' : s
}
