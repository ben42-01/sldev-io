import { openPanel } from '../dock/dockApi'
import { showPicker, type PickItem } from './picker'

/** What the Docs tab shows; kept in the panel's params, so a restored layout opens on the same guide. */
export interface DocsPlace {
  /** a guide's id from website/src/content/docs.tsx; '' is the overview */
  page?: string
  section?: string
  /** changes on every openDocs, so asking for the same section again scrolls to it again */
  at?: number
}

export function openDocs(page = '', section = ''): void {
  openPanel('docs', 'docs', 'Docs', { page, section, at: Date.now() } satisfies DocsPlace)
}

/** Every section of every guide, by name. The guides load on demand: they're a big chunk nobody needs at startup. */
export function showDocsPicker(): void {
  showPicker({
    placeholder: 'Go to a guide or section…',
    items: Promise.all([import('../lib/guides'), import('@website/content/docsSearch')]).then(([{ guides }, { shortTitle }]) =>
      guides.flatMap((d): PickItem[] => [
        { id: d.id, category: 'Guide', label: d.title, run: () => openDocs(d.id) },
        ...d.sections.map((s): PickItem => ({ id: `${d.id}#${s.id}`, category: shortTitle(d), label: s.title, run: () => openDocs(d.id, s.id) }))
      ])
    )
  })
}
