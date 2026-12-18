import { useEffect, useState } from 'react'
import type { NoteMeta } from '@shared/types'
import { SPEC_STATUSES, type SpecInfo } from '@shared/specs'
import { specSignal } from '@shared/status'
import { FileText, Factory, FolderOpen, Plus, Rocket, SendHorizontal, Trash2 } from 'lucide-react'
import { activeTerminalId, openPanel } from '../dock/dockApi'
import { focusTerminal, writeToTerminal } from '../lib/terminals'
import { basename } from '../lib/paths'
import { confirmDelete, showNotice } from '../lib/removals'
import { openNewMission } from './MissionsView'
import { openNewRun } from './FactoryView'
import { bumpNotes, notesVersion } from '../state/notes'
import { bumpSpecs, checkFinished, finishedSpecs, specJobs } from '../state/specs'
import { StatusDot } from './StatusDot'
import { toast } from './Toast'
import { useStore } from '../state/store'
import { workspace } from '../state/workspace'
import { showContextMenu } from './ContextMenu'
import { ago } from './MissionCard'
import { ViewShell } from './RuntimesView'

export function openNote(n: { path: string; title: string }): void {
  openPanel('note', `note:${n.path}`, n.title, { path: n.path })
}

/** A spec opens in the note editor with its own toolbar (state/specs.ts, components/SpecTools.tsx). */
export function openSpec(root: string, s: { path: string; title: string }): void {
  openPanel('note', `spec:${s.path}`, s.title, { path: s.path, spec: root })
}

/**
 * Make it a spec: the note moves into the project's .sldev/specs (front matter added, its text kept), and the note
 * goes to the trash once the spec is written.
 */
