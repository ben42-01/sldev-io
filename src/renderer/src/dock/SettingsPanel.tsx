import { useEffect, useRef, useState } from 'react'
import type { CustomAgent, ThemePref, VaultStatus } from '@shared/types'
import { clampZoom, UI_ZOOMS } from '@shared/theme'
import { Plus, Trash2 } from 'lucide-react'
import { useAgents } from '../state/agents'
import { applyTerminalFont } from '../lib/terminals'
import { scrollToTop } from '../lib/scroll'
import { useStore } from '../state/store'
import { updateSettings, workspace } from '../state/workspace'
import { useProjectTarget } from '../state/project'
import { openSetup } from '../state/setup'
import { AboutSection } from '../components/About'
import { AgentProfiles } from '../components/AgentProfiles'
import { PhoneSettingsSection } from '../components/PhoneSettings'
import { ContainerPicker } from '../components/ContainerPicker'
import { basename } from '../lib/paths'
import { useKinds } from '../state/missionKinds'

export function SettingsPanel(): React.JSX.Element {
  const s = useStore(workspace, (w) => w)
  const [vault, setVault] = useState<VaultStatus | null>(null)
  const [hooks, setHooks] = useState<string>('')
  const [hotkey, setHotkey] = useState(s.globalHotkey ?? '')
  const [shell, setShell] = useState(s.shell ?? '')
  useEffect(() => {
    void window.api.vault.status().then(setVault)
    void window.api.missions.hookInfo().then((h) => setHooks(h?.settingsPath ?? 'unavailable'))
  }, [])
  const font = (family: string, size: number): void => {
    updateSettings({ terminalFontFamily: family, terminalFontSize: size })
    applyTerminalFont(family, size)
  }
  const page = useRef<HTMLDivElement>(null)
  return (
    <div className="panel-page settings" ref={page}>
      <div className="panel-page-head"><h2>Settings</h2></div>
      <SectionNav page={page} />
      {s.rootFolder && (
        <section id="settings-project">
          <h3>Project</h3>
          <div className="muted small">For {basename(s.rootFolder)}, the open folder. Kept on this computer, not in the repository.</div>
          <ContainerPicker root={s.rootFolder} />
        </section>
      )}
      <section>
        <h3>Appearance</h3>
        <ThemePicker />
        <label className="field narrow-select">
          <span>Interface size</span>
          <select value={String(clampZoom(s.uiZoom))} onChange={(e) => updateSettings({ uiZoom: Number(e.target.value) })}>
            {UI_ZOOMS.map((z) => <option key={z.value} value={String(z.value)}>{z.label}</option>)}
          </select>
          <span className="field-hint">Scales the whole window: sidebars, cards and text. Terminal text keeps its own font size on top.</span>
        </label>
      </section>
      <section>
        <h3>Terminal</h3>
        <label className="field">
          <span>Font family</span>
          <input className="mono" value={s.terminalFontFamily} onChange={(e) => font(e.target.value, s.terminalFontSize)} />
        </label>
        <label className="field narrow">
          <span>Font size</span>
          <input type="number" min={8} max={32} value={s.terminalFontSize} onChange={(e) => font(s.terminalFontFamily, Number(e.target.value) || 13)} />
        </label>
        <label className="field">
          <span>Tab layout</span>
          <select value={s.tabLayout} onChange={(e) => updateSettings({ tabLayout: e.target.value as 'top' | 'side' })}>
            <option value="top">Tabs on top</option>
            <option value="side">Tabs in a side list</option>
          </select>
        </label>
        <label className="field">
          <span>Shell</span>
          <input className="mono" value={shell} placeholder={window.api.platform === 'win32' ? 'powershell.exe' : '/bin/zsh'} onChange={(e) => setShell(e.target.value)} onBlur={() => updateSettings({ shell: shell.trim() || null })} />
          <span className="field-hint">Empty uses the system default. Applies to new terminals.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={!!s.prefixKeys} onChange={(e) => updateSettings({ prefixKeys: e.target.checked })} />
          <span>CLI keys: Ctrl-b, then one key, as in the sldev CLI</span>
        </label>
        <span className="field-hint">The status bar lists the keys after Ctrl-b. Leave it off if you use tmux in these terminals, or press Ctrl-b twice to send it on.</span>
      </section>
      <section>
        <h3>Editor</h3>
        <label className="field">
          <span>Open files and folders with</span>
          <select value={s.preferredEditor ?? ''} onChange={(e) => updateSettings({ preferredEditor: e.target.value || null })}>
            <option value="">Automatic (first detected)</option>
            {s.editors.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <span className="field-hint">VS Code, Cursor, Windsurf and JetBrains IDEs can also show a mission's changes in their own diff view.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.reviewFocus !== false} onChange={(e) => updateSettings({ reviewFocus: e.target.checked })} />
          <span>Hide the sidebars while a review tab is on screen</span>
        </label>
      </section>
      <section>
        <h3>Agents</h3>
        <AgentSettings />
        <CheapModelSettings />
        <FailoverSettings />
        <LessonsSettings />
        <AgentProfiles />
        <label className="check">
          <input type="checkbox" checked={s.agentTools !== false} onChange={(e) => updateSettings({ agentTools: e.target.checked })} />
          <span>Give Claude Code and Codex missions the sldev tools (MCP): they report their own status, hand over results and can read other missions</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.projectMemory !== false} onChange={(e) => updateSettings({ projectMemory: e.target.checked })} />
          <span>Project context: point missions at .sldev/memory.md and at the notes, docs (.sldev/context), pinned files and skills that match their brief, and let agents with the sldev tools look things up and add what they learn (Freeform missions get nothing added)</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.notifications} onChange={(e) => updateSettings({ notifications: e.target.checked })} />
          <span>Desktop notifications when a mission needs you or finishes</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.notificationSound} onChange={(e) => updateSettings({ notificationSound: e.target.checked })} />
          <span>Play a sound when a mission needs you</span>
        </label>
        <div className="field">
          <span>Claude Code hooks file</span>
          <code className="mono small selectable">{hooks}</code>
          <span className="field-hint">Passed with --settings. Your own Claude settings are untouched.</span>
        </div>
      </section>
      <section>
        <h3>Phone</h3>
        <PhoneSettingsSection />
      </section>
      <section>
        <h3>Software Factory</h3>
        <FactorySettings />
      </section>
      <section>
        <h3>Setup</h3>
        <div className="field">
          <span>Tools</span>
          <button type="button" className="btn sm" onClick={openSetup}>Open setup check</button>
          <span className="field-hint">Checks git, the GitHub CLI, Node.js, Docker and agent CLIs, and installs what's missing.</span>
        </div>
      </section>
      <section>
        <h3>Window</h3>
        <label className="field">
          <span>Global show/hide hotkey (Electron accelerator, empty = off)</span>
          <input className="mono" value={hotkey} placeholder="CommandOrControl+Shift+Space" onChange={(e) => setHotkey(e.target.value)} onBlur={() => updateSettings({ globalHotkey: hotkey.trim() || null })} />
        </label>
      </section>
      <section>
        <h3>Security</h3>
        <div className="field">
          <span>Credential encryption</span>
          <div className={vault?.encrypted ? 'ok' : 'bad'}>{vault ? (vault.encrypted ? `Encrypted with the OS keychain (${vault.backend})` : `Not securely encrypted (backend: ${vault.backend})`) : '…'}</div>
        </div>
      </section>
      <AboutSection />
    </div>
  )
}

