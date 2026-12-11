import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import { ChevronDown, ChevronRight, Columns2, ExternalLink, FileDiff, GitCommitHorizontal, Files, ListChecks, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, RefreshCw, Rows2 } from 'lucide-react'
import { parseDiff, type DiffFile } from '../lib/diff'
import { DiffLines } from '../components/DiffTables'
import { ReviewCockpit } from '../components/ReviewCockpit'
import { ShipBar } from '../components/ShipBar'
import { PrShipBar } from '../components/PrShipBar'
import { PostReviewHost } from '../components/PostReviewDialog'
import { ReviewListResizer, reviewListWidth } from '../components/PaneResizer'
import { openFileAt, openInEditor } from '../lib/actions'
import { scrollToTop } from '../lib/scroll'
import { samePath } from '../lib/git'
import { readReviewDiff, targetOf, useReviewSource } from '../state/reviewTargets'
import type { ReviewTarget } from '@shared/types'
import { preferredEditor, updateSettings, workspace } from '../state/workspace'
import { reviewFocus } from '../state/focus'
import { isLive, missions } from '../state/missions'
import { useStore } from '../state/store'
import { Empty, Loading } from '../components/States'

const MAX_LINES = 3000

/** A Review tab's params: a target, or (in layouts saved before targets) only the mission's id. */
export type DiffPanelParams = { target?: ReviewTarget; missionId?: string; /** when set (a new stamp each time), the walkthrough opens on "Since last review" */ sinceReview?: number }

export function DiffPanel(props: IDockviewPanelProps<DiffPanelParams>): React.JSX.Element {
  const { target: t, missionId } = props.params
  const target = useMemo(() => targetOf({ target: t, missionId }), [t, missionId])
  return target ? <ReviewPanel {...props} target={target} /> : <div className="panel-page muted">This review no longer exists.</div>
}

