import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DockviewGroupPanel, IDockviewPanel } from 'dockview-react'
import { ChevronDown, Search, SquareTerminal, X } from 'lucide-react'
import { isLive, missions } from '../state/missions'
import { runs } from '../state/runs'
import { useStore } from '../state/store'
import { missionCardSignal } from '@shared/status'
import { RunDot, StatusDot } from '../components/StatusDot'
import { confirmAction } from '../components/Modal'
import type { MenuItem } from '../components/ContextMenu'
import { TERMINAL_PREFIX } from './dockApi'

/**
 * The tab strip's menus: a list of every tab in a group once they no longer fit on one row, and the right-click menu
 * on a tab (close it, the others, the ones to its right, all). Closing tabs whose mission or runtime still runs asks
 * first, saying which; a plain shell closes like a click on its ×.
 */

/** What still runs in a panel and stops when it closes: a live mission or a running runtime/task. */
function stillRunning(panel: IDockviewPanel): string | null {
  const s = missions.get()
  const missionId = Object.keys(s.panels).find((k) => s.panels[k] === panel.id)
  const m = missionId ? s.list.find((x) => x.id === missionId) : undefined
  if (m && isLive(m.status)) return `mission “${m.title}”`
  const run = runs.get().byPanel[panel.id]
  if (run && (run.status === 'running' || run.status === 'starting')) return `${run.runtimeId ? 'runtime' : 'task'} “${panel.title ?? panel.id}”`
  return null
}

/** Close tabs, asking first when any of them still runs something. */
export async function closeTabs(given: readonly IDockviewPanel[]): Promise<void> {
  // a copy: a group's own list shrinks as its panels close
  const panels = [...given]
  if (!panels.length) return
  const busy = panels.map(stillRunning).filter((x): x is string => !!x)
  if (busy.length) {
    const ok = await confirmAction({
      title: panels.length === 1 ? 'Close this tab?' : `Close ${panels.length} tabs?`,
      message: panels.length === 1 ? 'It still runs something, which stops when the tab closes.' : busy.length === 1 ? 'One of them still runs something, which stops when its tab closes.' : `${busy.length} of them still run something, which stops when their tabs close.`,
      removes: busy.map((b) => `Stops ${b}`),
      keeps: busy.some((b) => b.startsWith('mission')) ? ['Missions stay in the list and can be resumed'] : ['Runtimes and tasks can be started again'],
      confirmLabel: panels.length === 1 ? 'Close tab' : 'Close tabs',
      danger: true
    })
    if (!ok) return
  }
  for (const p of panels) p.api.close()
}

/** The right-click menu of a tab. `rename` starts renaming it in place. */
export function tabMenu(panel: IDockviewPanel, rename: () => void): MenuItem[] {
  const all = [...panel.api.group.panels]
  const at = all.indexOf(panel)
  const others = all.filter((p) => p !== panel)
  const right = all.slice(at + 1)
  return [
    { label: 'Rename…', run: rename },
    { type: 'separator' },
    { label: 'Close', icon: <X size={13} />, run: () => void closeTabs([panel]) },
    { label: 'Close others', disabled: !others.length, run: () => void closeTabs(others) },
    { label: 'Close tabs to the right', disabled: !right.length, run: () => void closeTabs(right) },
    { label: `Close all in this group (${all.length})`, run: () => void closeTabs(all) }
  ]
}