const THEMES: Array<{ id: ThemePref; label: string; hint: string }> = [
  { id: 'dark', label: 'Dark', hint: 'The default' },
  { id: 'light', label: 'Light', hint: 'For bright rooms' },
  { id: 'system', label: 'Match system', hint: 'Follows your OS' }
]

/** Three tiles, each a tiny window drawn in that theme, so the choice is visible before it's made. */
function ThemePicker(): React.JSX.Element {
  const pref = useStore(workspace, (w) => w.theme ?? 'dark')
  return (
    <div className="field">
      <span>Theme</span>
      <div className="theme-picker" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={pref === t.id}
            className={`theme-tile${pref === t.id ? ' on' : ''}`}
            onClick={() => updateSettings({ theme: t.id })}
          >
            <span className={`theme-swatch swatch-${t.id}`} aria-hidden>
              <span className="sw-bar" />
              <span className="sw-side" />
              <span className="sw-main">
                <i />
                <i />
                <i className="short" />
              </span>
            </span>
            <span className="theme-tile-label">{t.label}</span>
            <span className="theme-tile-hint">{t.hint}</span>
          </button>
        ))}
      </div>
      <span className="field-hint">Terminals, notes and the window frame change with it. Status colours keep their meaning in both.</span>
    </div>
  )
}

