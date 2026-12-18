import { useEffect, useMemo, useState } from 'react'
import { Bot, Check, CheckCheck, ChevronDown, ListTree, LoaderCircle, Sparkles, Wand2, X } from 'lucide-react'
import { allAgents } from '@shared/agents'
import { applyPart, parseSpec, specParts, SPEC_STATUSES, type SpecPart, type SpecStatus, type SplitItem } from '@shared/specs'
import { specSignal } from '@shared/status'
import { checkFinished, createSplit, dismissSpecJob, editSpec, markSpecDone, runSpecHelper, setSpecMeta, useSpecFinished, useSpecJob, type SpecHelper, type SpecJob } from '../state/specs'
import { board } from '../state/board'
import { useStore } from '../state/store'
import { workspace } from '../state/workspace'
import { getAgent } from '../state/agents'
import { showContextMenu } from './ContextMenu'
import { StatusDot } from './StatusDot'
import { toast } from './Toast'

/**
 * A spec's own toolbar and the results of its helpers (src/state/specs.ts), shown in the note editor when the file is a
 * spec: its status, Draft / Refine / Split with an agent, the agent's version as parts to take in one by one, and the
 * split's items to edit before they're created.
 */
export function SpecToolbar({ root, path, text }: { root: string; path: string; text: string }): React.JSX.Element {
  const job = useSpecJob(path)
  const [agent, setAgent] = useState(() => workspace.get().defaultAgent)
  const linked = useStore(board, (b) => !!b.settings.find((s) => s.root === root)?.tracker)
  const meta = parseSpec(text).meta
  const status = meta.status
  const busy = job?.status === 'writing'
  const finished = useSpecFinished(path)
  const made = `${meta.issues.join()}|${meta.cards.join()}`
  useEffect(() => {
    // not before the file is read: an empty text reads as a draft
    if (!text) return
    void checkFinished(root, [{ path, status, issues: made.split('|')[0].split(',').filter(Boolean).map(Number), cards: made.split('|')[1].split(',').filter(Boolean).map(Number) }])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, path, status, made, !text])
  const run = (kind: SpecHelper): void => {
    void runSpecHelper(root, path, kind, { agent }).catch((e: Error) => toast(e.message, 5000, 'error'))
  }
  const pick = (e: React.MouseEvent): void =>
    showContextMenu(e, [
      { type: 'header', label: 'Agent for Draft, Refine and Split' },
      ...allAgents(workspace.get().customAgents)
        .filter((a) => a.canPrint)
        .map((a) => ({ label: a.name, icon: <Bot size={13} />, run: () => setAgent(a.id) }))
    ])
  return (
    <div className="note-send spec-tools" role="group" aria-label="Spec">
      <label className="spec-status" title={SPEC_STATUSES.find((s) => s.id === status)?.hint}>
        <StatusDot signal={specSignal(status)} small title="" />
        <select aria-label="Spec status" value={status} onChange={(e) => void setSpecMeta(root, path, { status: e.target.value as SpecStatus })}>
          {SPEC_STATUSES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {finished && status === 'building' && (
        <button className="btn sm primary" data-testid="spec-done" title={`Everything it was split into is finished: ${meta.issues.length ? 'its issues are closed' : 'its cards are Done'}. Set the status to Done?`} onClick={() => void markSpecDone(root, path)}>
          <CheckCheck size={12} /> <span className="btn-text">Mark done</span>
        </button>
      )}
      <button className="btn sm" disabled={busy} title="An agent reads the code and writes the spec from what is here; you take its version in section by section" aria-label="Draft the spec with an agent" onClick={() => run('draft')}>
        <Sparkles size={12} /> <span className="btn-text">Draft</span>
      </button>
      <button className="btn sm" disabled={busy} title="An agent answers the open questions it can, flags the ones only you can, and checks the spec against the code" aria-label="Refine the spec with an agent" onClick={() => run('refine')}>
        <Wand2 size={12} /> <span className="btn-text">Refine</span>
      </button>
      <button
        className="btn sm"
        disabled={busy || status !== 'agreed'}
        title={status !== 'agreed' ? 'Set the status to Agreed first: only a settled spec is split' : linked ? 'An agent proposes ordered issues; you edit them, then create them on GitHub as proposed' : 'An agent proposes ordered stories; you edit them, then add them to the board\'s Proposed column'}
        aria-label={linked ? 'Split into issues' : 'Split into stories'}
        onClick={() => run('split')}
      >
        <ListTree size={12} /> <span className="btn-text">{linked ? 'Split into issues' : 'Split into stories'}</span>
      </button>
      <button className="btn sm ghost" title="Pick the agent that drafts, refines and splits" aria-label="Pick the agent" onClick={pick}>
        {getAgent(agent).name} <ChevronDown size={12} />
      </button>
    </div>
  )
}

/** Under the toolbar: what a helper is doing, its version as parts, or its split's items. */
export function SpecHelperBar({ root, path, text }: { root: string; path: string; text: string }): React.JSX.Element | null {
  const job = useSpecJob(path)
  if (!job) return null
  const who = getAgent(job.agent).name
  if (job.status === 'writing') {
    const doing = job.kind === 'draft' ? 'drafting the spec' : job.kind === 'split' ? 'splitting the spec' : 'refining the spec'
    return (
      <div className="spec-bar" data-testid="spec-helper">
        <LoaderCircle size={13} className="spin" /> {who} is {doing}. You can keep editing; its version comes in as changes to take one by one.
      </div>
    )
  }
  if (job.status === 'failed') {
    return (
      <div className="spec-bar failed" data-testid="spec-helper">
        <span>{job.note}.</span>
        <span className="spacer" />
        <button className="icon-btn" title="Dismiss" aria-label="Dismiss" onClick={() => dismissSpecJob(job.id)}>
          <X size={13} />
        </button>
      </div>
    )
  }
  return job.kind === 'split' ? <SplitItems root={root} path={path} job={job} /> : <SpecParts root={root} path={path} text={text} job={job} />
}

function partKey(p: SpecPart): string {
  return `${p.kind}:${p.heading}`
}

function SpecParts({ root, path, text, job }: { root: string; path: string; text: string; job: SpecJob }): React.JSX.Element {
  const [skipped, setSkipped] = useState<string[]>([])
  const proposed = job.text ?? ''
  // compared with what the editor holds now, so a part taken in (or typed in by hand) drops off the list
  const parts = useMemo(() => specParts(text, proposed).filter((p) => !skipped.includes(partKey(p))), [text, proposed, skipped])
  const take = (p: SpecPart): void => {
    void editSpec(root, path, (t) => {
      const r = applyPart(t, p, proposed)
      if (!r.applied) toast(`"${p.heading || 'The top'}" was renamed or removed meanwhile; not taken in`, 4000, 'error')
      return r.text
    })
  }
  const takeAll = (): void => {
    void editSpec(root, path, (t) => parts.reduce((acc, p) => applyPart(acc, p, proposed).text, t))
  }
  const who = getAgent(job.agent).name
  return (
    <div className="spec-parts" data-testid="spec-parts">
      <div className="spec-bar">
        <span>
          {parts.length ? `${who}'s ${job.kind === 'draft' ? 'draft' : job.kind === 'edit' ? `proposed edit${job.from ? `, from "${job.from}"` : ''}` : 'refinement'}: ${parts.length} section${parts.length === 1 ? '' : 's'} to look at` : `${who}'s version is all taken in or skipped.`}
        </span>
        <span className="spacer" />
        {parts.length > 1 && (
          <button className="btn sm" onClick={takeAll}>
            <Check size={12} /> Take all
          </button>
        )}
        <button className="icon-btn" title="Close" aria-label="Close the agent's version" onClick={() => dismissSpecJob(job.id)}>
          <X size={13} />
        </button>
      </div>
      {parts.map((p) => (
        <div key={partKey(p)} className={`spec-part ${p.kind}`} data-testid="spec-part">
          <div className="spec-part-head">
            <span className="spec-part-kind">{p.kind === 'added' ? 'New' : p.kind === 'removed' ? 'Removed' : 'Changed'}</span>
            <span className="spec-part-title">{p.heading || 'Above the first heading'}</span>
            <span className="spacer" />
            <button className="btn sm" onClick={() => take(p)} aria-label={`Take in ${p.heading || 'the top'}`}>
              <Check size={12} /> {p.kind === 'removed' ? 'Remove' : 'Take in'}
            </button>
            <button className="btn sm ghost" onClick={() => setSkipped((s) => [...s, partKey(p)])} aria-label={`Skip ${p.heading || 'the top'}`}>
              Skip
            </button>
          </div>
          {p.kind !== 'removed' && <pre className="spec-part-text">{p.after.trim()}</pre>}
          {p.kind !== 'added' && (
            <details className="spec-part-before">
              <summary>{p.kind === 'removed' ? 'What goes' : 'What it says now'}</summary>
              <pre className="spec-part-text">{p.before.trim()}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  )
}

function SplitItems({ root, path, job }: { root: string; path: string; job: SpecJob }): React.JSX.Element {
  const linked = useStore(board, (b) => !!b.settings.find((s) => s.root === root)?.tracker)
  const [items, setItems] = useState<Array<SplitItem & { keep: boolean }>>(() => (job.items ?? []).map((i) => ({ ...i, keep: true })))
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const kept = items.filter((i) => i.keep)
  const edit = (n: number, patch: Partial<SplitItem & { keep: boolean }>): void => setItems((list) => list.map((x, i) => (i === n ? { ...x, ...patch } : x)))
  const create = async (): Promise<void> => {
    setCreating(true)
    setError('')
    // `after` names items by the agent's titles or positions: resolve those on the list as proposed, then renumber to
    // the kept items, so a renamed or dropped item doesn't lose (or shift) what the others wait for
    const orig = job.items ?? []
    const pos = items.map((x, i) => (x.keep ? items.slice(0, i).filter((y) => y.keep).length + 1 : 0))
    const list = items.flatMap(({ keep, ...it }, i) => {
      if (!keep) return []
      const after = (orig[i]?.after ?? []).flatMap((a) => {
        const j = typeof a === 'number' ? a - 1 : orig.findIndex((o, k) => k < i && o.title.toLowerCase() === a.toLowerCase())
        return j >= 0 && j < i && pos[j] ? [pos[j]] : []
      })
      return [{ ...it, after }]
    })
    const r = await createSplit(root, path, list)
    setCreating(false)
    if (r.error) {
      setError(`${r.made.length ? `Created ${r.made.map((n) => `#${n}`).join(', ')}, then: ` : ''}${r.error}`)
      return
    }
    toast(r.target === 'issues' ? `Created ${r.made.map((n) => `#${n}`).join(', ')} as proposed: make them ready on GitHub or the board` : `Added cards ${r.made.map((n) => `#${n}`).join(', ')} to Proposed`, 5000)
    dismissSpecJob(job.id)
  }
  return (
    <div className="spec-parts" data-testid="spec-split">
      <div className="spec-bar">
        <span>
          {getAgent(job.agent).name} proposes {items.length} item{items.length === 1 ? '' : 's'}, in build order. Edit the titles, untick what you don't want, then{' '}
          {linked ? 'create them as GitHub issues labelled proposed.' : 'add them to the board\'s Proposed column.'} Making them ready stays yours.
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Discard the proposal" aria-label="Discard the proposal" onClick={() => dismissSpecJob(job.id)}>
          <X size={13} />
        </button>
      </div>
      {items.map((it, n) => (
        <div key={n} className={`spec-part${it.keep ? '' : ' dropped'}`} data-testid="split-item">
          <div className="spec-part-head">
            <input type="checkbox" checked={it.keep} aria-label={`Keep ${it.title}`} onChange={(e) => edit(n, { keep: e.target.checked })} />
            <span className="spec-part-kind">{n + 1}</span>
            <input className="spec-item-title" value={it.title} aria-label={`Title of item ${n + 1}`} onChange={(e) => edit(n, { title: e.target.value })} />
          </div>
          <div className="spec-item-meta">
            {it.section && <span>Spec: {it.section}</span>}
            {!!it.after?.length && <span>After: {it.after.join(', ')}</span>}
            {!!it.labels.length && <span>{it.labels.join(', ')}</span>}
          </div>
          <details className="spec-part-before">
            <summary>Details</summary>
            <textarea className="spec-item-details" value={it.details} aria-label={`Details of item ${n + 1}`} onChange={(e) => edit(n, { details: e.target.value })} rows={8} />
          </details>
        </div>
      ))}
      {error && <div className="form-error pad">{error}</div>}
      <div className="spec-bar end">
        <span className="spacer" />
        <button className="btn primary sm" disabled={creating || !kept.length || kept.some((i) => !i.title.trim())} onClick={() => void create()}>
          {creating ? <LoaderCircle size={12} className="spin" /> : <ListTree size={12} />} {linked ? `Create ${kept.length} issue${kept.length === 1 ? '' : 's'} on GitHub` : `Add ${kept.length} card${kept.length === 1 ? '' : 's'} to Proposed`}
        </button>
      </div>
    </div>
  )
}
