import { useState } from 'react'
import { Play } from 'lucide-react'
import { startProjectContainer } from '../state/project'
import { toast } from './Toast'

/**
 * Start for a container project's stopped container (the project hint, a terminal that couldn't start, Run checks).
 * Starting is all it does: what was refused is tried again by `then`, or by the person.
 */
export function ContainerStartButton({ container, then }: { container: string; then?: () => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const start = async (): Promise<void> => {
    setBusy(true)
    try {
      await startProjectContainer(container)
      then?.()
    } catch (e) {
      toast(`Couldn't start ${container}: ${String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')}`, 6000, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button className="btn xs" disabled={busy} title={`Start the container ${container}`} aria-label={`Start the container ${container}`} onClick={() => void start()}>
      <Play size={12} />
      {busy ? 'Starting…' : 'Start'}
    </button>
  )
}