/** Jump links to every section heading on the page, read from the DOM so sections from other components count too.
 * The link of the section being read is marked as you scroll. */
function SectionNav({ page }: { page: React.RefObject<HTMLDivElement | null> }): React.JSX.Element {
  const [heads, setHeads] = useState<HTMLElement[]>([])
  const [active, setActive] = useState(0)
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    setHeads([...(page.current?.querySelectorAll<HTMLElement>(':scope > section > h3') ?? [])])
  }, [page])
  useEffect(() => {
    const box = page.current
    if (!box || !heads.length) return
    const onScroll = (): void => {
      const line = box.getBoundingClientRect().top + (nav.current?.offsetHeight ?? 0) + 24
      const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4
      let i = 0
      heads.forEach((h, n) => {
        if ((h.parentElement ?? h).getBoundingClientRect().top <= line) i = n
      })
      setActive(atEnd ? heads.length - 1 : i)
    }
    onScroll()
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => box.removeEventListener('scroll', onScroll)
  }, [page, heads])
  return (
    <nav className="settings-nav" aria-label="Settings sections" ref={nav}>
      {heads.map((h, i) => (
        <button
          key={h.textContent}
          type="button"
          className={i === active ? 'on' : undefined}
          aria-current={i === active ? 'true' : undefined}
          onClick={() => scrollToTop(h.parentElement, 'smooth')}
        >
          {h.textContent}
        </button>
      ))}
    </nav>
  )
}

/** Where work goes when an agent stops at its plan's usage limit. */
const NONE: string[] = []

/** Which mission kinds end with "Lessons and suggestions" (src/shared/suggest.ts); a custom kind's own `lessons: true` wins. */
function LessonsSettings(): React.JSX.Element {
  const kinds = useKinds().filter((k) => k.id !== 'freeform')
  const on = useStore(workspace, (w) => w.lessonsKinds) ?? NONE
  const toggle = (id: string, yes: boolean): void => updateSettings({ lessonsKinds: yes ? [...on.filter((x) => x !== id), id] : on.filter((x) => x !== id) })
  return (
    <div className="field" data-testid="lessons-settings">
      <span>Lessons and suggestions after missions of these kinds</span>
      <div className="failover-list">
        {kinds.map((k) => (
          <label key={k.id} className="check" title={k.lessons ? 'Its kind file says lessons: true' : undefined}>
            <input type="checkbox" checked={!!k.lessons || on.includes(k.id)} disabled={!!k.lessons} onChange={(e) => toggle(k.id, e.target.checked)} />
            <span>{k.name}</span>
          </label>
        ))}
      </div>
      <span className="field-hint">
        Once the work is done the agent saves what the next agent should know to the project memory and suggests up to 3 changes that
        aren't its task's job: GitHub issues labelled proposed on a board linked to GitHub, else cards in Proposed. When the work came from a
        spec it can propose an edit to it, which you take in from the spec. Only you make a suggestion ready. Recipes have their own lessons stage.
      </span>
    </div>
  )
}

