import { activePanelId, activeTerminalId, getDockApi, openTerminal, splitActive } from '../dock/dockApi'
import { closeTabs } from '../dock/TabMenus'
import { openNewMission } from '../components/MissionsView'
import { nextNeedsYou } from '../state/attention'
import { reviewMission } from '../state/missions'
import { activeSession, cycleSession, goToSession } from '../state/sessions'
import { createStore } from '../state/store'
import { preferredEditor, workspace } from '../state/workspace'
import { openInEditor } from './actions'
import { showCommandPalette, showView } from './commands'
import { showNewSession } from './newSession'
import { terminalCwd, writeToTerminal } from './terminals'

/**
 * CLI keys (Settings → Terminal, off by default): Ctrl-b, then one key, as in the sldev CLI. Off by default because
 * tmux, and the CLI itself in one of the app's terminals, want Ctrl-b for themselves; Ctrl-b twice sends it to them.
 */
export const prefix = createStore<{ on: boolean }>({ on: false })

const folder = (): string | undefined => {
  const t = activeTerminalId()
  return activeSession()?.mission?.cwd ?? (t ? terminalCwd(t) : undefined) ?? workspace.get().rootFolder ?? undefined
}

export function renameActiveTab(): void {
  const id = activePanelId()
  if (id) window.dispatchEvent(new CustomEvent('sldev:rename-tab', { detail: id }))
}

function closeActiveTab(): void {
  const p = getDockApi()?.activePanel
  if (p) void closeTabs([p])
}

/** the most useful first: a narrow window shows only the ones that fit */
export const PREFIX_KEYS: Array<{ key: string; label: string; run: () => void }> = [
  { key: 'c', label: 'new session', run: () => showNewSession() },
  { key: 't', label: 'shell', run: () => void openTerminal({ cwd: folder() }) },
  { key: 'j', label: 'needs you', run: () => void nextNeedsYou() },
  { key: 'n', label: 'next', run: () => cycleSession(1) },
  { key: 'p', label: 'previous', run: () => cycleSession(-1) },
  { key: 'b', label: 'brief', run: () => openNewMission() },
  { key: 's', label: 'split', run: () => splitActive('right') },
  { key: 'v', label: 'review', run: () => { const m = activeSession()?.mission; if (m) reviewMission(m.id) } },
  { key: 'x', label: 'close', run: closeActiveTab },
  { key: ',', label: 'rename', run: renameActiveTab },
  { key: 'r', label: 'runtimes', run: () => showView('runtimes') },
  { key: 'w', label: 'workflows', run: () => showView('workflows') },
  { key: 'e', label: 'editor', run: () => { const f = folder(); if (f) void openInEditor(f, preferredEditor(), true) } },
  { key: '?', label: 'all commands', run: () => showCommandPalette() }
]

const isPrefix = (e: KeyboardEvent): boolean => e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyB'

/** True when the key was the prefix or the key after it; the caller then keeps it from the terminal. */
export function takePrefixKey(e: KeyboardEvent): boolean {
  if (!prefix.get().on) {
    if (!workspace.get().prefixKeys || !isPrefix(e)) return false
    // a text field keeps its own Ctrl-b; the terminal's hidden textarea isn't one
    const t = e.target instanceof HTMLElement ? e.target : null
    if (t?.matches('input, textarea, select, [contenteditable="true"], .cm-content') && !t.closest('.xterm')) return false
    prefix.set({ on: true })
    return true
  }
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return false
  prefix.set({ on: false })
  if (isPrefix(e)) {
    const t = activeTerminalId()
    if (t) writeToTerminal(t, '\x02')
  } else if (/^[1-9]$/.test(e.key)) goToSession(Number(e.key))
  else PREFIX_KEYS.find((k) => k.key === e.key.toLowerCase())?.run()
  return true
}

window.addEventListener('blur', () => prefix.get().on && prefix.set({ on: false }))
