import type { FactoryRun } from './factory'
import type { Automation } from './automations'
import type { BoardItem, BoardSettings, StoryJob } from './board'
import type { EvalRun } from './evals'
import type { PhoneSettings } from './phone'

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
  isSymlink: boolean
}

export interface EditorInfo {
  id: string
  name: string
  /** 'terminal' editors (nvim, vim, …) open inside an sldev terminal panel */
  kind: 'gui' | 'terminal'
  /** it can show two files side by side from its command line (VS Code family, JetBrains) */
  canDiff?: boolean
}

export interface PtyCreateOptions {
  cwd?: string
  /**
   * Run this instead of an interactive shell; the pty exits with it. A string is a shell command line
   * (runtimes, shell tasks); an array is a program and its arguments, spawned without any shell (agents).
   */
  command?: string | string[]
  cols: number
  rows: number
  shell?: string
  args?: string[]
  env?: Record<string, string>
}

export interface PtyInfo {
  pid: number
  shell: string
  cwd: string
}

export type RightTab = 'overview' | 'agents' | 'skills' | 'context' | 'workflows'

/** Settings → Appearance: a fixed theme, or whatever the OS uses */
export type ThemePref = 'dark' | 'light' | 'system'

/** the left sidebar's views; the right one's are RightTab */
export type LeftView = 'sessions' | 'explorer' | 'runtimes' | 'factory' | 'tasks' | 'notes' | 'remote' | 'git'

export interface AppSettings {
  /** colour theme (default dark) */
  theme?: ThemePref
  /** interface size, a zoom factor for the whole window (default 1) */
  uiZoom?: number
  rootFolder: string | null
  recentFolders: string[]
  /** New project → Clone: the folder new clones go into, the last one used */
  cloneParent?: string
  preferredEditor: string | null
  sidebarWidth: number
  sidebarVisible: boolean
  /** the left sidebar's view, kept for the next start (default sessions) */
  activeView?: LeftView
  /** the right sidebar: overview, agents, skills, context, workflows */
  rightPanelWidth: number
  rightPanelVisible: boolean
  rightPanelTab: RightTab
  /** how Mission Control lays out missions: status columns, a grid of cards, or one row each */
  missionLayout: 'columns' | 'grid' | 'list'
  /** Mission Control's missions: the open project's, or every project's, grouped by project */
  missionScope: 'project' | 'all'
  /** mission cards in the right sidebar: full cards or one compact row each */
  missionCards: 'cards' | 'compact'
  /** the review tab: old and new side by side, or one column */
  diffLayout?: 'split' | 'unified'
  /** the Review tab opens on the walkthrough (the review cockpit) or on every file */
  reviewView?: 'walk' | 'files'
  /** the walkthrough's parts: in review order (risky first, then not asked for, then by size) or by file (default review) */
  reviewOrder?: 'review' | 'file'
  /** the Workflows tab's pull requests: the ones I opened or am asked to review, or everyone's (default all) */
  prFilter?: 'mine' | 'all'
  /** the sidebars hide while a review tab is on screen (default on) */
  reviewFocus?: boolean
  /** width of the Review tab's list (walkthrough parts, changed files), dragged by its edge */
  reviewListWidth?: number
  /** height of the Review tab's workflow runs list, dragged by the line under the ship bar */
  shipRunsHeight?: number
  /** how the Review tab's ship bar merges a pull request on GitHub (default squash) */
  mergeMethod?: 'squash' | 'merge' | 'rebase'
  terminalFontSize: number
  terminalFontFamily: string
  /** where open tabs sit in each dock group: a strip on top, or a list down the left side */
  tabLayout: 'top' | 'side'
  /** CLI keys: Ctrl-b, then one key, as in the sldev CLI (default off) */
  prefixKeys?: boolean
  notifications: boolean
  /** a short chime when a mission needs you and you aren't looking at it */
  notificationSound: boolean
  /** Settings → Phone (src/shared/phone.ts); read through phoneSettings(), which fills in fields added later */
  phone?: Partial<PhoneSettings>
  /** custom shell executable; null = $SHELL / PowerShell */
  shell: string | null
  /** Electron accelerator that shows/hides the window from anywhere; null = off */
  globalHotkey: string | null
  /** agent preselected for new missions and tasks */
  defaultAgent: string
  /** permission mode per agent id for Factory stages; missing = the agent's recommended one, '' = the CLI default */
  factoryModes: Record<string, string>
  /** the low-cost model per agent id for cheap mission kinds (New project); missing = the agent's cheapModel, '' = its default model */
  cheapModels?: Record<string, string>
  /** user-defined agent CLIs */
  customAgents: CustomAgent[]
  /** agents to continue on, in order, when one stops at its usage limit */
  failoverOrder: string[]
  /** continue on the next agent without asking (missions and factory stages) */
  failoverAuto: boolean
  /** give Claude Code and Codex missions the sldev MCP tools (status, output, other missions) */
  agentTools: boolean
  /** point missions at the project's .sldev/memory.md when it exists */
  projectMemory: boolean
  /** mission kinds (by id) whose missions end with "Lessons and suggestions" (src/shared/suggest.ts); custom kinds can also say `lessons: true` */
  lessonsKinds?: string[]
  /** agent profiles kept for every project (project ones live in .sldev/agents) */
  agentProfiles: AgentProfile[]
  /** the setup check has been shown once; after that it only opens itself when a required tool is missing */
  setupSeen: boolean
  /** the version whose What's new was last shown; null until the first launch records it */
  lastSeenVersion: string | null
  /** Skills groups and Workflows sections the user opened (true) or closed (false), keyed by `${tab}:${group}` / `workflows:${section}` */
  assetGroups: Record<string, boolean>
}

