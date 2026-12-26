import { BookOpen } from 'lucide-react'
import { openDocs } from '../state/docs'

/** Opens the guide about what's on screen in the Docs tab (test/docsTab.test.ts checks that every target exists). */
export function DocsLink({ page, section, label = 'Guide' }: { page: string; section?: string; label?: string }): React.JSX.Element {
  return (
    <button type="button" className="btn sm ghost docs-link" title="Read the guide in the Docs tab" onClick={() => openDocs(page, section)}>
      <BookOpen size={13} /> {label}
    </button>
  )
}
