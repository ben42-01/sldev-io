import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Copy, FolderOpen, RotateCw, ScrollText, Trash2 } from 'lucide-react'
import { LOG_KEEP_DAYS, logEntries, type LogFiles, type LogName } from '@shared/errorLog'
import { formatBytes } from '@shared/stalls'
import { createStore, useStore } from '../state/store'
import { confirmAction, Modal } from './Modal'
import { Empty, ErrorBanner, Loading } from './States'

const open = createStore<{ tab: LogName | null }>({ tab: null })

/** The log viewer: errors.log and stalls.log from the data folder, newest first. */
export function openLogs(tab: LogName = 'errors'): void {
  open.set({ tab })
}

export function LogsHost(): React.JSX.Element | null {
  const tab = useStore(open, (s) => s.tab)
  if (!tab) return null
  return <LogsDialog initial={tab} onClose={() => open.set({ tab: null })} />
}

const TABS: { id: LogName; label: string; hint: string }[] = [
  { id: 'errors', label: 'Errors', hint: 'Failed calls, uncaught errors, a crashed window' },
  { id: 'stalls', label: 'Freezes', hint: 'Moments the app stopped responding, with what ran just before' }
]

function LogsDialog({ initial, onClose }: { initial: LogName; onClose: () => void }): React.JSX.Element {
  const [tab, setTab] = useState(initial)
  const [logs, setLogs] = useState<LogFiles | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [copied, setCopied] = useState(false)

  const load = useCallback((): void => {
    setError('')
    window.api.app.logs().then(setLogs, (e: unknown) => setError(String(e)))
  }, [])
  useEffect(load, [load])

  const entries = useMemo(() => (logs ? logEntries(logs[tab].text, filter) : []), [logs, tab, filter])
  const copy = (): void => {
    void window.api.clipboard.writeText(entries.join('\n')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const clear = async (): Promise<void> => {
    const ok = await confirmAction({
      title: 'Clear the logs?',
      message: 'Deletes errors.log and stalls.log from the data folder.',
      removes: ['Every error and freeze noted so far, from both logs'],
      keeps: ["This session's list in Copy diagnostics"],
      confirmLabel: 'Clear logs',
      danger: true
    })
    if (!ok) return
    await window.api.app.clearLogs()
    load()
  }

  return (
    <Modal
      title={
        <>
          <ScrollText size={14} /> Logs
        </>
      }
      size="lg"
      onClose={onClose}
      footerNote={`Kept on this computer only: about 2 MB per log at most, deleted after ${LOG_KEEP_DAYS} days without new entries. Home folder shown as ~, secrets masked.`}
      footer={
        <>
          <button type="button" className="btn danger" disabled={!logs || (!logs.errors.bytes && !logs.stalls.bytes)} onClick={() => void clear()}>
            <Trash2 size={13} /> Clear logs
          </button>
          <button type="button" className="btn" onClick={() => void window.api.app.openDataFolder()}>
            <FolderOpen size={13} /> Open data folder
          </button>
          <button type="button" className="btn primary" disabled={!entries.length} onClick={copy} data-autofocus>
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : filter ? `Copy ${entries.length} shown` : 'Copy'}
          </button>
        </>
      }
    >
      <div className="logs">
        <div className="logs-bar">
          <div className="seg sm" role="group" aria-label="Log">
            {TABS.map((t) => (
              <button key={t.id} type="button" className={tab === t.id ? 'on' : ''} aria-pressed={tab === t.id} title={t.hint} onClick={() => setTab(t.id)}>
                {t.label}
                {logs ? <span className="logs-size">{!logs[t.id].bytes ? 'empty' : logs[t.id].bytes < 1024 ? `${logs[t.id].bytes} B` : formatBytes(logs[t.id].bytes)}</span> : null}
              </button>
            ))}
          </div>
          <input className="input logs-filter" type="search" placeholder="Filter, e.g. git:prWorktree" aria-label="Filter the log" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="btn ghost sm icon" title="Read the logs again" aria-label="Read the logs again" onClick={load}>
            <RotateCw size={13} />
          </button>
        </div>
        {error ? (
          <ErrorBanner onRetry={load}>Couldn't read the logs: {error}</ErrorBanner>
        ) : !logs ? (
          <Loading what="Reading the logs…" />
        ) : !entries.length ? (
          <Empty
            icon={<ScrollText size={18} />}
            title={filter ? 'Nothing matches the filter' : tab === 'errors' ? 'No errors noted' : 'No freezes noted'}
            hint={filter ? undefined : TABS.find((t) => t.id === tab)!.hint + ' show up here.'}
          />
        ) : (
          <pre className="logs-text" aria-label={`${tab} log, newest first`}>
            {entries.join('\n')}
          </pre>
        )}
      </div>
    </Modal>
  )
}