function ReviewPanel(props: IDockviewPanelProps<DiffPanelParams> & { target: ReviewTarget }): React.JSX.Element {
  const { target } = props
  const source = useReviewSource(target)
  const mission = source?.mission
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [commitMsg, setCommitMsg] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  /** files the reviewer ticked as seen; kept for this tab only */
  const [viewed, setViewed] = useState<Set<string>>(new Set())
  const [showFiles, setShowFiles] = useState(true)
  /** bumped after every read of the diff, so the ship bar reads the branch again too */
  const [stamp, setStamp] = useState(0)
  const layout = useStore(workspace, (w) => w.diffLayout ?? 'split')
  const view = useStore(workspace, (w) => w.reviewView ?? 'walk')
  const focusOn = useStore(workspace, (w) => w.reviewFocus !== false)
  const listWidth = useStore(workspace, (w) => reviewListWidth(w.reviewListWidth))
  const [visible, setVisible] = useState(props.api.isVisible)
  const scroller = useRef<HTMLDivElement>(null)
  const editor = preferredEditor()

  useEffect(() => {
    const d = props.api.onDidVisibilityChange((e) => setVisible(e.isVisible))
    return () => d.dispose()
  }, [props.api])

  // the sidebars step aside only while this tab is on screen
  useEffect(() => {
    const id = props.api.id
    const dock = props.containerApi
    const on = focusOn && visible
    /** only a maximize this tab did is undone; one the user chose stays */
    let maximized = false
    if (on) {
      reviewFocus.set({ panel: id })
      // other splits (terminals next to it) step aside too
      const panel = dock.getPanel(id)
      if (panel && dock.groups.length > 1 && !dock.hasMaximizedGroup()) {
        dock.maximizeGroup(panel)
        maximized = true
      }
    }
    return () => {
      if (!on) return
      if (reviewFocus.get().panel === id) reviewFocus.set({ panel: null })
      if (maximized && dock.hasMaximizedGroup()) dock.exitMaximizedGroup()
    }
  }, [focusOn, visible, props.api.id, props.containerApi])

  const load = useCallback(async () => {
    setError('')
    try {
      setFiles(parseDiff(await readReviewDiff(target)))
      setStamp((n) => n + 1)
    } catch (e) {
      setFiles([])
      setError(clean(e))
    }
  }, [target])

  useEffect(() => void load(), [load])

  // asked again to open on "Since last review" (the tab was already open): read the diff again, the new commits are why
  const sinceAsked = props.params.sinceReview
  const firstAsk = useRef(sinceAsked)
  useEffect(() => {
    if (sinceAsked && sinceAsked !== firstAsk.current) void load()
  }, [sinceAsked, load])

  // an agent at work on this change (a follow-up after Send back, too) just finished: read the diff again
  const cwd0 = source?.mission ? source.cwd : undefined
  const agentHere = useStore(missions, (s) => !!cwd0 && s.list.some((m) => samePath(m.cwd, cwd0) && !m.explains && !m.eval && isLive(m.status)))
  const wasHere = useRef(agentHere)
  useEffect(() => {
    if (wasHere.current && !agentHere) void load()
    wasHere.current = agentHere
  }, [agentHere, load])

  // a done message fades after a while; errors stay until the next action
  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => setNotice(''), 8000)
    return () => window.clearTimeout(t)
  }, [notice])

  const totals = useMemo(() => (files ?? []).reduce((a, f) => ({ add: a.add + f.additions, del: a.del + f.deletions }), { add: 0, del: 0 }), [files])

  if (!source) return <div className="panel-page muted">This mission no longer exists.</div>
  const wt = mission?.worktree
  const { base, cwd } = source

  const act = async (label: string, fn: () => Promise<string | void>): Promise<void> => {
    setBusy(label)
    setNotice('')
    setError('')
    try {
      const out = await fn()
      setNotice(typeof out === 'string' && out.trim() ? out.trim().split('\n').slice(-3).join('\n') : `${label}: done`)
      await load()
    } catch (e) {
      setError(clean(e))
    } finally {
      setBusy('')
    }
  }

  const toggle = (set: React.Dispatch<React.SetStateAction<Set<string>>>, path: string): void =>
    set((s) => {
      const n = new Set(s)
      if (n.has(path)) n.delete(path)
      else n.add(path)
      return n
    })
  const markViewed = (path: string): void => {
    toggle(setViewed, path)
    // a file marked as seen folds away, like on GitHub
    setCollapsed((s) => (viewed.has(path) ? (s.delete(path), new Set(s)) : new Set(s).add(path)))
  }
  const jump = (path: string): void => {
    setCollapsed((s) => (s.has(path) ? (s.delete(path), new Set(s)) : s))
    requestAnimationFrame(() => scrollToTop(scroller.current?.querySelector(`[data-file="${CSS.escape(path)}"]`)))
  }
  const editorDiff = (f: DiffFile): void => {
    if (!editor?.canDiff || !base) return void openFileAt(`${cwd}/${f.path}`)
    void window.api.editors.diff(editor.id, cwd, base, f.path, f.oldPath)
  }

  return (
    <div className="diff-panel">
      <div className="diff-toolbar">
        {view === 'files' && <button
          className="icon-btn"
          title={showFiles ? 'Hide the file list' : 'Show the file list'}
          aria-label={showFiles ? 'Hide the file list' : 'Show the file list'}
          onClick={() => setShowFiles((v) => !v)}
        >
          {showFiles ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
        </button>}
        <div className="diff-title">
          <strong title={source.title}>{source.title}</strong>
          <span className="muted">
            {source.caption} · <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span> · {files?.length ?? 0} file{files?.length === 1 ? '' : 's'}
            {files && files.length > 0 && view === 'files' ? ` · ${viewed.size}/${files.length} viewed` : ''}
          </span>
        </div>
        <span className="spacer" />
        <div className="seg sm" role="group" aria-label="Review view">
          <button type="button" className={view === 'walk' ? 'on' : ''} aria-pressed={view === 'walk'} title="The change by what each part is for, with a verdict per part" onClick={() => updateSettings({ reviewView: 'walk' })}>
            <ListChecks size={13} /> Walkthrough
          </button>
          <button type="button" className={view === 'files' ? 'on' : ''} aria-pressed={view === 'files'} title="Every changed file, in path order" onClick={() => updateSettings({ reviewView: 'files' })}>
            <Files size={13} /> All files
          </button>
        </div>
        <div className="seg sm" role="group" aria-label="Diff layout">
          <button type="button" className={layout === 'split' ? 'on' : ''} aria-pressed={layout === 'split'} title="Side by side" onClick={() => updateSettings({ diffLayout: 'split' })}>
            <Columns2 size={13} /> Split
          </button>
          <button type="button" className={layout === 'unified' ? 'on' : ''} aria-pressed={layout === 'unified'} title="One column" onClick={() => updateSettings({ diffLayout: 'unified' })}>
            <Rows2 size={13} /> Unified
          </button>
        </div>
        <button
          className={`icon-btn${focusOn ? ' on' : ''}`}
          title={focusOn ? 'Focus is on: the sidebars hide while you review. Click to keep them.' : 'Focus: hide the sidebars while you review'}
          aria-label={focusOn ? 'Show the sidebars while reviewing' : 'Hide the sidebars while reviewing'}
          aria-pressed={focusOn}
          onClick={() => updateSettings({ reviewFocus: !focusOn })}
        >
          {focusOn ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button className="icon-btn" title="Refresh" aria-label="Refresh" disabled={!!busy} onClick={() => void load()}>
          <RefreshCw size={14} />
        </button>
        <button className="btn sm" title={`Open the ${wt ? 'worktree' : 'folder'} in ${editor?.name ?? 'your file manager'}`} onClick={() => void openInEditor(cwd, undefined, true)}>
          <ExternalLink size={13} /> Open in {editor?.name ?? 'folder'}
        </button>
        {mission && (
          <button className="btn sm" disabled={!!busy || !files?.length} onClick={() => setCommitMsg(commitMsg === null ? mission.title : null)}>
            <GitCommitHorizontal size={13} /> Commit
          </button>
        )}
      </div>
      {mission && wt && <ShipBar mission={mission} wt={wt} visible={visible} stamp={stamp} onChanged={() => void load()} onCommit={() => setCommitMsg((m) => m ?? mission.title)} />}
      {source?.pr && <PrShipBar source={source} visible={visible} stamp={stamp} onChanged={() => void load()} />}
      {source?.pr && <PostReviewHost source={source} files={files} />}
      {mission?.criteria && view === 'files' && (
        <details className="diff-criteria">
          <summary>Acceptance criteria</summary>
          <pre className="selectable">{mission.criteria}</pre>
        </details>
      )}
      {mission && commitMsg !== null && (
        <form
          className="diff-commit"
          onSubmit={(e) => {
            e.preventDefault()
            const msg = commitMsg.trim()
            if (!msg) return
            setCommitMsg(null)
            void act('Commit', () => window.api.git.commitAll(mission.cwd, msg))
          }}
        >
          <input autoFocus value={commitMsg} aria-label="Commit message" onChange={(e) => setCommitMsg(e.target.value)} placeholder="Commit message" />
          <button className="btn sm primary" type="submit">Commit all</button>
          <button className="btn sm ghost" type="button" onClick={() => setCommitMsg(null)}>Cancel</button>
        </form>
      )}
      {busy && <div className="diff-notice">{busy}…</div>}
      {notice && <pre className="diff-notice ok">{/^https?:\/\//.test(notice) ? <a onClick={() => void window.api.shell.openExternal(notice)}>{notice}</a> : notice}</pre>}
      {error && <pre className="diff-notice err">{error}</pre>}
      {view === 'walk' ? (
        files === null ? (
          <Loading what="Reading the diff…" />
        ) : (
          <ReviewCockpit source={source} files={files} layout={layout} sinceAsked={props.params.sinceReview} />
        )
      ) : (
      <div className="diff-body">
        {showFiles && files && files.length > 0 && (
          <nav className="diff-files" aria-label="Changed files" style={{ width: listWidth }}>
            {files.map((f) => {
              const slash = f.path.lastIndexOf('/')
              return (
                <button key={f.path} className={`diff-file-item${viewed.has(f.path) ? ' viewed' : ''}`} title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path} onClick={() => jump(f.path)}>
                  <span className={`diff-status ${f.status}`}>{f.status[0].toUpperCase()}</span>
                  <span className="diff-file-name">
                    {f.path.slice(slash + 1)}
                    {slash > 0 && <span className="diff-file-dir">{f.path.slice(0, slash)}</span>}
                  </span>
                  <span className="add">+{f.additions}</span>
                  <span className="del">−{f.deletions}</span>
                </button>
              )
            })}
          </nav>
        )}
        {showFiles && files && files.length > 0 && <ReviewListResizer />}
        <div className="diff-content" ref={scroller}>
          {files === null && <Loading what="Reading the diff…" />}
          {files?.length === 0 && !error && <Empty icon={<FileDiff size={20} />} title="No changes yet" hint="When the agent edits files, they show up here. Refresh after it finishes a turn." />}
          {(files ?? []).map((f) => {
            const big = f.lines.length > MAX_LINES && !expanded.has(f.path)
            const closed = collapsed.has(f.path)
            return (
              <section key={f.path} data-file={f.path} className="diff-section">
                <header className="diff-file-head">
                  <button className="icon-btn" title={closed ? 'Expand' : 'Collapse'} aria-label={closed ? 'Expand file' : 'Collapse file'} aria-expanded={!closed} onClick={() => toggle(setCollapsed, f.path)}>
                    {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  </button>
                  <span className={`diff-status ${f.status}`}>{f.status}</span>
                  <span className="mono diff-file-path" title={f.path}>{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</span>
                  <span className="add">+{f.additions}</span>
                  <span className="del">−{f.deletions}</span>
                  <span className="spacer" />
                  <label className="check diff-viewed">
                    <input type="checkbox" checked={viewed.has(f.path)} onChange={() => markViewed(f.path)} />
                    <span>Viewed</span>
                  </label>
                  {f.status !== 'deleted' && (
                    <>
                      {editor?.canDiff && base && !f.binary && (
                        <button className="btn sm ghost" title={`Open this file's diff in ${editor.name}`} onClick={() => editorDiff(f)}>
                          <FileDiff size={12} /> Diff in {editor.name}
                        </button>
                      )}
                      <button className="icon-btn" title={`Open the file${editor ? ` in ${editor.name}` : ''}`} aria-label="Open the file" onClick={() => void openFileAt(`${cwd}/${f.path}`, firstChange(f))}>
                        <ExternalLink size={13} />
                      </button>
                    </>
                  )}
                </header>
                {closed ? null : f.binary ? (
                  <div className="muted pad">Binary file</div>
                ) : big ? (
                  <button className="btn sm big-diff" onClick={() => setExpanded((s) => new Set(s).add(f.path))}>
                    Show {f.lines.length} lines
                  </button>
                ) : (
                  <DiffLines lines={f.lines} layout={layout} open={(n) => void openFileAt(`${cwd}/${f.path}`, n)} />
                )}
              </section>
            )
          })}
        </div>
      </div>
      )}
    </div>
  )
}

/** where the first change is, so "open file" lands on it */
const firstChange = (f: DiffFile): number | undefined => f.lines.find((l) => l.kind === 'add' || l.kind === 'del')?.newNo ?? f.lines.find((l) => l.newNo)?.newNo

function clean(e: unknown): string {
  return String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')
}
