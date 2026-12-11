import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ClaudeAsset, McpServer } from '@shared/types'
import type { SkillState } from '@shared/sldevSkills'
import { Check, ChevronRight, Copy, Download, ExternalLink, FolderOpen, Plus, RefreshCw, Rocket, SendHorizontal, Sparkles } from 'lucide-react'
import { activeTerminalId, openTerminal } from '../dock/dockApi'
import { openInEditor } from '../lib/actions'
import { writeToTerminal, focusTerminal, shellKind } from '../lib/terminals'
import { shellQuote } from '../lib/paths'
import { errText } from '../lib/removals'
import { FolderField } from './FolderField'
import { skillPrompt } from '../lib/agents'
import { groupAssets, isGroupOpen } from '../lib/assets'
import { getAgent, useAgents } from '../state/agents'
import { startMission } from '../state/missions'
import { agentPath } from '../state/project'
import { useStore } from '../state/store'
import { updateSettings, workspace } from '../state/workspace'
import { showContextMenu, type MenuItem } from './ContextMenu'
import { RulesTab } from './RulesTab'
import { confirmAction } from './Modal'
import { ViewShell } from './RuntimesView'
import { StatusDot } from './StatusDot'

type Tab = 'skill' | 'command' | 'agent' | 'mcp' | 'rules'
const TABS: Array<[Tab, string]> = [['skill', 'Skills'], ['command', 'Commands'], ['agent', 'Agents'], ['mcp', 'MCP'], ['rules', 'Rules']]

