import { useEffect, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import { EditorView, basicSetup } from 'codemirror'
import { Compartment } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { oneDark } from '@codemirror/theme-one-dark'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { Columns2, Eye, Factory, Pencil, Rocket, SendHorizontal } from 'lucide-react'
import { factoryFromNote, missionFromNote, sendNoteToTerminal } from '../components/NotesView'
import { bumpNotes } from '../state/notes'
import { bumpSpecs, registerSpecEditor } from '../state/specs'
import { SpecHelperBar, SpecToolbar } from '../components/SpecTools'
import { appearance } from '../lib/theme'
import { parseSpec } from '@shared/specs'

const base = {
  '&': { height: '100%', backgroundColor: 'var(--bg)', fontSize: '13.5px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
  '.cm-content': { padding: '16px 0', maxWidth: '860px' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', border: 'none', color: 'var(--fg-subtle)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--tint)' },
  '&.cm-focused': { outline: 'none' }
}
// oneDark brings the dark syntax colours; the light theme keeps CodeMirror's default (light) highlighting
const darkTheme = [EditorView.theme(base, { dark: true }), oneDark]
const lightTheme = [EditorView.theme(base, { dark: false })]
const themeFor = (t: 'dark' | 'light'): typeof darkTheme | typeof lightTheme => (t === 'light' ? lightTheme : darkTheme)

type Mode = 'edit' | 'split' | 'preview'

/** A note, or a spec when `spec` is set (the project root): same editor, the spec's file in .sldev/specs and its own toolbar. */
export function NotePanel(props: IDockviewPanelProps<{ path: string; spec?: string }>): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [saved, setSaved] = useState(true)
  const [mode, setMode] = useState<Mode>('edit')
  const [error, setError] = useState('')
  const path = props.params.path
  const spec = props.params.spec
  const io = spec
    ? { read: () => window.api.specs.read(spec, path), write: (t: string) => window.api.specs.write(spec, path, t), bump: bumpSpecs }
    : { read: () => window.api.notes.read(path), write: (t: string) => window.api.notes.write(path, t), bump: bumpNotes }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: string | null = null
    const flush = (): void => {
      if (pending === null) return
      const t = pending
      pending = null
      void io.write(t).then(() => {
        setSaved(true)
        const title = /^#\s+(.+)$/m.exec(t)?.[1]?.trim()
        if (title) props.api.setTitle(title)
        io.bump()
      }, (e) => setError(String(e)))
    }
    const themeSlot = new Compartment()
    const stopTheme = appearance.subscribe(() => view.current?.dispatch({ effects: themeSlot.reconfigure(themeFor(appearance.get().theme)) }))
    let unregister = (): void => undefined
    void io.read().then(
      (doc) => {
        setText(doc)
        view.current = new EditorView({
          doc,
          parent: host.current!,
          extensions: [
            basicSetup,
            markdown({ codeLanguages: languages }),
            themeSlot.of(themeFor(appearance.get().theme)),
            EditorView.lineWrapping,
            EditorView.updateListener.of((u) => {
              if (!u.docChanged) return
              const t = u.state.doc.toString()
              setText(t)
              setSaved(false)
              pending = t
              clearTimeout(timer)
              timer = setTimeout(flush, 600)
            })
          ]
        })
        const v = view.current
        // Draft/Refine parts and the status picker change the spec through the editor, so they save like typing
        if (spec) unregister = registerSpecEditor(path, { get: () => v.state.doc.toString(), set: (t) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t } }) })
      },
      () => setError(spec ? 'This spec no longer exists.' : 'This note no longer exists.')
    )
    const active = props.api.onDidActiveChange((e) => e.isActive && view.current?.focus())
    return () => {
      clearTimeout(timer)
      flush()
      unregister()
      active.dispose()
      stopTheme()
      view.current?.destroy()
      view.current = null
    }
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps

  // a spec's front matter is the app's, not part of what it says (and `status: x` over `---` would render as a heading)
  const shown = spec && text !== null ? parseSpec(text).body : text
  const html = mode !== 'edit' && shown !== null ? DOMPurify.sanitize(marked.parse(shown, { async: false }) as string) : ''

  return (
    <div className="note-panel">
      <div className="note-toolbar">
        {spec ? (
          <SpecToolbar root={spec} path={path} text={text ?? ''} />
        ) : (
          <div className="note-send" role="group" aria-label="Send this note to">
            <span className="note-send-label">Send to</span>
            <button className="btn sm" title="Paste this note into the active terminal" aria-label="Send to the active terminal" onClick={() => void sendNoteToTerminal(path)}>
              <SendHorizontal size={12} /> <span className="btn-text">Terminal</span>
            </button>
            <button className="btn sm" title="Open the New mission form with this note as the brief: choose agent, model, effort and mode there" aria-label="Send to a new mission" onClick={() => void missionFromNote(path, props.api.title ?? 'Note')}>
              <Rocket size={12} /> <span className="btn-text">Mission…</span>
            </button>
            <button className="btn sm" title="Open the New factory run form with this note as what to build: choose the recipe and each stage's agent and model there" aria-label="Send to a new factory run" onClick={() => void factoryFromNote(path, props.api.title ?? 'Note')}>
              <Factory size={12} /> <span className="btn-text">Factory…</span>
            </button>
          </div>
        )}
        <span className="spacer" />
        <span className={`save-dot${saved ? '' : ' dirty'}`} title={saved ? 'Saved' : 'Saving…'} />
        <span className="muted small note-saved">{saved ? 'Saved' : 'Editing'}</span>
        <div className="seg sm">
          <button className={mode === 'edit' ? 'on' : ''} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')} title="Edit" aria-label="Edit"><Pencil size={12} /></button>
          <button className={mode === 'split' ? 'on' : ''} aria-pressed={mode === 'split'} onClick={() => setMode('split')} title="Split" aria-label="Split"><Columns2 size={12} /></button>
          <button className={mode === 'preview' ? 'on' : ''} aria-pressed={mode === 'preview'} onClick={() => setMode('preview')} title="Preview" aria-label="Preview"><Eye size={12} /></button>
        </div>
      </div>
      {error && <div className="form-error pad">{error}</div>}
      {spec && text !== null && <SpecHelperBar root={spec} path={path} text={text} />}
      <div className={`note-body ${mode}`}>
        <div className="note-editor" ref={host} />
        {mode !== 'edit' && <div className="note-preview markdown" dangerouslySetInnerHTML={{ __html: html }} />}
      </div>
    </div>
  )
}