export async function noteToSpec(root: string, n: { path: string; title: string }): Promise<void> {
  const text = await window.api.notes.read(n.path)
  const path = await window.api.specs.create(root, n.title, `---\nstatus: draft\n---\n\n${/^#\s/m.test(text) ? text : `# ${n.title}\n\n${text}`}`)
  await window.api.notes.remove(n.path)
  bumpNotes()
  bumpSpecs()
  openSpec(root, { path, title: n.title })
  toast('Moved into .sldev/specs: commit it so agents and teammates see it')
}

/** A note's text without its title heading. */
async function noteBody(path: string): Promise<string> {
  return (await window.api.notes.read(path)).replace(/^#.*\n+/, '').trim()
}

export async function sendNoteToTerminal(path: string): Promise<boolean> {
  const id = activeTerminalId()
  if (!id) {
    showNotice('No terminal selected', 'Click into a terminal first, then paste the note into it. To hand it to an agent with its own settings, use Mission or Factory.')
    return false
  }
  const text = await noteBody(path)
  // bracketed paste so multi-line text lands as one input in shells and agent CLIs
  writeToTerminal(id, `\x1b[200~${text}\x1b[201~`)
  focusTerminal(id)
  return true
}

/** The New mission form with the note as its brief: pick the agent, model, effort, mode and kind there. */
export async function missionFromNote(path: string, title: string): Promise<void> {
  const brief = await noteBody(path)
  if (!brief) return void showNotice('The note is empty', 'Write what the agent should do, then start a mission from it.')
  openNewMission({ brief, title })
}

/** The New factory run form with the note as what to build: recipe, agents and models per stage are chosen there. */
export async function factoryFromNote(path: string, title: string): Promise<void> {
  const body = await noteBody(path)
  if (!body && !title.trim()) return void showNotice('The note is empty', 'Write what the factory should build, then run a recipe from it.')
  // the title leads, so the branch and the run's name come from it
  openNewRun({ intent: body.toLowerCase().startsWith(title.trim().toLowerCase()) ? body : [title.trim(), body].filter(Boolean).join('\n\n') })
}

export function NotesView(): React.JSX.Element {
  const root = useStore(workspace, (w) => w.rootFolder)
  const version = useStore(notesVersion, (s) => s.v)
  const specsV = useStore(specJobs, (s) => s.v)
  const edits = useStore(specJobs, (s) => s.jobs.filter((j) => j.kind === 'edit' && j.status === 'ready').map((j) => j.path).join('\n'))
  const finished = useStore(finishedSpecs, (s) => s.paths)
  const [specs, setSpecs] = useState<SpecInfo[]>([])
  const [project, setProject] = useState<NoteMeta[]>([])
  const [global, setGlobal] = useState<NoteMeta[]>([])
  const [filter, setFilter] = useState('')
  const [creating, setCreating] = useState<null | 'project' | 'global' | 'spec'>(null)
  const [title, setTitle] = useState('')

  useEffect(() => {
    void window.api.notes.list(null).then(setGlobal)
    if (root) void window.api.notes.list(root).then(setProject)
    else setProject([])
  }, [root, version])

  // specs are files in the repository: listed again on focus too, since git or an agent may have changed them
  useEffect(() => {
    if (!root) return setSpecs([])
    const load = (): void => void window.api.specs.list(root).then(setSpecs, () => setSpecs([]))
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [root, specsV])
  // a building spec whose issues are all closed offers Done
  useEffect(() => {
    if (root && specs.some((sp) => sp.status === 'building')) void checkFinished(root, specs)
  }, [root, specs])

  const create = async (): Promise<void> => {
    if (creating === 'spec') {
      if (!root) return
      const t = title.trim() || 'Untitled spec'
      const path = await window.api.specs.create(root, t)
      setCreating(null)
      setTitle('')
      bumpSpecs()
      openSpec(root, { path, title: t })
      return
    }
    const scope = creating === 'project' ? root : null
    const path = await window.api.notes.create(scope, title.trim() || 'Untitled')
    setCreating(null)
    setTitle('')
    bumpNotes()
    openNote({ path, title: title.trim() || 'Untitled' })
  }

  const f = filter.toLowerCase()
  const section = (label: string, list: NoteMeta[], scope: 'project' | 'global'): React.JSX.Element => (
    <>
      <div className="section-label pad row-label">
        <span>{label}</span>
        <button className="icon-btn" title="New note" aria-label="New note" onClick={() => setCreating(scope)}><Plus size={13} /></button>
        <button className="icon-btn" title="Open notes folder" aria-label="Open notes folder" onClick={() => void window.api.notes.openFolder(scope === 'project' ? root : null)}><FolderOpen size={13} /></button>
      </div>
      {creating === scope && (
        <form className="note-new" onSubmit={(e) => (e.preventDefault(), void create())}>
          <input autoFocus placeholder="Note title" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setCreating(null)} onBlur={() => !title && setCreating(null)} />
        </form>
      )}
      {list.filter((n) => !f || n.title.toLowerCase().includes(f)).map((n) => (
        <div
          key={n.path}
          className="rt-row note-row"
          onClick={() => openNote(n)}
          onContextMenu={(e) =>
            showContextMenu(e, [
              { label: 'Open', run: () => openNote(n) },
              { label: 'Paste into active terminal', icon: <SendHorizontal size={13} />, run: () => void sendNoteToTerminal(n.path) },
              { label: 'Start a mission from it…', icon: <Rocket size={13} />, disabled: !root, run: () => void missionFromNote(n.path, n.title) },
              { label: 'Run a factory recipe from it…', icon: <Factory size={13} />, disabled: !root, run: () => void factoryFromNote(n.path, n.title) },
              { label: 'Make it a spec', icon: <FileText size={13} />, disabled: !root, run: () => root && void noteToSpec(root, n).catch((e: Error) => toast(e.message, 5000, 'error')) },
              { type: 'separator' },
              { label: 'Delete (to trash)', icon: <Trash2 size={13} />, run: () => void window.api.notes.remove(n.path).then(bumpNotes) }
            ])
          }
        >
          <div className="rt-main">
            <div className="rt-name">{n.title}</div>
            <div className="rt-meta">{ago(n.mtime)}</div>
          </div>
        </div>
      ))}
      {!list.length && creating !== scope && <div className="muted-note">No notes yet.</div>}
    </>
  )

  const removeSpec = async (r: string, sp: SpecInfo): Promise<void> => {
    if (!(await confirmDelete('spec', sp.title, { note: `${sp.rel} goes to the trash. Issues and cards made from it stay.` }))) return
    await window.api.specs.remove(r, sp.path)
    bumpSpecs()
  }
  const specSection = (r: string): React.JSX.Element => (
    <>
      <div className="section-label pad row-label" title="Specs: a feature thought through before it becomes issues, in .sldev/specs of the project (committed)">
        <span>Specs</span>
        <button className="icon-btn" title="New spec" aria-label="New spec" onClick={() => setCreating('spec')}><Plus size={13} /></button>
      </div>
      {creating === 'spec' && (
        <form className="note-new" onSubmit={(e) => (e.preventDefault(), void create())}>
          <input autoFocus placeholder="What the spec is about" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setCreating(null)} onBlur={() => !title && setCreating(null)} />
        </form>
      )}
      {specs.filter((sp) => !f || sp.title.toLowerCase().includes(f)).map((sp) => {
        const made = sp.issues.length ? sp.issues.map((n) => `#${n}`).join(' ') : sp.cards.length ? `cards ${sp.cards.map((n) => `#${n}`).join(' ')}` : ''
        return (
          <div
            key={sp.path}
            className="rt-row note-row spec-row"
            data-testid="spec-row"
            onClick={() => openSpec(r, sp)}
            onContextMenu={(e) =>
              showContextMenu(e, [
                { label: 'Open', run: () => openSpec(r, sp) },
                { type: 'separator' },
                { label: 'Delete (to trash)', icon: <Trash2 size={13} />, run: () => void removeSpec(r, sp) }
              ])
            }
          >
            <div className="rt-main">
              <div className="rt-name">{sp.title}</div>
              <div className="rt-meta">
                <StatusDot signal={specSignal(sp.status)} small title={SPEC_STATUSES.find((x) => x.id === sp.status)?.hint} />
                <span>{specSignal(sp.status).label}</span>
                {made && <span>· {made}</span>}
                {sp.status === 'building' && finished.includes(sp.path) && <span className="spec-flag" title="Everything it was split into is finished: open it to mark it done">· all finished</span>}
                {edits.split('\n').includes(sp.path) && <span className="spec-flag" title="A mission's closing step proposed an edit: open it to take the parts in">· edit proposed</span>}
              </div>
            </div>
          </div>
        )
      })}
      {!specs.length && creating !== 'spec' && <div className="muted-note">No specs yet: think a feature through here before it becomes issues.</div>}
    </>
  )

  return (
    <ViewShell
      title="Notes"
      actions={
        <button className="icon-btn" title="New note" aria-label="New note" onClick={() => setCreating(root ? 'project' : 'global')}>
          <Plus size={14} />
        </button>
      }
    >
      <div className="view-filter">
        <input placeholder="Filter notes" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="view-scroll">
        {root && specSection(root)}
        {root && section(basename(root), project, 'project')}
        {section('Global', global, 'global')}
      </div>
    </ViewShell>
  )
}