/**
 * A named agent: a CLI with fixed options plus a role (Markdown instructions). User profiles live in
 * settings; project profiles are `.sldev/agents/<slug>.md` so a team can commit them.
 */
export interface AgentProfile {
  id: string
  name: string
  description: string
  /** CLI id; unset = whichever agent is picked (or the default agent) */
  agent?: string
  model?: string
  permissionMode?: string
  effort?: string
  role: string
  scope: 'builtin' | 'user' | 'project'
  /** project profiles: the .md file */
  path?: string
  /** the team template it was installed from (its name), so the UI can group a team's roles */
  team?: string
}

export interface RulesState {
  sourcePath: string
  /** null until .sldev/rules.md exists */
  source: string | null
  config: { targets: Record<string, boolean>; written: Record<string, string> }
  targets: Array<{
    id: string
    path: string
    readers: string
    exists: boolean
    /** null while there is no source */
    status: 'off' | 'in-sync' | 'create' | 'update' | 'hand-edited' | null
    added: number
    removed: number
  }>
}

export interface CustomAgent {
  id: string
  name: string
  /** interactive command; {prompt} {model} {name} are filled in, the prompt is appended if {prompt} is absent */
  command: string
  /** non-interactive variant, if the CLI has one */
  printCommand?: string
  /** command that continues the most recent session */
  resumeCommand?: string
}

export const DEFAULT_SETTINGS: AppSettings = {
  rootFolder: null,
  recentFolders: [],
  preferredEditor: null,
  sidebarWidth: 280,
  sidebarVisible: true,
  rightPanelWidth: 320,
  rightPanelVisible: true,
  rightPanelTab: 'overview',
  missionLayout: 'columns',
  missionScope: 'project',
  missionCards: 'cards',
  terminalFontSize: 13,
  terminalFontFamily:
    '"JetBrains Mono", "Fira Code", "Cascadia Code", Menlo, Consolas, "DejaVu Sans Mono", monospace',
  tabLayout: 'top',
  notifications: true,
  notificationSound: false,
  shell: null,
  globalHotkey: 'CommandOrControl+Shift+Space',
  defaultAgent: 'claude',
  customAgents: [],
  failoverOrder: [],
  failoverAuto: false,
  factoryModes: {},
  agentProfiles: [],
  agentTools: true,
  projectMemory: true,
  setupSeen: false,
  lastSeenVersion: null,
  assetGroups: {}
}

export type RuntimeSource = 'npm' | 'make' | 'just' | 'cargo' | 'python' | 'compose' | 'go' | 'deno' | 'custom'