function FailoverSettings(): React.JSX.Element {
  // installed where the open project runs: a WSL project's agents are the distro's
  const root = useStore(workspace, (w) => w.rootFolder)
  const agents = useAgents(root).filter((a) => !a.custom)
  const order = useStore(workspace, (w) => w.failoverOrder ?? [])
  const auto = useStore(workspace, (w) => w.failoverAuto)
  const toggle = (id: string, on: boolean): void => updateSettings({ failoverOrder: on ? [...order.filter((x) => x !== id), id] : order.filter((x) => x !== id) })
  return (
    <>
      <div className="field">
        <span>When an agent hits its usage limit, continue on</span>
        <div className="failover-list">
          {agents.map((a) => {
            const i = order.indexOf(a.id)
            return (
              <label key={a.id} className="check">
                <input type="checkbox" checked={i >= 0} onChange={(e) => toggle(a.id, e.target.checked)} />
                <span>
                  {i >= 0 ? <b className="failover-rank">{i + 1}</b> : null}
                  {a.name}
                  {a.missing}
                </span>
              </label>
            )
          })}
        </div>
        <span className="field-hint">
          Tick them in the order to try. The next agent gets the original task, the work so far (it stays in the same folder) and the last
          output of the one that stopped. The agent that stopped is skipped.
        </span>
      </div>
      <label className="check">
        <input type="checkbox" checked={auto} disabled={!order.length} onChange={(e) => updateSettings({ failoverAuto: e.target.checked })} />
        <span>Continue automatically, without asking (missions and factory stages). Off: the mission shows a Continue button.</span>
      </label>
    </>
  )
}

/** The low-cost model each agent uses for routine kinds of work (New project), unless the mission picks one. */
function CheapModelSettings(): React.JSX.Element {
  const agents = useAgents().filter((a) => !a.custom || a.modelPlaceholder)
  // selected as stored: `?? {}` inside the selector is a new object on every read, and React loops on it
  const saved = useStore(workspace, (w) => w.cheapModels) ?? {}
  const [draft, setDraft] = useState<Record<string, string>>({})
  const shown = (a: (typeof agents)[number]): string => draft[a.id] ?? saved[a.id] ?? a.cheapModel ?? ''
  const save = (a: (typeof agents)[number]): void => {
    const v = (draft[a.id] ?? '').trim()
    if (draft[a.id] === undefined) return
    const next = { ...saved }
    // the agent's own suggestion is kept as "not set", so a better default in a later version still reaches it
    if (v === (a.cheapModel ?? '')) delete next[a.id]
    else next[a.id] = v
    updateSettings({ cheapModels: next })
    setDraft(({ [a.id]: _gone, ...rest }) => rest)
  }
  return (
    <div className="field cheap-models">
      <span>Low-cost model for routine work</span>
      <div className="cheap-model-grid">
        {agents.map((a) => (
          <label key={a.id} className="cheap-model-row">
            <span className="cheap-model-agent">{a.name}</span>
            <input
              className="mono"
              aria-label={`${a.name} low-cost model`}
              value={shown(a)}
              list={a.models.length ? `cheap-${a.id}` : undefined}
              placeholder="agent default"
              onChange={(e) => setDraft((d) => ({ ...d, [a.id]: e.target.value }))}
              onBlur={() => save(a)}
            />
            {a.models.length > 0 && (
              <datalist id={`cheap-${a.id}`}>
                {a.models.map((m) => <option key={m} value={m} />)}
              </datalist>
            )}
          </label>
        ))}
      </div>
      <span className="field-hint">
        Used by kinds of work a small model does well, like setting up a new project, unless you pick a model for the mission. Empty uses the agent’s default model.
      </span>
    </div>
  )
}

