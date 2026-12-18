import { useCallback, useEffect, useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { ContainerChoices } from '@shared/containers'
import type { ContainerSetting } from '@shared/types'
import { basename, tildify } from '../lib/paths'
import { setProjectContainer } from '../state/project'
import { ErrorBanner, Loading } from './States'
import { toast } from './Toast'

type Current = { folder: string; setting: ContainerSetting } | null

const errText = (e: unknown): string => String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')

/**
 * Settings → Project → "Run in container": the running containers that bind-mount the open folder (or a parent of it),
 * with the host ↔ container mapping and the user under the field. "This computer" turns it back into a local project.
 * Docker projects run on Linux only (Decision 7 of the Docker workspaces spec); elsewhere it says so and offers nothing.
 */
export function ContainerPicker({ root }: { root: string }): React.JSX.Element {
  const [choices, setChoices] = useState<ContainerChoices | null>(null)
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<Current>(null)
  const [busy, setBusy] = useState(false)
  const [home, setHome] = useState('')

  const load = useCallback(() => {
    setChoices(null)
    setError('')
    void window.api.project.container(root).then(setCurrent, () => setCurrent(null))
    window.api.project.containers(root).then(setChoices, (e) => setError(errText(e)))
  }, [root])
  useEffect(load, [load])
  useEffect(() => void window.api.fs.home().then(setHome, () => undefined), [])

  const pick = async (container: string): Promise<void> => {
    setBusy(true)
    try {
      await setProjectContainer(root, container || null)
      toast(container ? `${basename(root)} now runs in the container ${container}` : `${basename(root)} now runs on this computer`)
    } catch (e) {
      toast(`Couldn't change where ${basename(root)} runs: ${errText(e)}`, 6000, 'error')
    } finally {
      setBusy(false)
      load()
    }
  }

  if (choices?.kind === 'unsupported') {
    return (
      <div className="field" data-testid="container-picker">
        <span>Run in container</span>
        <div className="muted small">Docker projects run on Linux only. On Windows, open the project in a WSL distro to run it there.</div>
      </div>
    )
  }

  const candidates = choices?.kind === 'ok' ? choices.candidates : []
  const value = current?.setting.container ?? ''
  const chosen = candidates.find((c) => c.container === value)
  const shown = chosen ? { mounts: chosen.mounts, user: chosen.user } : current ? { mounts: current.setting.mounts, user: current.setting.user } : null
  const path = (p: string): string => (home ? tildify(p, home) : p)

  return (
    <div className="field container-picker" data-testid="container-picker">
      <span>Run in container</span>
      <div className="field-row">
        <select aria-label="Run in container" value={value} disabled={busy || (!choices && !error)} onChange={(e) => void pick(e.target.value)}>
          <option value="">This computer</option>
          {candidates.map((c) => (
            <option key={c.container} value={c.container}>
              {c.container}
              {c.image ? ` · ${c.image}` : ''}
            </option>
          ))}
          {value && !chosen && <option value={value}>{value} (not running)</option>}
        </select>
        <button type="button" className="icon-btn" title="Look for containers again" aria-label="Look for containers again" disabled={busy} onClick={load}>
          <RotateCw size={13} />
        </button>
      </div>
      {!choices && !error && <Loading what="Looking for running containers that mount this folder…" />}
      {error && <ErrorBanner onRetry={load}>Couldn't list containers: {error}</ErrorBanner>}
      {choices?.kind === 'no-docker' && (
        <ErrorBanner onRetry={load}>
          Docker isn't available here: {choices.error} Containers can be picked once the docker command works on this computer.
        </ErrorBanner>
      )}
      {value && shown ? (
        <div className="field-hint container-mapping" data-testid="container-mapping">
          {shown.mounts.map((m) => (
            <div key={m.host}>
              <code>{path(m.host)}</code> → <code>{m.inside}</code>
            </div>
          ))}
          <div>
            {shown.user ? <>Runs as <code>{shown.user}</code>. </> : null}
            Terminals, scripts, tasks, checks and agents run in {value}; git, gh and the files stay on this computer. New terminals use it; open ones keep where they started and offer a Restart.
            {current && current.folder !== root.replace(/\/+$/, '') ? ` Set for ${path(current.folder)}, which holds this folder; This computer clears it there.` : ''}
          </div>
        </div>
      ) : (
        choices?.kind === 'ok' && (
          <span className="field-hint">
            {candidates.length
              ? 'Runs on this computer. Listed: running containers that mount this folder or a folder above it; pick one to run terminals, scripts, tasks, checks and agents in it.'
              : `No running container mounts this folder. Start one that does (your dev container, or docker run -v ${path(root)}:/workspace …), then look again.`}
          </span>
        )
      )}
    </div>
  )
}