export interface RuntimeDef {
  /** stable across detections: `${source}:${relDir}:${name}` */
  id: string
  name: string
  command: string
  cwd: string
  source: RuntimeSource
  /** where it came from, e.g. `web/package.json`; used for grouping */
  group: string
  /** e.g. the script body from package.json */
  detail?: string
}

export interface CustomRuntime {
  id: string
  name: string
  command: string
  /** relative to the project root; '' = root */
  cwd: string
}

export interface AgentOptions {
  /** agent id (claude, codex, cursor, copilot, opencode, gemini or a custom id); unset = claude */
  agent?: string
  model?: string
  /** the agent's approval / permission mode */
  permissionMode?: string
  effort?: string
  /** run in a fresh git worktree */
  worktree?: boolean
  /** non-interactive: print the result and exit */
  print?: boolean
  extraArgs?: string
  /** agent profile id: its role goes to the agent with the prompt */
  profile?: string
}

export interface Task {
  id: string
  name: string
  /** project root this task belongs to, or null for a global task */
  scope: string | null
  kind: 'shell' | 'agent'
  /** relative to the scope root ('' = root); absolute for global tasks ('' = home) */
  cwd: string
  command?: string
  prompt?: string
  agent?: AgentOptions
  createdAt: number
  lastRunAt?: number
}

/** Settings → Phone: which channels have a secret, and Telegram's state; never the secrets themselves */
export interface PhoneStatus {
  telegram: { set: boolean; bot?: string; paired?: string; polling: boolean; error?: string }
  ntfy: { set: boolean }
  webhook: { set: boolean }
}

export interface StoreFiles {
  tasks: { tasks: Task[] }
  missions: { missions: Mission[] }
  connections: { connections: SshConnection[] }
  runtimes: { custom: Record<string, CustomRuntime[]> }
  factoryRuns: { runs: FactoryRun[] }
  automations: { automations: Automation[] }
  savedMissions: { saved: SavedMission[] }
  /** the work board (src/shared/board.ts): items of every project, and each project's pick-up setting */
  board: { items: BoardItem[]; settings: BoardSettings[]; jobs?: StoryJob[] }
  /** eval suites run against agents (src/shared/evals.ts); the eval files themselves live in .sldev/evals */
  evals: { runs: EvalRun[] }
  /** the Review tab's state for pull requests (a mission keeps its own on the mission), keyed by prReviewKey in src/shared/review.ts */
  prReviews: { reviews: PrReview[] }
  /** projects that run in a container, by host folder (src/shared/workspaceTarget.ts containerSettingFor); Linux only */
  projectTargets: { targets: Record<string, ContainerSetting> }
}

/** a mission written in the New mission form and kept to launch later (Save for later) */
export interface SavedMission {
  id: string
  /** the project it was saved in: it's listed there */
  project: string
  /** where the agent works: the project unless another folder was picked */
  root: string
  title?: string
  brief: string
  criteria?: string
  /** mission kind id */
  kind: string
  options: AgentOptions
  worktree: boolean
  base?: string
  /** other agents to run it on as a bake-off */
  compare?: string[]
  issue?: number
  /** an agent wrote it with the sldev-mission skill (its id, or 'agent'); it waits here like any saved mission */
  draftedBy?: string
  createdAt: number
  updatedAt: number
}

export interface WorktreeInfo {
  path: string
  branch: string
  base: string
  /** main repository top-level */
  repo: string
  /**
   * The opened project's folder inside the worktree, with forward slashes (`packages/app`), when the project is a
   * subfolder of its repository; absent at the top. Work starts there (`inWorktree`); git works on `path`.
   */
  sub?: string
}

export interface WorktreeStatus {
  exists: boolean
  /** changed tracked files (staged or not) */
  modified: number
  untracked: number
  /** commits on the branch that its base doesn't have */
  unmerged: number
}

/** One read of the Git view: what refreshGit shows (one call locally, one wsl.exe call in a WSL project). */
export interface GitSnapshot {
  /** false: the folder isn't a git repository (the rest is null) */
  repo: boolean
  status: GitStatus | null
  /** null when reading them failed */
  branches: GitBranchList | null
  worktrees: GitWorktree[] | null
  /** listing the worktrees failed */
  worktreesError: string
}