/** Stages run in print mode with nobody to approve a tool call, so each agent gets a mode that lets it work alone. */
function FactorySettings(): React.JSX.Element {
  const agents = useAgents().filter((a) => a.modes.length > 0)
  const modes = useStore(workspace, (w) => w.factoryModes ?? {})
  const pick = (id: string, value: string | undefined): void => {
    const next = { ...modes }
    if (value === undefined) delete next[id]
    else next[id] = value
    updateSettings({ factoryModes: next })
  }
  const label = (a: (typeof agents)[number], v: string | undefined): string => a.modes.find((m) => m.value === v)?.label ?? 'CLI default'
  return (
    <>
      <div className="field">
        <span>
          Permission mode for agent stages. Stages run unattended in their own worktree, so a mode that asks before every edit or command
          leaves them unable to do anything. A stage's agent profile can set its own mode.
        </span>
      </div>
      {agents.map((a) => (
        <label key={a.id} className="field">
          <span>{a.name}</span>
          <select value={modes[a.id] ?? '__recommended'} onChange={(e) => pick(a.id, e.target.value === '__recommended' ? undefined : e.target.value)}>
            <option value="__recommended">Recommended: {label(a, a.unattendedMode)}</option>
            {a.modes.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            <option value="">CLI default</option>
          </select>
        </label>
      ))}
    </>
  )
}

function AgentSettings(): React.JSX.Element {
  // installed where the open project runs: a WSL project's agents are the distro's, whatever this computer has
  const root = useStore(workspace, (w) => w.rootFolder)
  const agents = useAgents(root)
  const where = useProjectTarget(root)
  const distro = !where.loading && where.target?.kind === 'wsl' && where.target.version === 2 ? where.target.distro : ''
  const defaultAgent = useStore(workspace, (w) => w.defaultAgent)
  const saved = useStore(workspace, (w) => w.customAgents)
  const [custom, setCustom] = useState<CustomAgent[]>(saved)
  const save = (list: CustomAgent[]): void => {
    setCustom(list)
    updateSettings({ customAgents: list })
  }
  const edit = (id: string, patch: Partial<CustomAgent>): void => setCustom((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  const add = (): void => save([...custom, { id: `custom-${Date.now().toString(36)}`, name: '', command: '' }])

  return (
    <>
      <label className="field">
        <span>Default agent for new missions and tasks</span>
        <select value={defaultAgent} onChange={(e) => updateSettings({ defaultAgent: e.target.value })}>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.missing}
            </option>
          ))}
        </select>
      </label>
      <div className="agent-grid">
        {agents
          .filter((a) => !a.custom)
          .map((a) => (
            <div key={a.id} className="agent-chip" title={a.installed === false && a.install ? `Install: ${a.install}` : a.bin}>
              <span className={`agent-dot${a.installed ? ' on' : ''}`} />
              <span>{a.name}</span>
              <code>{a.bin}</code>
            </div>
          ))}
      </div>
      <span className="field-hint">
        {distro
          ? `Checked in the WSL distro ${distro}, where the open project runs: its missions use the agents installed there, not this computer's.`
          : 'Checked on this computer. A project in WSL uses the agents installed in its distro instead.'}
      </span>
      <div className="field">
        <span>Custom agents</span>
        <span className="field-hint">Any CLI. In commands, {'{prompt}'} {'{model}'} {'{name}'} are filled in; without {'{prompt}'} the prompt is appended.</span>
        {custom.map((c) => (
          <div key={c.id} className="custom-agent" onBlur={() => updateSettings({ customAgents: custom })}>
            <div className="field-row">
              <input value={c.name} placeholder="Name (e.g. Aider)" onChange={(e) => edit(c.id, { name: e.target.value })} />
              <button type="button" className="icon-btn" title="Remove" aria-label="Remove" onClick={() => save(custom.filter((x) => x.id !== c.id))}>
                <Trash2 size={13} />
              </button>
            </div>
            <input className="mono" value={c.command} placeholder="Interactive command, e.g. aider" onChange={(e) => edit(c.id, { command: e.target.value })} />
            <input className="mono" value={c.printCommand ?? ''} placeholder="Non-interactive (optional): aider --message {prompt} --yes" onChange={(e) => edit(c.id, { printCommand: e.target.value || undefined })} />
            <input className="mono" value={c.resumeCommand ?? ''} placeholder="Continue last session (optional): aider --restore-chat-history" onChange={(e) => edit(c.id, { resumeCommand: e.target.value || undefined })} />
          </div>
        ))}
        <button type="button" className="btn sm" onClick={add}>
          <Plus size={13} /> Add custom agent
        </button>
      </div>
    </>
  )
}
