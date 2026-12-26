import { lazy, Suspense, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import { Loading } from '../components/States'
import type { DocsPlace } from '../state/docs'

const DocsView = lazy(() => import('../components/DocsView').then((m) => ({ default: m.DocsView })))

/** The website's guides inside the app: baked in at build time, so they match this version and work offline. */
export function DocsPanel({ params, api }: IDockviewPanelProps<DocsPlace>): React.JSX.Element {
  const [back, setBack] = useState<DocsPlace[]>([])
  const show = (to: DocsPlace): void => api.updateParameters({ page: to.page ?? '', section: to.section ?? '', at: Date.now() })
  return (
    <Suspense fallback={<div className="panel-page"><Loading what="Opening the guides…" /></div>}>
      <DocsView
        place={params}
        panel={api}
        onGo={(page, section) => {
          setBack((b) => [...b.slice(-49), { page: params.page, section: params.section }])
          show({ page, section })
        }}
        onBack={back.length ? () => (show(back[back.length - 1]), setBack((b) => b.slice(0, -1))) : undefined}
      />
    </Suspense>
  )
}