/** A WSL distro as `wsl.exe -l -v` lists it. */
export interface WslDistro {
  name: string
  version: 1 | 2
  isDefault: boolean
}

/**
 * Where a project's processes run, for the hint under its name. A WSL 1 distro's folder runs on Windows (`local`
 * to the resolver) and says how to convert it; `pathNote` says the distro's PATH couldn't be read.
 */
/** `interop: false`: the distro can't start Windows programs, so agents' hooks and sldev tools can't reach the app */
export type ProjectTarget =
  | { kind: 'local' }
  | { kind: 'wsl'; distro: string; version: 1 | 2; pathNote?: string; interop?: false }
  | ContainerProjectTarget

/**
 * A folder set to run in a container (its ContainerSetting), as Docker answers now: `running` false means nothing of
 * the project's runs until it's started; `problem` says why (stopped, no container by that name, Docker not answering).
 */
export interface ContainerProjectTarget {
  kind: 'docker'
  container: string
  running: boolean
  state: ContainerState
  problem?: string
}

/** What `docker inspect` says about a container name: running, stopped, gone, or Docker itself didn't answer. */
export type ContainerState = 'running' | 'stopped' | 'missing' | 'unavailable'

/**
 * "Run in container" for a project folder (the projectTargets store): the container's name (looked up on every use,
 * so a container recreated under the same name keeps working), its bind mounts (host folder → where the container
 * sees it) and the user processes run as (`uid:gid`, docker exec -u). Its git, gh and files stay on this computer.
 */
export interface ContainerSetting {
  kind: 'docker'
  container: string
  mounts: { host: string; inside: string }[]
  user?: string
}

/**
 * How a mission's agent reaches the app (missions:hookInfo), as its folder's target sees it: Claude's hook settings
 * file and the command that starts the sldev MCP server. Without `settingsPath` and `mcp` (`noHooks` says why) the
 * agent starts with neither and is tracked from its terminal.
 */
export interface HookInfo {
  port: number
  token: string
  settingsPath?: string
  /** `<command> <script> --mission <id>`; env: ELECTRON_RUN_AS_NODE=1 when absent */
  mcp?: { command: string; script: string; env?: Record<string, string> }
  /** set when hooks and the sldev tools can't reach the app from this target: why, and how to fix it */
  noHooks?: string
}

/** `git status --porcelain=v2 --branch` of one working tree (parsed in src/shared/git.ts) */
export interface GitStatus {
  /** short branch name; null when HEAD is detached */
  branch: string | null
  /** commit HEAD points at; null in a repository with no commits yet */
  head: string | null
  detached: boolean
  /** e.g. "origin/master"; null when the branch tracks nothing */
  upstream: string | null
  /** commits the upstream lacks / commits it has that we don't; 0 without an upstream */
  ahead: number
  behind: number
  /** files with staged changes, changes not staged, untracked files, and merge conflicts */
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
}

/** A local or remote-tracking branch, as the Git view lists it */
export interface GitBranchRef {
  /** "feature/x", or "origin/feature/x" for a remote-tracking branch */
  name: string
  /** the branch checked out in this working tree */
  current: boolean
  /** committer date of its last commit, ms since epoch (0 when unknown) */
  committedAt: number
  /** subject line of its last commit */
  subject: string
  /** upstream of a local branch ("origin/x"), or null */
  upstream: string | null
  /** folder of another worktree that has it checked out (git won't switch to it here), or null */
  worktree: string | null
}

/** `git:branchList`: local branches and remote-tracking branches, most recent commit first */
export interface GitBranchList {
  local: GitBranchRef[]
  remote: GitBranchRef[]
}

/** One entry of `git worktree list --porcelain` */
export interface GitWorktree {
  path: string
  /** commit checked out; null for a bare repository */
  head: string | null
  /** short branch name; null when detached or bare */
  branch: string | null
  detached: boolean
  bare: boolean
  locked: boolean
  lockReason?: string
  /** its folder is gone; `git worktree prune` would drop it */
  prunable: boolean
  prunableReason?: string
  /** the repository's main working tree (listed first by git) */
  isMain: boolean
}