/** Whether a group's tab strip is wider than its header: then the strip hides tabs and the list button shows. */
function useOverflowing(group: DockviewGroupPanel, count: number): boolean {
  const [over, setOver] = useState(false)
  useLayoutEffect(() => {
    const strip = group.element.querySelector<HTMLElement>('.dv-tabs-container')
    if (!strip) return
    const check = (): void => setOver(strip.scrollWidth > strip.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(strip)
    // tabs renamed or retitled by their shell change the width without resizing the strip
    const mo = new MutationObserver(check)
    mo.observe(strip, { childList: true, subtree: true, characterData: true })
    return () => (ro.disconnect(), mo.disconnect())
  }, [group, count])
  return over
}

/** The group header's "all tabs" button: only while the tabs don't fit (a side list already shows them all). */
export function TabListButton({ group, side }: { group: DockviewGroupPanel; side: boolean }): React.JSX.Element | null {
  const [, rerender] = useState(0)
  useEffect(() => {
    const a = group.api.onDidActivePanelChange(() => rerender((n) => n + 1))
    const b = group.model.onDidAddPanel(() => rerender((n) => n + 1))
    const c = group.model.onDidRemovePanel(() => rerender((n) => n + 1))
    return () => (a.dispose(), b.dispose(), c.dispose())
  }, [group])
  const count = group.panels.length
  const over = useOverflowing(group, count)
  const [open, setOpen] = useState<DOMRect | null>(null)
  if (side || !over) return null
  return (
    <>
      <button
        className={`icon-btn tab-list-btn${open ? ' active' : ''}`}
        title={`All ${count} tabs in this group`}
        aria-label={`All ${count} tabs in this group`}
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={(e) => setOpen(e.currentTarget.getBoundingClientRect())}
      >
        <ChevronDown size={14} />
        <span className="tab-list-count">{count}</span>
      </button>
      {open && <TabList group={group} anchor={open} onClose={() => setOpen(null)} />}
    </>
  )
}

/** The dropdown: every tab with its status, the active one marked; a filter once there are many; close one or all. */
function TabList({ group, anchor, onClose }: { group: DockviewGroupPanel; anchor: DOMRect; onClose: () => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [, rerender] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: anchor.right, top: anchor.bottom + 4 })
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ left: Math.max(4, Math.min(anchor.right - r.width, window.innerWidth - r.width - 4)), top: anchor.bottom + 4 })
  }, [anchor])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    const d = group.model.onDidRemovePanel(() => (group.panels.length ? rerender((n) => n + 1) : onClose()))
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
      d.dispose()
    }
  }, [group, onClose])

  const all = group.panels
  const q = query.trim().toLowerCase()
  const shown = q ? all.filter((p) => (p.title ?? '').toLowerCase().includes(q)) : all
  const pick = (p: IDockviewPanel): void => {
    onClose()
    p.api.setActive()
    // the strip scrolls only as far as it must: bring the picked tab into view
    requestAnimationFrame(() => group.element.querySelector(`.dv-tab[data-tab-panel-id="${CSS.escape(p.id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
  return (
    <div className="ctx-backdrop" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())}>
      <div ref={ref} className="ctx-menu tab-list" role="menu" style={pos} onMouseDown={(e) => e.stopPropagation()}>
        <div className="ctx-header">Open tabs · {all.length}</div>
        {all.length > 8 && (
          <label className="tab-list-filter">
            <Search size={12} />
            <input
              autoFocus
              value={query}
              placeholder="Filter tabs"
              aria-label="Filter tabs"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && shown[0] && pick(shown[0])}
            />
          </label>
        )}
        <div className="tab-list-rows">
          {shown.map((p) => (
            <TabRow key={p.id} panel={p} active={group.activePanel === p} pick={() => pick(p)} />
          ))}
          {!shown.length && <div className="tab-list-empty">No tab matches “{query}”</div>}
        </div>
        <div className="ctx-sep" />
        <button className="ctx-item" role="menuitem" disabled={all.length < 2 || !group.activePanel} onClick={() => (onClose(), void closeTabs(all.filter((p) => p !== group.activePanel)))}>
          <span className="ctx-icon" />
          <span className="ctx-label">Close others</span>
        </button>
        <button className="ctx-item" role="menuitem" onClick={() => (onClose(), void closeTabs(all))}>
          <span className="ctx-icon"><X size={13} /></span>
          <span className="ctx-label">Close all tabs</span>
        </button>
      </div>
    </div>
  )
}

function TabRow({ panel, active, pick }: { panel: IDockviewPanel; active: boolean; pick: () => void }): React.JSX.Element {
  const run = useStore(runs, (s) => s.byPanel[panel.id])
  const mission = useStore(missions, (s) => {
    const id = Object.keys(s.panels).find((k) => s.panels[k] === panel.id)
    return id ? s.list.find((m) => m.id === id) : undefined
  })
  return (
    <div className={`tab-list-row${active ? ' active' : ''}`} role="menuitem" aria-current={active || undefined}>
      <button type="button" className="tab-list-pick" title={panel.title} onClick={pick}>
        <span className="ctx-icon">{mission ? <StatusDot signal={missionCardSignal(mission)} small /> : run ? <RunDot run={run} /> : panel.id.startsWith(TERMINAL_PREFIX) ? <SquareTerminal size={13} /> : null}</span>
        <span className="ctx-label">{panel.title}</span>
      </button>
      <button type="button" className="icon-btn tab-list-close" title={`Close ${panel.title}`} aria-label={`Close ${panel.title}`} onClick={() => void closeTabs([panel])}>
        <X size={12} />
      </button>
    </div>
  )
}