export function SkillsView(): React.JSX.Element {
  const root = useStore(workspace, (w) => w.rootFolder)
  const [tab, setTab] = useState<Tab>('skill')
  const [assets, setAssets] = useState<ClaudeAsset[] | null>(null)
  const [filter, setFilter] = useState('')
  const [creating, setCreating] = useState(false)
  const [running, setRunning] = useState<ClaudeAsset | null>(null)

  const load = useCallback(() => {
    setAssets(null)
    void window.api.claude.assets(root).then(setAssets)
  }, [root])
  useEffect(load, [load])

  const shown = useMemo(() => {
    const f = filter.toLowerCase()
    return (assets ?? []).filter((a) => a.kind === tab && (!f || `${a.name} ${a.description} ${a.plugin ?? ''}`.toLowerCase().includes(f)))
  }, [assets, tab, filter])
  const groups = useMemo(() => groupAssets(shown), [shown])
  const saved = useStore(workspace, (w) => w.assetGroups)
  const toggle = (key: string, open: boolean): void => updateSettings({ assetGroups: { ...workspace.get().assetGroups, [`${tab}:${key}`]: !open } })

  return (
    <ViewShell
      title="Skills"
      actions={
        <>
          <button className="icon-btn" title="New skill" aria-label="New skill" onClick={() => (setTab('skill'), setCreating(true))}>
            <Plus size={14} />
          </button>
          <button className="icon-btn" title="Rescan" aria-label="Rescan" onClick={load}>
            <RefreshCw size={14} />
          </button>
        </>
      }
    >
      <div className="tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}
            {id !== 'mcp' && id !== 'rules' && assets && <span className="count">{assets.filter((a) => a.kind === id).length}</span>}
          </button>
        ))}
      </div>
      {tab === 'mcp' ? (
        <McpTab />
      ) : tab === 'rules' ? (
        <RulesTab />
      ) : (
        <>
          {tab === 'skill' && root && <SldevSkillsCard root={root} onChange={load} />}
          {creating && <NewSkillForm onDone={(created) => (setCreating(false), created && load())} />}
          {running && <RunAssetForm asset={running} onDone={() => setRunning(null)} />}
          <div className="view-filter">
            <input placeholder={`Filter ${tab}s`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <div className="view-scroll">
            {assets === null && <div className="muted-note">Scanning…</div>}
            {groups.map((g) => {
              const open = isGroupOpen(g, saved[`${tab}:${g.key}`], !!filter)
              return (
                <div key={g.key} className="rt-group asset-group" data-group={g.key}>
                  <button className="rt-group-header" title={g.location} onClick={() => toggle(g.key, open)}>
                    <ChevronRight size={13} className={`chev${open ? ' open' : ''}`} />
                    <span>{g.label}</span>
                    <span className="rt-source">{g.assets.length}</span>
                  </button>
                  {open && (
                    <div className="asset-group-body">
                      {g.assets.map((a) => (
                        <AssetRow key={a.path} asset={a} onRun={() => setRunning(a)} />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
            {assets && !shown.length && <div className="muted-note">{filter ? 'Nothing matches.' : `No ${tab}s found in ~/.claude, this project or installed plugins.`}</div>}
          </div>
        </>
      )}
    </ViewShell>
  )
}

/**
 * sldev's own skills: any agent can draft a mission, board stories, a recipe or an eval as files, and they
 * show up here as drafts. Installing writes them into the project (.claude/skills and .agents/skills).
 */
function SldevSkillsCard({ root, onChange }: { root: string; onChange: () => void }): React.JSX.Element | null {
  const [skills, setSkills] = useState<SkillState[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(() => void window.api.sldevSkills.state(root).then(setSkills, () => setSkills([])), [root])
  useEffect(load, [load])
  if (!skills?.length) return null
  const todo = skills.filter((s) => s.state === 'missing' || s.state === 'outdated')
  const kept = skills.filter((s) => s.state === 'edited' || s.state === 'foreign')
  const install = async (overwrite: string[] = []): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await window.api.sldevSkills.install(root, overwrite)
      load()
      onChange()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const replaceKept = async (): Promise<void> => {
    const ok = await confirmAction({
      title: 'Replace the edited skills?',
      message: <>{kept.map((s) => `/${s.name}`).join(', ')} {kept.length === 1 ? 'was' : 'were'} changed by hand in this project.</>,
      removes: ['Those changes to the SKILL.md files'],
      keeps: ['Everything else in the project'],
      confirmLabel: 'Replace',
      danger: true
    })
    if (ok) await install(kept.map((s) => s.name))
  }
  const fresh = skills.every((s) => s.state === 'missing')
  return (
    <div className={`sldev-skills${todo.length ? ' todo' : ''}`} data-state={todo.length ? 'todo' : 'done'}>
      <div className="sldev-skills-head">
        <Sparkles size={14} aria-hidden />
        <span className="sldev-skills-title">sldev skills</span>
        {!todo.length && <span className="sldev-skills-ok"><Check size={12} /> In this project</span>}
      </div>
      {todo.length > 0 && (
        <p className="sldev-skills-text">
          {fresh
            ? 'Let any agent draft sldev work while you plan with it in the terminal: missions, board stories, factory recipes and evals. They show up here as drafts, and nothing starts until you launch it.'
            : `${todo.length === 1 ? 'One skill is' : `${todo.length} skills are`} older than this version of sldev-io or missing.`}
        </p>
      )}
      <ul className="sldev-skills-list">
        {skills.map((s) => (
          <li key={s.name} data-skill={s.name} className={s.state}>
            <code>/{s.name}</code> {s.label}
            {s.state === 'outdated' && <span className="muted"> · update</span>}
            {(s.state === 'edited' || s.state === 'foreign') && <span className="muted"> · edited by hand, kept</span>}
          </li>
        ))}
      </ul>
      {!todo.length && !fresh && <p className="field-hint" data-testid="sldev-skills-next">Next: in your agent&apos;s terminal, type <code>/sldev-stories</code> (or any skill above). Drafts appear here; other agents can follow the SKILL.md in .agents/skills.</p>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="sldev-skills-actions">
        {todo.length > 0 && (
          <button className="btn sm primary" disabled={busy} onClick={() => void install()}>
            <Download size={12} /> {busy ? 'Adding…' : fresh ? 'Add to this project' : 'Update'}
          </button>
        )}
        {kept.length > 0 && (
          <button className="btn sm ghost" disabled={busy} title="Replace the edited copies with this version's" onClick={() => void replaceKept()}>
            Replace edited copies
          </button>
        )}
        {todo.length > 0 && <span className="field-hint">Writes .claude/skills and .agents/skills; commit them to share with the team.</span>}
      </div>
    </div>
  )
}

function sendToTerminal(text: string): boolean {
  const id = activeTerminalId()
  if (!id) return false
  writeToTerminal(id, text)
  focusTerminal(id)
  return true
}

// Skills are plain SKILL.md folders any agent can follow; commands and subagents only exist in Claude Code.
const runLabel = (a: ClaudeAsset): string => (a.kind === 'skill' ? 'Run skill in a new session' : 'Run in new Claude Code session')

function AssetRow({ asset: a, onRun }: { asset: ClaudeAsset; onRun: () => void }): React.JSX.Element {
  const menu = (): MenuItem[] => [
    ...(a.kind !== 'agent' ? [{ label: `${runLabel(a)}…`, icon: <Rocket size={13} />, run: onRun }] : []),
    { label: `Type ${a.invocation} into active terminal`, icon: <SendHorizontal size={13} />, run: () => void sendToTerminal(a.invocation + ' ') },
    { type: 'separator' },
    { label: 'Edit', icon: <ExternalLink size={13} />, run: () => void openInEditor(a.path) },
    { label: 'Reveal in file manager', icon: <FolderOpen size={13} />, run: () => void window.api.shell.reveal(a.path) },
    { label: 'Copy invocation', icon: <Copy size={13} />, run: () => void navigator.clipboard.writeText(a.invocation) }
  ]
  return (
    <div className="rt-row asset-row" onDoubleClick={() => (a.kind === 'agent' ? openInEditor(a.path) : onRun())} onContextMenu={(e) => showContextMenu(e, menu())} title={a.description}>
      <div className="rt-main">
        <div className="rt-name">
          {a.name}
        </div>
        <div className="asset-desc">{a.description}</div>
      </div>
      <div className="row-actions">
        <button className="icon-btn" title="Edit" aria-label="Edit" onClick={() => void openInEditor(a.path)}>
          <ExternalLink size={13} />
        </button>
        {a.kind !== 'agent' && (
          <button className="icon-btn go" title={runLabel(a)} aria-label={runLabel(a)} onClick={onRun}>
            <Rocket size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

function RunAssetForm({ asset, onDone }: { asset: ClaudeAsset; onDone: () => void }): React.JSX.Element {
  const project = useStore(workspace, (w) => w.rootFolder)
  /** where the skill runs: the open project unless another folder is picked */
  const [root, setRoot] = useState(project ?? '')
  const [folderOk, setFolderOk] = useState(!!project)
  useEffect(() => void window.api.fs.isDir(root).then(setFolderOk), [root])
  const [args, setArgs] = useState('')
  const [worktree, setWorktree] = useState(false)
  const agents = useAgents()
  const defaultAgent = useStore(workspace, (w) => w.defaultAgent)
  const choices = asset.kind === 'skill' ? agents : agents.filter((a) => a.claudeSkills)
  const [agentId, setAgentId] = useState(choices.some((a) => a.id === defaultAgent) ? defaultAgent : (choices[0]?.id ?? 'claude'))
  const agent = getAgent(agentId)
  // the skill's file as the agent in `root` sees it (a WSL distro's path); the preview shows what is sent
  const [skillPath, setSkillPath] = useState(asset.path)
  useEffect(() => {
    let live = true
    setSkillPath(asset.path)
    if (root && folderOk) void agentPath(root, asset.path).then((p) => live && setSkillPath(p), () => undefined)
    return () => {
      live = false
    }
  }, [root, folderOk, asset.path])
  const prompt = skillPrompt(agent, { ...asset, path: skillPath }, args)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (): Promise<void> => {
    if (!root || !folderOk || busy) return
    setBusy(true)
    setError('')
    try {
      const prompt = skillPrompt(agent, { ...asset, path: await agentPath(root, asset.path) }, args)
      await startMission({ prompt, brief: prompt, title: `${asset.name}${args ? `: ${args.slice(0, 40)}` : ''}`, root, options: { agent: agent.id }, worktree })
      onDone()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="form inline-form" onSubmit={(e) => (e.preventDefault(), void run())}>
      <label className="field">
        <span>Agent</span>
        <select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={choices.length < 2}>
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.installed === false ? ' (not installed)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Arguments / extra instructions</span>
        <input autoFocus value={args} disabled={busy} placeholder="e.g. the auth module" onChange={(e) => setArgs(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && !busy && onDone()} />
        <span className="field-hint">Optional. Passed to the skill as text in the prompt, never as command-line flags.</span>
      </label>
      <details className="prompt-preview">
        <summary>Prompt preview</summary>
        <pre className="cmd-preview selectable">{prompt}</pre>
      </details>
      <FolderField value={root} onChange={setRoot} disabled={busy} />
      <label className="check">
        <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
        <span>In a new git worktree</span>
      </label>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={onDone}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!root || !folderOk || busy}><Rocket size={13} /> {busy ? 'Launching…' : 'Run'}</button>
      </div>
    </form>
  )
}

function NewSkillForm({ onDone }: { onDone: (created: boolean) => void }): React.JSX.Element {
  const root = useStore(workspace, (w) => w.rootFolder)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState('')
  const [scope, setScope] = useState<'user' | 'project'>(root ? 'project' : 'user')
  const [error, setError] = useState('')
  const submit = async (): Promise<void> => {
    try {
      const file = await window.api.claude.createSkill(scope, root, name.trim(), description, body)
      void openInEditor(file)
      onDone(true)
    } catch (e) {
      setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''))
    }
  }
  return (
    <form className="form inline-form" onSubmit={(e) => (e.preventDefault(), void submit())}>
      <label className="field">
        <span>Name</span>
        <input autoFocus className="mono" value={name} placeholder="release-notes" onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} />
      </label>
      <label className="field">
        <span>Description (when should Claude use it?)</span>
        <textarea rows={2} value={description} placeholder="Write release notes from the commits since the last tag. Use when asked for a changelog or release notes." onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="field">
        <span>Instructions</span>
        <textarea rows={5} value={body} placeholder={'# Release notes\n\n1. Run git log since the last tag…'} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="field">
        <span>Save to</span>
        <select value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
          {root && <option value="project">This project (.claude/skills)</option>}
          <option value="user">All projects (~/.claude/skills)</option>
        </select>
      </label>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={() => onDone(false)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!name || !description.trim()}>Create</button>
      </div>
    </form>
  )
}

function McpTab(): React.JSX.Element {
  const root = useStore(workspace, (w) => w.rootFolder)
  const [data, setData] = useState<{ servers: McpServer[]; raw: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const load = useCallback(() => {
    setLoading(true)
    void window.api.fs.home().then((home) => window.api.claude.mcpList(root ?? home)).then((d) => (setData(d), setLoading(false)))
  }, [root])
  useEffect(load, [load])
  return (
    <div className="view-scroll">
      <div className="view-footer row">
        <button className="btn sm" onClick={load} disabled={loading}><RefreshCw size={13} className={loading ? 'spin' : ''} /> {loading ? 'Checking servers…' : 'Refresh'}</button>
        <button className="btn sm" onClick={() => openTerminal({ cwd: root ?? undefined, title: 'claude mcp', initialInput: 'claude mcp add ' })}><Plus size={13} /> Add server</button>
      </div>
      {data?.servers.map((s) => (
        <div key={s.name} className="rt-row" onContextMenu={(e) => showContextMenu(e, [
          { label: 'Show details', run: () => openTerminal({ cwd: root ?? undefined, title: `mcp ${s.name}`, command: `claude mcp get ${JSON.stringify(s.name)}` }) },
          { label: 'Remove…', run: () => openTerminal({ cwd: root ?? undefined, title: 'claude mcp', initialInput: `claude mcp remove ${shellQuote(s.name, shellKind())}` }) }
        ])}>
          <StatusDot signal={/✓|connected/i.test(s.status) ? { tone: 'working', label: 'Connected', pulse: false } : /✗|fail|error/i.test(s.status) ? { tone: 'error', label: 'Failed', pulse: false } : { tone: 'neutral', label: s.status, pulse: false }} />
          <div className="rt-main">
            <div className="rt-name">{s.name}</div>
            <div className="rt-cmd">{s.detail}</div>
            <div className="rt-meta">{s.status}</div>
          </div>
        </div>
      ))}
      {data && !data.servers.length && <pre className="muted-note pre">{data.raw || 'No MCP servers configured.'}</pre>}
    </div>
  )
}