export interface DiffStat {
  files: number
  insertions: number
  deletions: number
}

export type HookEvent = {
  mission: string
  sessionId?: string
  type: 'session-start' | 'prompt' | 'tool' | 'notification' | 'stop' | 'session-end'
  text?: string
  /** Claude Code's session transcript, read for token usage */
  transcriptPath?: string
}

/** From the sldev MCP server: an agent reporting on its own mission */
export type McpEvent =
  | { mission: string; type: 'status'; state: 'working' | 'needs_input' | 'done'; text?: string }
  | { mission: string; type: 'output'; text: string }
  | { mission: string; type: 'done'; text?: string }
  /** an agent filed a card on the work board (it lands in Proposed) */
  | { mission: string; type: 'board-add'; card: { title: string; body: string; labels: string[]; priority: 'high' | 'normal' | 'low'; after?: Array<number | string> } }
  /** an agent rewrote a card it was asked to refine (it moves to Proposed) */
  | { mission: string; type: 'board-update'; key: number; card: { title: string; body: string; labels: string[]; priority: 'high' | 'normal' | 'low'; after?: Array<number | string> } }

export type MissionStatus = 'starting' | 'working' | 'waiting' | 'needs-input' | 'ended' | 'failed'

/** a status the mission entered, and when */
export interface StatusChange {
  status: MissionStatus
  at: number
}

/** What a finished mission took: the time it ran and, from the agent's own log on this machine, its tokens. */
export interface MissionSpent {
  /** time it was running (starting, working, waiting or needing you) */
  ms: number
  tokens?: number
  /** USD at API list prices, for the tokens with a known price */
  cost?: number
  /** why there are no tokens: the agent keeps no log sldev reads, or no log was found for this run */
  noTokens?: string
}

export interface Mission {
  id: string
  title: string
  /** exactly what the agent was started with */
  prompt: string
  /** the task as the user wrote it (missions from the New mission form, follow-ups, second opinions) */
  brief?: string
  criteria?: string
  /** the agent's final reply (Claude's last message, or sldev_done), up to 6,000 characters */
  report?: string
  /** set when the report is the agent's terminal screen, for agents that don't report back (no hooks, no sldev_done) */
  reportFrom?: 'terminal'
  /** the reviewer's notes; handed to follow-ups instead of the report when present */
  handoff?: string
  /** what kind of work it is (Build, Research, Plan, a custom kind…); missing = Build */
  kind?: { id: string; name: string; readOnly: boolean }
  /** the mission this one continues or reviews */
  parent?: { id: string; kind: 'follow-up' | 'second-opinion' | 'failover' }
  /** the agent stopped at its usage limit: when, and the line that said so */
  limited?: { at: number; text: string }
  /** the mission that took over after the limit */
  continuedBy?: string
  /** project root the mission belongs to */
  root: string
  cwd: string
  worktree?: WorktreeInfo
  /** for missions without a worktree: HEAD when the mission started */
  baseCommit?: string
  options: AgentOptions
  status: MissionStatus
  sessionId?: string
  taskId?: string
  createdAt: number
  updatedAt: number
  activity?: string
  /** when the agent last showed it's busy: a tool call started (hooks) or the terminal printed something */
  activityAt?: number
  lastMessage?: string
  notification?: string
  /** the stopped container that refused the mission's start: it waits (Needs you) for Start, it didn't run and end */
  containerStopped?: string
  stats?: DiffStat
  /** every status change, oldest first (feeds the usage dashboard) */
  history?: StatusChange[]
  /** the factory run and node this mission works for */
  factory?: { run: string; node: string }
  /** a Lead mission (kind 'lead'): how many workers it may start, and at once */
  lead?: { maxWorkers: number; parallel: number }
  /** a worker a Lead started with sldev_delegate (in a profile's role); the Lead was told it finished, and merged it */
  delegate?: { lead: string; reported?: boolean; merged?: boolean; why?: string; role?: string }
  /** what a Lead or one of its workers took, measured once it finished (src/shared/lead.ts) */
  spent?: MissionSpent
  /** an eval attempt's agent or judge: like a factory stage, it reports to its run, not to you */
  eval?: { run: string; attempt: string; judge?: boolean }
  /** a pass of a repeated mission (src/shared/repeat.ts): its automation (app) or loop (CLI), its number, the total (0 = open-ended) */
  repeat?: { loop: string; pass: number; of: number; accept?: boolean }
  /** Claude Code transcript (from its hooks), for token usage; a host path, also for a mission in a WSL distro */
  transcriptPath?: string
  /**
   * why its agent's hooks were left off (a WSL distro without interop can't reach the app): it's then tracked from
   * its terminal like an agent without hooks
   */
  noHooks?: string
  /** the review cockpit on this mission's diff (src/shared/review.ts): the walkthrough, the reviewer's marks and questions */
  review?: ReviewState
  /** what was done to it from the phone channel (Approve, a reply, a stop…), newest last; shown on its card */
  remote?: { at: number; action: string }[]
  /** a helper (the review cockpit's walkthrough or question about another mission, or a spec's Draft/Refine/Split as `spec:<file>`): hidden from the boards, no notifications */
  explains?: { mission: string }
  /** the issues or cards it suggested (sldev_suggest_issue, its closing file), at most SUGGEST_MAX (src/shared/suggest.ts) */
  suggested?: string[]
  /**
   * its "Lessons and suggestions" closing step: the JSON file an agent without the sldev tools writes, and the file for
   * a spec edit, with the spec it is for; `taken` once the app read them
   */
  closing?: { file?: string; spec?: { path: string; file: string }; taken?: boolean }
}

/** What the Review tab reviews: a mission's change, or a pull request of the repository at `root`. */
export type ReviewTarget = { kind: 'mission'; id: string } | { kind: 'pr'; number: number; root: string }

/** A pull request's review state in prReviews.json; `head` is the commit the marks were made on. */
export interface PrReview {
  root: string
  number: number
  head?: string
  review: ReviewState
  updatedAt: number
}

/** A pull request as the Review tab reads it (gh pr view + gh pr diff). */
export interface GhPrReview {
  number: number
  title: string
  body: string
  url: string
  /** head commit, head branch and the branch it goes into */
  head: string
  branch: string
  base: string
  diff: string
  /** the PR's commits, oldest first: how many came after the head a review was done at */
  commits?: string[]
  /** the issues it closes (at most 3), whose acceptance criteria are the PR's too */
  issues?: Array<{ number: number; title: string; body: string }>
}

export interface ReviewState {
  /** the walkthrough an agent wrote to a file under .sldev/runs; `diff` is what the diff looked like then */
  walk?: { file: string; mission: string; agent: string; status: 'writing' | 'ready' | 'failed'; at: number; note?: string; diff?: string; head?: string }
  /** by part id: looked good, or sent back with a note; `hunks` are the part's hunks it was made on (hunkKey), `head` the commit */
  marks?: Record<string, { ok?: boolean; note?: string; hunks?: string[]; head?: string; at?: number }>
  /** the diff as it was at the last verdict: its hunks (hunkKey) and head commit, for "Since last review" */
  seen?: { hunks: string[]; head?: string; at: number }
  asks?: Array<{ id: string; part: string; q: string; file: string; mission: string; agent: string; a?: string; failed?: boolean; at: number }>
  /** the follow-up the marked parts went back in */
  sent?: { at: number; mission: string; parts: number }
  /** the project's checks, run on a click in the folder under review (src/shared/reviewChecks.ts) */
  checks?: ReviewChecks
}

/** One check of a Run checks: the command, run in its own terminal, and how it ended. */
export interface ReviewCheck {
  name: string
  command: string
  status: 'waiting' | 'running' | 'passed' | 'failed'
  code?: number | null
  timedOut?: boolean
  /** the terminal was closed before the command finished */
  closed?: boolean
  /** the last lines of its output */
  tail?: string
  /** the terminal it runs in, for the full log (gone after a restart) */
  panelId?: string
}

/** A Run checks on the review's folder: keyed by the commit it ran on, so a new commit makes it stale. */
export interface ReviewChecks {
  /** the commit checked out where the checks ran */
  head: string
  /** what the diff looked like then (uncommitted edits in a mission's folder change it without a commit) */
  diff?: string
  /** the folder they ran in: the PR's worktree, or the mission's */
  path: string
  at: number
  status: 'running' | 'done'
  /** dependencies installed first, once per worktree */
  setup?: { command: string; ok: boolean; tail?: string }
  results: ReviewCheck[]
  /** optional checks the project doesn't have */
  skipped: string[]
  /** why it couldn't run at all */
  error?: string
}

export interface ClaudeAsset {
  kind: 'skill' | 'command' | 'agent'
  name: string
  description: string
  source: 'user' | 'project' | 'plugin' | 'synced'
  plugin?: string
  /** the .md file */
  path: string
  /** what to type in Claude Code, e.g. `/review` or `/plugin:skill` */
  invocation: string
}

export interface McpServer {
  name: string
  detail: string
  status: string
}

export interface GhRepoInfo {
  authed: boolean
  repo: string | null
  url: string | null
  defaultBranch: string | null
  error?: string
}

export interface GhWorkflow {
  id: number
  name: string
  path: string
  state: string
}

export interface GhWorkflowInput {
  name: string
  description?: string
  required?: boolean
  default?: string
  type?: string
  options?: string[]
}

export interface GhRun {
  databaseId: number
  displayTitle: string
  workflowName: string
  status: string
  conclusion: string
  headBranch: string
  event: string
  createdAt: string
  url: string
  number: number
}

/** One part of RepoStats: its value, or why it couldn't be read. Parts fail on their own. */
export interface StatsPart<T> {
  /** null when the part failed (see error) or there is nothing (no commits, no releases) */
  value: T | null
  error?: string
}

export interface RepoCommit {
  sha: string
  short: string
  subject: string
  author: string
  /** ISO 8601, author date */
  date: string
}

export interface RepoGithub {
  /** owner/name */
  repo: string
  url: string
  defaultBranch: string | null
  stars: number
  forks: number
  openIssues: number
  openPrs: number
}

export interface RepoRelease {
  tag: string
  name: string
  publishedAt: string
  prerelease: boolean
}

export interface RepoBranchPr {
  number: number
  title: string
  url: string
  isDraft: boolean
}

/** What scripts/gh-stats.sh shows, as data: local git parts and GitHub parts read through gh (read-only). */
export interface RepoStats {
  status: StatsPart<GitStatus>
  lastCommit: StatsPart<RepoCommit>
  /** gh can't be used at all (not installed, not logged in); every GitHub part then carries the same error */
  githubError?: string
  github: StatsPart<RepoGithub>
  release: StatsPart<RepoRelease>
  /** the last workflow runs on the current branch (all branches when HEAD is detached) */
  runs: StatsPart<GhRun[]>
  /** open pull requests whose head is the current branch; [] when detached */
  branchPrs: StatsPart<RepoBranchPr[]>
}

/** One commit of the activity charts (git log --since on HEAD). */
export interface ActivityCommit {
  /** ISO 8601 committer date: the date `git log --since` filters on, so the counts match git's */
  date: string
  /** has more than one parent */
  merge: boolean
  author: string
}

/** One pull request of the activity charts (gh pr list --state all). */
export interface ActivityPr {
  number: number
  createdAt: string
  mergedAt: string | null
  closedAt: string | null
}

/** The data behind the stats panel's activity charts for the last `days` days. */
export interface RepoActivity {
  days: number
  /** the first day of the range (YYYY-MM-DD, local time), what --since was given */
  from: string
  commits: StatsPart<ActivityCommit[]>
  /** fails with the reason when gh is missing or logged out; the commit chart still shows */
  prs: StatsPart<ActivityPr[]>
}

export interface GhIssue {
  number: number
  title: string
  body: string
  url: string
  labels?: string[]
}

export interface GhPr {
  number: number
  title: string
  state: string
  url: string
  isDraft: boolean
  checks: { passed: number; failed: number; pending: number }
}

/** A review, a conversation comment or a line comment on a pull request. */
export interface GhPrComment {
  id: string
  author: string
  body: string
  createdAt: string
  url: string
  /** line comments only */
  path?: string
  line?: number
}

export interface NoteMeta {
  path: string
  title: string
  mtime: number
}

export type CredentialKind = 'password' | 'key' | 'key-file'

export interface CredentialMeta {
  id: string
  name: string
  kind: CredentialKind
  username?: string
  keyPath?: string
  hasSecret: boolean
  hasPassphrase: boolean
}

export interface CredentialInput {
  id?: string
  name: string
  kind: CredentialKind
  username?: string
  keyPath?: string
  /** password or private key text; undefined keeps the stored value */
  secret?: string
  passphrase?: string
}

export interface PortForward {
  id: string
  localPort: number
  remoteHost: string
  remotePort: number
}

export interface SshConnection {
  id: string
  name: string
  host: string
  port: number
  username?: string
  /** agent: ssh-agent / pageant; credential: from the vault; prompt: ask for a password each time */
  auth: 'agent' | 'credential' | 'prompt'
  credentialId?: string
  /** connect through another saved connection */
  jumpId?: string
  remoteDir?: string
  forwards: PortForward[]
}

export interface RemoteEntry {
  name: string
  path: string
  isDir: boolean
  size: number
}

export interface SshPrompt {
  requestId: string
  kind: 'hostkey' | 'secret' | 'confirm'
  title: string
  message: string
  /** for keyboard-interactive / password prompts */
  fields?: Array<{ label: string; secret: boolean }>
}

export interface VaultStatus {
  encrypted: boolean
  backend: string
}

export type PackageManager = 'brew' | 'winget' | 'apt' | 'dnf' | 'pacman' | 'zypper'

export type SetupLevel = 'required' | 'recommended' | 'optional'

export interface SetupCheck {
  id: string
  name: string
  /** what the app uses it for */
  why: string
  level: SetupLevel
  state: 'ok' | 'missing' | 'not-ready'
  version?: string
  /** installs it on this machine; run in a terminal so the user sees sudo/UAC prompts */
  install?: string
  /** finishes setup when installed but not ready, e.g. `gh auth login` */
  fix?: string
  docs: string
  detail?: string
}

export interface SetupReport {
  platform: string
  packageManager: PackageManager | null
  checks: SetupCheck[]
}

export interface DockerContainer {
  id: string
  name: string
  image: string
  /** running, exited, paused, created, restarting, dead */
  state: string
  /** human status, e.g. "Up 3 hours" */
  status: string
  ports: string
  /** host ports published on localhost */
  hostPorts: number[]
  /** docker compose project and service, from labels */
  project?: string
  service?: string
}

export interface DockerList {
  available: boolean
  error?: string
  containers: DockerContainer[]
}

export type DockerAction = 'start' | 'stop' | 'restart' | 'rm'

/** Version details for Settings → About and support requests. */
export interface AppInfo {
  name: string
  version: string
  /** beta builds (`-beta.N`) follow pre-releases; stable builds only stable releases */
  channel: 'beta' | 'stable'
  electron: string
  chrome: string
  node: string
  platform: NodeJS.Platform
  arch: string
  os: string
  /** freezes noticed this session (main-process stalls, unresponsive window) */
  stalls?: string[]
  /** errors noted this session (failed IPC calls, uncaught errors, a crashed window), cleaned for pasting */
  errors?: string[]
}

/**
 * How this copy was installed, which decides what an update does (src/shared/updates.ts):
 * dev: unpacked or development builds (no updates); appimage: a file the user owns, replaced in
 * place with no password; deb: installed system-wide by dpkg, so installing needs an admin password;
 * linux: any other Linux build (an extracted AppImage, a repackaged build) that can't update itself.
 */
export type InstallKind = 'dev' | 'windows' | 'mac' | 'appimage' | 'deb' | 'linux'

export interface UpdateStatus {
  /** unsupported: dev builds, and Linux installs that are neither the AppImage nor the .deb */
  state: 'unsupported' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'
  /** the newer version, once one is found */
  version: string | null
  percent: number | null
  /**
   * the user downloads the new version from the website: unsigned macOS builds (Squirrel.Mac needs a
   * signature), an AppImage in a folder the user can't write, and a .deb with no graphical password prompt
   */
  manual: boolean
  /** how this copy was installed */
  install: InstallKind
  error: string | null
  checkedAt: number | null
}
