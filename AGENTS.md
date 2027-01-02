# AGENTS.md: working on sldev-io

sldev-io is an Electron desktop app: a terminal-first workspace for agentic coding through CLI
agents (Claude Code, Codex, Cursor Agent, GitHub Copilot, OpenCode, Gemini CLI, custom). It is
**not an IDE**: no code editor, files open in the user's editor. Look and feel: Cursor-like, sharp,
monochrome with a slim blue→green→purple brand gradient. It is **free and open source** (Apache-2.0):
no payments, licenses, trials or locks anywhere; GitHub stars and Sponsors are how it's supported.

Repo: https://github.com/ben42-01/sldev-io · default branch `master`

## Commands

```bash
npm ci                    # installs and rebuilds node-pty for Electron (postinstall)
npm run dev:nosandbox     # dev app with HMR (Ubuntu needs --no-sandbox, see README)
npm run typecheck         # tsc for main/preload (tsconfig.node) and renderer (tsconfig.web)
npm test                  # vitest unit tests in test/
npm run e2e -- smoke      # build, then drive the real app (scripts/e2e), screenshots in .e2e-out/
npm run e2e -- missions   # Claude + Codex missions with fake CLIs through every status
npm run e2e -- tour       # every main surface in dark and light, for judging a styling change
npm run dist:linux        # installers into dist/ (each OS builds its own; node-pty is native)
npm run cli:build         # the free sldev CLI → cli/dist/sldev.mjs (its tests run with npm test)
npm run wsl:probe         # Windows only, by hand: wsl.exe timings and prompts (test/wsl.probe.ts), not in npm test
```

Before you call a change done: `npm run typecheck && npm test`, and for UI or behaviour changes an
e2e scenario (add one under `scripts/e2e/scenarios/`) plus a look at its screenshots.

## Architecture

```
src/main/       Electron main process (Node): everything privileged
  index.ts        window, ALL ipcMain handlers, startup order (shell env → hook server → window)
  pty.ts          node-pty sessions with flow control (pause on HIGH water, resume on ack)
  launch.ts       how an agent argv is spawned without a shell (PATH lookup, Windows .exe/.cmd handling)
  exec.ts         the only module that starts processes (child_process, node-pty): exec/spawnProcess (argv), execShell/
                  spawnShell (typed command lines), spawnDetached (editors), ptyLaunch/ptySpawn, the login-shell probe; each
                  call names its WorkspaceTarget, `targetFor(cwd, purpose)` resolves one (local unless index.ts's resolver says otherwise):
                  `app` (git, gh, docker, editors) or `run` (ptys, typed commands, agents, setup, checks); they differ only for a
                  folder set to run in a container (`containerResolver`, the `projectTargets` store, Linux only), whose `run` goes
                  into the container by name and whose `app` stays here; `readyTarget` in docker.ts refuses a stopped container
                  with the reason (`src/shared/containers.ts`, a Start button in the window), never running it here instead
  wsl.ts          WSL distros for main (no electron): `wsl.exe -l -v` versions read once, each distro's PATH from `bash -lic`
                  (handed to spawns by exec.ts as SLDEV_WSL_PATH), its $HOME, its drive mount root (`wslpath -u 'C:\'`, kept per
                  distro by exec.ts for path mapping; `/mnt/` if unreadable), and `project:target` (the Explorer hint); the
                  resolver (`pathResolver`) runs a WSL 2 distro's folder there, everything else locally
  missionTargets.ts what a mission needs from its folder's target (no electron): hook info (`hookInfoFor` in hooks.ts: a WSL
                  distro's agents reach the app through interop, or get no hooks when it's off), agents installed there,
                  paths both ways for prompts, hook payloads, sldev tools, and where usage logs are read (a container's through `docker exec`, appended bytes only, else "not available"); a local folder gets exactly the old answers
  ssh.ts          ssh2 shells, SFTP, port forwards, host-key TOFU (known_hosts.json)
  vault.ts        credentials encrypted with safeStorage async APIs; secrets never reach the renderer (also named
                  secrets: setSecret/getSecret, the phone channel's bot token and URLs)
  phone.ts        the phone channel's network side: alerts to Telegram/ntfy/webhook, Telegram long-poll for the paired
                  chat's commands (asks the window through phone:request/phone:reply, like the Lead), pairing, away delay, quiet hours
  hooks.ts        loopback HTTP server receiving Claude Code hook events and sldev MCP tool calls (token-protected)
  mailbox.ts      the same for agents in a container (no loopback): hook events appended to <project>/.sldev/runs/hooks/
                  <mission>.jsonl and MCP request/answer files there, polled every 250 ms, read by appended bytes only;
                  hookInfoFor writes the mailbox relay, MCP script and Claude settings there (container paths)
  mcpServer.ts    the stdio MCP server agents start (script string, installed in userData); mcp.ts answers its tools
  updater.ts      electron-updater from this repo's GitHub Releases: Windows and the Linux AppImage update themselves, the .deb
                  asks for the admin password (said first), macOS notifies only until signed; install kinds in src/shared/updates.ts
  git.ts, github.ts (gh CLI; createRepo: New project → Create repository on GitHub, only on the dialog's click), runtimes.ts (script detection), claudeAssets.ts (skills/MCP),
  specs.ts        the project's specs: Markdown in .sldev/specs (list, read, write through a rename, create); parsing in src/shared/specs.ts
  notes.ts, fs.ts, editors.ts, shellEnv.ts (login-shell PATH), store.ts (atomic JSON files)
  diagram.ts      code map (imports between folders: TS/JS, Python, Java/Kotlin/Scala, Go, C#, Rust, C/C++, Ruby, PHP), Files (folders
                  and source files of any language) and schema ERD (Prisma, SQL DDL) for the Diagrams panel; parsing in src/shared/diagram*.ts
  docker.ts       container list and start/stop/rm through the docker CLI (shell/logs run in terminals); `containersForFolder`:
                  Settings → Project → "Run in container" (components/ContainerPicker.tsx), running containers that bind-mount the
                  folder or a parent, mapping and user from `docker inspect` (parsed in src/shared/containers.ts); main saves a
                  pick only after looking it up again (`project:setContainer`)
  setup.ts        first-run tool check (git, gh, node, docker, ssh) with per-package-manager install commands
  factory.ts      recipe files (.sldev/factory) and run output files (.sldev/runs, git-ignored)
  newProject.ts   New project → Start from scratch: the empty folder (same checks as a clone's target) and the
                  .sldev/runs/new-project.json the New project mission (kind `new-project`, cheap model) leaves
  sldevSkills.ts  installs sldev's skills into a project (.claude/skills, .agents/skills) and lists/clears .sldev/drafts; no electron (the CLI's `sldev skills` uses it)
  evals.ts        eval files (.sldev/evals/*.yml), prompt variants (.sldev/evals/prompts/*.md) and the check commands of an eval attempt (exit code + output, killed on timeout)
  boardFile.ts    the work board shared through git: .sldev/board.json, written atomically (merging is in src/shared/board.ts)
  profiles.ts     project agent profiles (.sldev/agents/*.md) and export to Claude/OpenCode agent files
  rules.ts        rules sync: .sldev/rules.md → AGENTS.md, CLAUDE.md, GEMINI.md, Cursor, Copilot
  usage.ts        token usage read from local agent logs (Claude transcripts, Codex sessions); reads only the
                  appended bytes on each poll, never whole logs (re-parsing them froze the app)
  missionKinds.ts custom mission kinds: .sldev/missions/*.md (project) and <userData>/missions (user)
  memory.ts       project memory (.sldev/memory.md): read by missions, appended by sldev_remember and "Remember"
  context.ts      project context index: memory, .sldev/context docs, .sldev/pinned.md and skills in a per-project
                  SQLite db (node:sqlite, FTS5 + file edges) under <userData>/context; a cache, rebuilt when a source changes
  stalls.ts       notes main-process stalls and an unresponsive window in <userData>/stalls.log and About diagnostics, each
                  followed by the IPC calls and pty spawns just before it (traceIpc wraps ipcMain.handle; names, durations
                  and sizes only, the ring buffer is src/shared/stalls.ts)
  errorLog.ts     notes errors (rejected IPC calls via traceIpc, main's uncaught errors, the window's, a crashed renderer) in
                  <userData>/errors.log and About → Copy diagnostics; each cleaned by src/shared/errorLog.ts (home folder → ~,
                  secrets masked, cut short). Owns both local logs (errors.log, stalls.log): rotated to .old.log at 1 MB, deleted
                  after 30 days without writes, shown by the log viewer (components/LogsDialog.tsx: About → View logs, palette).
                  Long git checkouts pass CHECKOUT_MS, never run's 30 s; a PR checkout reports git's percentage (git:prProgress)
src/preload/    index.ts = the whole window.api bridge (typed; api.d.ts re-exports the type)
src/shared/     types.ts shared by all processes (settings, Task, Mission, AgentOptions, …) and pure,
                  unit-tested logic: workspaceTarget.ts (where a project's processes run: local, wsl, docker; host ↔ target
                  paths, wrapArgv for wsl.exe --exec, wsl.exe -l parsing, `samePath`: compare worktree paths canonically, never
                  as strings), editors.ts (editor argv: VS Code's `--remote wsl+<distro>` for WSL files), github.ts (gh's
                  missing/not-logged-in messages per target), agents.ts (the agent registry and command builders, used by the CLI too), factory.ts (recipe parse + run state machine), recipes.ts (built-ins),
                  recipeDraft.ts (the recipe builder's draft ↔ YAML, validated by parsing it back), recipeBundle.ts (share/import text),
                  profiles.ts, rules.ts, usage.ts, missionHistory.ts, argv.ts (quoting), status.ts (state → tone),
                  missionPrompt.ts (mission/follow-up/second-opinion prompts and handoff), missionKinds.ts (Build,
                  Research, Plan… templates), failover.ts (usage-limit handoff), context.ts (context parsing, ranking, staleness, prompt lines), screenReport.ts (terminal screen as a report), diagram.ts (import/Prisma/SQL parsers, Files tree, layered and tree layouts, Mermaid export), diagramLangs.ts (per-language import parsers and resolvers over one index), attention.ts (approval prompts on screen), automations.ts (schedules, CI and
                  issue triggers), memory.ts,
                  board.ts (the work board: columns, pick-up order and dependencies, how a card follows its run, story prompts and parsing, PR descriptions, release notes, retro prompts, the board file and its merge), suggest.ts (suggested issues: cap, duplicate check, the footer naming where one came from, the Lessons and suggestions closing lines and file, when a spec is finished), recap.ts (Mission Control's Recap: standup/today/week Markdown from missions, local only),
                  specs.ts (specs: front matter, sections and GitHub anchors, taking an agent's version in section by section, the Draft/Refine/Split prompts, a split's items with their Blocked by and Spec lines),
                  review.ts (the review cockpit: hunks, noise, risk flags, unused new code, the walkthrough an agent writes over the real diff, its prompts), diff.ts (git diff parsing), prs.ts (open PRs and PR detail from gh's JSON, the PR review worktree's create/reuse/move plan), gitGraph.ts (the commit graph: log parsing, lane layout, PR numbers),
                  gitStats.ts (the GitHub stats panel's activity charts: commits and PRs per local day/week),
                  sldevSkills.ts (sldev's own skills: their SKILL.md texts and versions, and the mission/story drafts agents leave in .sldev/drafts),
                  evals.ts (eval files, checks, judge verdicts, the scoreboard), lead.ts (Lead missions: limits, routing by eval results, what workers and sldev_wait say), repeat.ts (repeat loops: when a pass is over, what stops the loop, what the next pass is told; app and CLI),
                  theme.ts (Settings → Appearance: theme resolution, window colours, interface zoom),
                  sessions.ts (the Sessions list: grouping by project, order and numbers), briefTips.ts (the mission form's one tip on a brief, and the project's checks as criteria; local rules),
                  phone.ts (the phone channel: settings, events, masking, the screen guard for Approve, commands and levels)
src/renderer/src/
  lib/            framework-free logic: terminals.ts (xterm sessions), agents.ts (re-exports the agent
                  registry from src/shared/agents.ts, adds commandText), commands.ts (palette + shortcuts), fuzzy.ts (palette
                  matching, highlights, recent picks), theme.ts (applies the theme and zoom), diff.ts, paths.ts
  state/          tiny stores (createStore/useStore in store.ts): workspace (settings), missions, savedMissions (briefs kept
                  to launch later), focus (review focus / focus mode),
                  tasks, runs, runtimes, agents, profiles, factory (the run executor), notes, remote,
                  missionKinds, sessions (the open terminals joined with missions and runs, for the Sessions view and its shortcuts; `initSessions` from App), evals (eval runs: a worktree, a print-mode mission and the checks per attempt), lead (answers a Lead's sldev_delegate/wait/followup/integrate: workers, merges), review (the review cockpit's walkthrough and Ask why helpers, verdicts per part, Send back), specs (a spec's Draft/Refine/Split helpers, edits through its open editor, Split → proposed issues or cards), drafts (takes the drafts agents leave in .sldev/drafts into saved missions and Proposed), suggest (answers sldev_suggest_issue, reads the closing step's files), automations (the trigger loop and repeat passes, while the app is open), board (work board cards
                  and the pick-up loop that starts Agent ready cards as runs or missions)
  dock/           dockview panels: Terminal, Diff, Note, MissionControl (missions board, factory runs, usage; opened from
                  the top of the left ActivityBar), Pipeline, Recipes (recipe library, step-by-step builder, import/export),
                  Dashboard, Agents, Board (the work board in its own tab), Diagram (code map, Files and schema, local parsing, opened from the Explorer header), Preview, Settings
  components/DocsView.tsx  the Docs tab (dock/DocsPanel.tsx, state/docs.ts; F1): the website's guides (`@website/content/docs`) baked in and loaded on
                  demand, with the same search as /docs (website/src/content/docsSearch.ts); `webOnly` sections (installing) are left out (lib/guides.ts). `docLink` keeps guide links in the tab; `DocsLink`
                  opens the guide about a screen (test/docsTab.test.ts checks its targets). A class a guide uses needs a rule in app.css too
  components/     sidebar views and shared UI: the left ActivityBar → Sidebar (sessions, explorer, runtimes, factory, tasks,
                  notes, remote, git: status, fetch, pull, branches (GitBranches.tsx) and the worktrees list (GitWorktrees.tsx) in state/git.ts), the right RightPanel tabs (overview, agents, skills, context, workflows); showView() routes by ViewId
  styles/app.css  all styling; design tokens on :root
website/        the sldev site (Vercel): / is the family's home (src/App.tsx: app, CLI, skills), /app the desktop app
                  (src/AppLanding.tsx), /cli and /cli/commands the CLI (src/cli/, styles scoped under .cli; its TUI mockup follows
                  cli/src/render.ts; src/cli/cliHelp.json is `sldev help`, regenerated with `npm run cli-help` in website/,
                  test/cliSite.test.ts fails while it is stale), /skills the skill catalog (src/catalog/: one page routed by path,
                  /skills/<id>, /skills/{packs,workflows,mcp}/<id>; its data src/catalog/catalog.json is fetched from
                  github.com/ben42-01/sldev-skill-catalog before each build by scripts/catalog.ts, keeping the committed copy when
                  offline; refresh with `npm run catalog`; an MCP server's card never says read-only). Also: api/download.ts (/download/<os>), api/stats.ts (public download counts from GitHub), /changelog from
                  src/content/changelog.json (also baked into the app as What's new), public/install.sh,
                  pages: /features, /download, /privacy… (src/pages.tsx),
                  titles, descriptions, link-preview tags and sitemap.xml from src/content/seo.ts (written into each page's HTML at build,
                  since preview bots run no JavaScript; card images public/og/ via `npm run og`; test/siteSeo.test.ts),
                  /docs guides from src/content/docs.tsx (grouped by `docGroups`, every guide in one group; tutorial videos linked, never embedded; keep the recipe guide in step with src/shared/factory.ts; a new guide
                  also needs website/docs/<id>/index.html, which test/docsPages.test.ts checks)
marketing/promo/ the advert (about 2 min, Plan → Build → Review → Ship), animated with Remotion (own package.json; URL and colours read from website/,
                  music in public/ is git-ignored); see its README. Update a scene when the app UI it shows changes.
                  Also narrated tutorial lessons (src/tutorials/: script.json per lesson, local Kokoro voice via `npm run voice`)
test/           vitest (node env; test/setup.ts stubs window.api)
cli/            the free, open-source sldev CLI (Apache-2.0, its own package.json, bin `sldev`): daemon.ts owns the
                  ptys (src/main/pty.ts with a headless-screen sink), the hook/MCP server (src/main/hooks.ts in the CLI's own data folder, cli/src/paths.ts)
                  and a Unix socket; tracker.ts is the mission status logic for panes; tui.ts the tabbed view (top tabs, grouped sidebar, popups; render.ts draws it; frame.ts lays each frame onto cells and writes only those that changed, since whole-screen repaints flickered on Windows);
                  loops.ts the repeat loops (`sldev new --repeat`); runtimes.ts the project's runtimes (`.sldev-cli/runtimes.json` plus src/main/runtimes.ts's detected scripts; started as a shell
                  tab with the command typed in once its prompt is up, never again on restore: `sldev runtime`, Ctrl-b r); briefs.ts the CLI's project folder `.sldev-cli/` (briefs launched by `sldev launch`/Ctrl-b b, project kinds in `kinds/`; the app never reads it, the CLI never touches `.sldev/drafts`); workflows.ts (gh runs), editor.ts (sldev open), clean.ts; skills.ts the CLI's own skills (sldev-conductor: an agent in an `--allow-spawn` pane runs others and merges their branches), installed by `sldev skills install` next to the app's; repo.ts and usage.ts the rules, memory, recall and usage commands. Tests in cli/test (run by npm test)
scripts/e2e/    Electron harness, fake agent CLIs (fakebin/), scenarios/
```

### Software Factory

A recipe is a graph of stages (`needs`); agent stages are missions in print mode, run stages are
terminals, the pr stage waits for a click. `src/shared/factory.ts` is the pure state machine (every
transition is unit-tested); `state/factory.ts` does the side effects: worktrees, missions, commits
after every stage, merging parallel branches at the fan-in. Hand-offs between stages are files in
`<worktree>/.sldev/runs/<run>/`. A restart pauses runs; nothing re-runs on its own. Each new worktree
gets its dependencies installed once (`setupCommand`, or the recipe's `setup:`), and print-mode stages
run with the agent's `unattendedMode` (Settings → Software Factory), because nobody is there to approve.
A worktree holds the whole repository, so a project opened in a subfolder of it (`WorktreeInfo.sub`, from `git rev-parse
--show-prefix`) works in that folder of every worktree (`inWorktree` in `src/shared/workspaceTarget.ts`): stages, run files,
setup (the top only if the folder has nothing to install), worktree missions and evals. Git and the review diff stay on the
worktree's top, where git's paths start.

### Data flow for a feature

renderer UI → `window.api.x.y()` (preload) → `ipcMain.handle('x:y')` in `src/main/index.ts` →
module in `src/main/`. Push events go back with `webContents.send` and preload `on(channel)`.
Persisted state uses `JsonStore` in userData (`~/.config/sldev-io` on Linux); store files are
typed in `StoreFiles` in `src/shared/types.ts`.

## Invariants (things that broke before)

- **Terminal sessions live outside React** (`lib/terminals.ts`). Panels attach and detach the
  xterm DOM. Sessions are disposed only when a panel is *closed*. Don't create terminals in
  components, and don't re-add React StrictMode: its double mount kills the dock and the ptys.
- **Resize**: refit the xterm grid on every ResizeObserver frame (rAF), but tell the pty only after
  60 ms of quiet (each SIGWINCH makes TUIs redraw). Hidden or tiny hosts (<20px) are skipped.
- **pty output** is batched and acknowledged: every `pty:data` chunk must be `ack`ed after
  `term.write` completes, or the pty stays paused.
- **Missions**: Claude Code gets `--settings <userData>/claude-hooks.json`, and the hooks POST
  to the loopback server. Never touch the user's `~/.claude/settings.json`. Other agents are
  tracked from terminal activity: output means working, 5 s quiet means ready, and a bell or
  OSC 9/777 means needs you. Agent-specific behaviour belongs in `src/shared/agents.ts`, never `if (agent === …)`
  scattered through the UI. The app is agent-agnostic: don't add Claude-only UI unless the
  feature is Claude-only by nature (slash commands, subagents, MCP). Skills are plain SKILL.md
  folders, so any agent can run them (`skillPrompt` in `src/shared/agents.ts`).
- **Free, no locks**: there is no license, trial, beta window or paywall, and nothing may lock the app or hide a feature.
  Support links (Star on GitHub, Sponsor in Settings → About and the palette) come from `sourceUrl`/`sponsorUrl` in
  `website/src/content/site.json` (`__SOURCE_URL__`/`__SPONSOR_URL__`); sponsoring never unlocks anything.
- **Privacy**: no telemetry. A new network request from the app means updating `website/src/content/legal.tsx`
  (`/privacy`) and `legal.updatedAt` in `site.json` in the same change.
- **Secrets**: credential secrets are resolved in main only. Don't send them over IPC and don't log them.
- **Factory**: never add agent-specific behaviour to the runner; stages talk to agents only through
  prompts, files and (optionally) the sldev MCP tools. Pushing (the pr stage) only happens on a click.
- **Mission kinds**: the closing lines of a mission prompt come from its kind (`src/shared/missionKinds.ts`), never
  hard-coded: a Research mission told to "summarize what changed" goes and changes something. Freeform sends the
  brief exactly as written (no memory line either). Read-only kinds preselect the agent's `readOnlyMode`.
- **Project context**: the Markdown in `.sldev/` is the source of truth and the SQLite index is a disposable cache;
  never store anything only in the index. Prompts point at notes (absolute path and line), they don't paste them, and
  Freeform missions get nothing added. No embeddings or remote calls: search stays local.
- **Reports**: a mission's report is the agent's own (Claude's Stop hook, `sldev_done`). Agents that don't report back
  get their terminal screen after the prompt instead (`reportFrom: 'terminal'`, `src/shared/screenReport.ts`), and the UI
  says so; a real report always replaces it, never the other way round.
- **Needs you** for agents without hooks: a bell, OSC 9/777, or their approval prompt on screen (`asks` per agent in
  `src/shared/agents.ts`, `src/shared/attention.ts`), checked as output arrives and only below where the user last typed, so an
  answered question doesn't count. Mission details say how each agent's status is known (`statusSource`).
- **Usage limits**: what counts as "hit the limit" is per agent (`usageLimit` in `src/shared/agents.ts`), checked only against
  the last lines of output; the handoff to the next agent replaces the limit line, or the next agent's own echo of its
  prompt would flag it too. Factory stages continue on their own only with Settings → Agents → continue automatically.
- **Automations** run only while the app is open, skip (never catch up) a time missed while it was closed, never start
  a second thing while their last one is live, and never push.
- **Board pick-up** (`src/shared/board.ts`, the Board tab: `dock/BoardPanel.tsx`) follows the automation rules: only while the app is open,
  never more than the set number of cards at once, never pushes. Work only moves a card forward (Agent ready → In progress →
  Review); a card the human put in Backlog, Review or Done stays there. Moving a card back to Agent ready forgets its finished
  run so it can be picked up again; a card that can't start goes to Backlog with the reason, never retried every tick.
  A card in Review whose work isn't merged keeps its slot (`holdsSlot`, "Wait until Done", on by default), so the next card
  starts only once the last one's PR merged; parallel starts on stale bases made cards conflict four times. Each card branches
  from the default branch as it is on the remote right after a fetch (`pickupBase` in src/main/git.ts; a base set in the pick-up
  settings instead), never from the branch the main checkout is on; a fetch that fails sends the card to Backlog, never a stale
  start. `started.base` records the commit.
  Cards an agent files or rewrites (`sldev_board_add`, `sldev_board_update`, the story-writing missions of Write stories and Refine)
  always land in Proposed, and only a person approves them into Agent ready, so agents can't feed pick-up themselves.
  Story missions are read-only; agents without the sldev tools write their stories to a JSON file under `.sldev/runs/`. A merged PR
  (asked through gh every 5 minutes for cards in Review, and on window focus at most every 30 s; a run's PR is recorded, a mission's
  is found by its worktree branch) moves its card to Done; Clear Done/Backlog (`clearColumnFlow`) deletes a column's cards with their
  worktrees after asking, and never while an agent is at work in one; imported issues are closed by their run's PR.
  A card with `blockedBy` (card numbers; agents set it with `after`) isn't picked up until those are Done and their PRs merged
  (a card dragged to Done with its PR open still blocks, `unmergedDone`, and its PR keeps being asked about); manual Start can
  override from the menu. `spent` (time, agents, tokens from local logs) is measured once its work finishes and is not a change
  to the card (no `updatedAt` bump). Retros are read-only missions whose lessons go to `.sldev/memory.md` (sldev_remember, or a
  JSON file the app adds), never anywhere else.
- **Board in git** (`.sldev/board.json`, opt-in per project, `src/main/boardFile.ts`): only the shared fields are written
  (`SHARED` in `src/shared/board.ts`); runs, missions, state and spend stay local. The file is read before it is ever written
  (focus, every tick, before each write), merged card by card by `updatedAt`, deletions kept as tombstones. Conflict markers or
  bad JSON stop the sync with the reason on the board and the file untouched. The app never commits it.
- **Board tracked in GitHub issues** (`src/shared/tracker.ts`, opt-in per project, plan in docs/github-tracker.md): open issues with an
  `agent:` label are the cards, merged in at the PR rhythm; the app writes only status labels (working/review/blocked/proposed) and one
  comment each for the PR and a card that couldn't start, never edits or closes an issue. `agent:ready` is written only as the direct
  result of a person's move (`personMoved`: drag or Approve), never by a poll, tool, agent or automation. A label change seen on GitHub
  moves a card only between Proposed, Agent ready and Backlog and never while its work runs; `tracked.label` (what GitHub last said)
  tells a person's change from the app's own pending write. `Blocked by: #n` lines are the order; open issues off the board are `waitsOn`.
- **Suggested issues** (`src/shared/suggest.ts`, `state/suggest.ts`, G3): `sldev_suggest_issue` goes main → window (`suggest:request`,
  like the Lead's tools) and makes an issue with only the proposed label on a linked board, else a card in Proposed; never ready, never
  past Proposed. At most `SUGGEST_MAX` (3) per mission (`Mission.suggested`), and a title an open issue or card already has is refused
  (one at a time per project, so parallel calls can't slip past). Eval attempts and helpers can't suggest. The body's footer names the
  mission or run stage, and the card shows it (`suggestionSource`). "Lessons and suggestions" is a closing step, never hard-coded: a kind
  turned on in Settings → Agents (`lessonsKinds`) or a custom kind's `lessons: true` gets `closingPrompt` appended in `startMission` (not
  Freeform, follow-ups, factory stages, evals, helpers, repeats or a Lead's workers); a recipe has it as its own `lessons: true` stage (in
  the built-in Feature recipe). Agents without the sldev tools write a JSON file; a spec the work came from (its `Spec:` line) gets an
  edit in a file of its own. `Mission.closing` names those files; when the mission stops they are read once: lessons to memory,
  suggestions through the same cap and check, a spec edit to the spec's editor as parts to take in, never written by itself. A building
  spec whose issues are all closed (and cards Done or gone) offers Done; only the person's click sets it.
- **Evals** (`src/shared/evals.ts`, Mission Control → Evals): every attempt gets its own worktree from the eval's `base`
  (default: HEAD when the run started), setup is committed before the agent starts so the diff is the agent's alone, and the
  agent runs in print mode with the factory's unattended mode. Checks run after it exits; a judge is a second print-mode
  mission that writes `VERDICT: PASS|FAIL` to a file under `.sldev/runs`. Eval missions carry `eval` (like `factory`): no
  notifications, no failover, kept out of the missions board and Recap. Only while the app is open; a restart stops running
  attempts (Continue starts the queue again), and nothing is pushed. Deleting a run removes its worktrees and branches.
  Prompt variants (`.sldev/evals/prompts/*.md`) are part of the contestant (`agent/model+prompt`) and go before the brief;
  `routeAgent` ignores attempts with a variant, since they measure instructions, not agents.
- **Review cockpit** (`src/shared/review.ts`, `components/ReviewCockpit.tsx`, the Review tab's Walkthrough view): parts can only
  claim hunks that exist in the real diff, and every hunk no part claims is still shown ("Not in the walkthrough"), so an agent can
  never hide a change; noise is folded, never dropped. Walkthrough and Ask why agents are helpers (`explains` on the mission, like
  `eval`): print mode with the unattended mode, told to write one file under the project's `.sldev/runs` and change nothing else,
  kept off the missions lists and Recap, no notifications or failover. Send back is one follow-up to the mission's own agent; nothing
  is committed or pushed.
  The tab reviews a `ReviewTarget` (a mission, or a PR: `{ kind: 'pr', number, root }`), resolved in one place,
  `state/reviewTargets.ts` (diff, folder, base, where the state lives: on the mission, or `prReviews.json` with the PR's head);
  components get a `ReviewSource` and never check the kind. Old layouts with only `missionId` still open.
  Re-review compares hunk contents (`hunkKey`: file plus +/- lines, no line numbers), never commits, so it survives rebases,
  force pushes and uncommitted work: a mark keeps the hunks it was made on and holds only while they're the same (`carryMarks`),
  and `seen` (the diff at the last verdict, with its head) is what "Since last review" filters against.
  One checkout per PR at a time: the renderer shares one in flight (`checkOutPr`) and main queues `prWorktree`/`removePrWorktree`
  per repository and PR (`onePerPr`); a helper on a PR whose checkout failed stops with the reason, never runs in the main checkout,
  and Explain reuses the diff the tab read while the PR is at the head just checked out (`readAt`).
  Opening a PR fetches and checks out nothing (its diff is `gh pr diff`; a big repo's checkout takes minutes): the PR's worktree is made
  by `checkFolder` the first time Run checks, Explain the change or Ask why needs it (`Checking out #n…` on that button, a failure shown
  there), and one already at the PR's head is used for files from the start (`findPrWorktree`, read-only). gh fields an older gh may not
  know (`PR_OPTIONAL_FIELDS`, `fieldsWithout` in src/shared/prs.ts) are asked through `ghFields` in src/main/github.ts, which asks again without them.
  Run checks (`src/shared/reviewChecks.ts`, `state/reviewChecks.ts`) runs only on its click, in the resolver's `checkFolder` (a PR's
  own worktree, never the main checkout), installs dependencies once per worktree (`setupPlan`'s marker), runs each check in its own
  terminal with `CI=1` (killed after 15 min), and keeps the result on the review keyed by head commit (and diff), so new commits make it stale.
- **Ship bar** (`src/shared/ship.ts`, `components/ShipBar.tsx`, the Review tab of a worktree mission): checks come from the branch's
  Actions runs (`gh run list`), not `statusCheckRollup`, which fine-grained tokens can't read. GitHub is asked only while the tab is on
  screen (15 s while a run is going, 60 s otherwise). Push, PR, re-run and merge happen only on a click; merging is `gh pr merge
  --match-head-commit` with the reviewed commit, after `confirmAction`, and changes nothing local. A local merge needs the main checkout
  on the base branch and undoes itself on a conflict.
  A pull request's Review tab gets `components/PrShipBar.tsx` instead (the source has `pr`): its head branch's runs, Approve, Request
  changes / Comment (`PostReviewDialog.tsx`: the parts' notes on their first changed line, `reviewDraft`/`anchorOf` in src/shared/review.ts,
  notes whose lines changed go in the summary) and Merge, all one review or merge of the reviewed commit (`commit_id`, `--match-head-commit`)
  through `gh api …/pulls/<n>/reviews`, on a click only; new commits since the review block merging until it is refreshed.
- **Specs** (`src/shared/specs.ts`, `state/specs.ts`, the Notes view's Specs section, opened in `NotePanel` with `spec`): the files
  in `.sldev/specs/` are the truth (front matter `status`, `issues`/`cards`; the context index reads them as docs). Draft, Refine and
  Split are helpers like the review cockpit's (print mode, unattended mode, `explains: { mission: 'spec:<file>' }`, one file under
  `.sldev/runs`); their output is only shown. An agent's version is taken in section by section, applied to what the editor holds
  now (through `editSpec`, never over the person's typing). Split creates on a click only, issues only with the proposed label (cards
  in Proposed on a board not linked to GitHub), in order (`Blocked by:`), each with its `Spec:` line; a picked-up card's brief points
  at that section by path and line (`specBriefLine`), never pasting it.
- **sldev skills** (`src/shared/sldevSkills.ts`): they only ever create drafts. Missions and stories go through `.sldev/drafts/` (git-ignored),
  which the app takes in while it is open (saved missions, the board's Proposed column) and then empties; nothing an agent drafts
  launches or reaches Agent ready without a person. Recipes and evals are written where the app already reads them. Install never
  overwrites a hand-edited copy unless asked; bump `SKILLS_VERSION` when a skill's text changes, and keep each skill's example in step
  with its parser (test/sldevSkills.test.ts parses them). They are also public in the downloads repo's `skills/` (`npx skills add
  ben42-01/downloads.sldev.io`): run `npm run skills:publish` after changing one.
  Every skill ends with a check step: the agent runs `sldev_check` (MCP) or `sldev skills check <file>`, both `checkSkillFile`, which
  reads the file exactly as the app will, and says it's done only once it passes. A draft the app can't read is renamed `.bad` and the
  toast says why; mission front matter that isn't YAML (an unquoted colon in a title) is read line by line instead of set aside.
- **Lead missions** (kind `lead`, `src/shared/lead.ts`, `state/lead.ts`): only a Lead may call sldev_delegate, wait, followup and
  integrate (main checks the caller's kind; the CLI has none). Main can't start missions, so it forwards those calls to the
  window (`lead:request`/`lead:reply`) and waits. Workers run in print mode with the unattended mode, each in a worktree
  branched from the Lead's branch, carry `delegate`, show inside the Lead's card (not as missions of their own), and can't
  delegate. `maxWorkers`/`parallel` are hard limits. sldev_wait returns within 45 s (agents' tool calls time out), so the
  Lead calls it again. Integrating merges worker branches into the Lead's own worktree; a conflict stops there for the Lead
  to resolve. Nothing is pushed: the human reviews the Lead's branch. "auto" routes to the best agent on the project's evals.
- **Repeat** (`src/shared/repeat.ts`): a pass ends only on a signal that can't be mistaken: the agent's process exits
  (print mode, the default) or the user accepts it. Never end a pass on a Stop hook or a quiet terminal: a turn can end
  with a question. Passes share the first pass's worktree and each is committed there; in place, nothing is committed.
  A restart pauses a loop mid-pass (Run now continues), a pass that hits the usage limit ends the loop (no failover),
  and nothing is pushed. A repeat is one brief run again, not a recipe: the CLI's loops don't make it a `sldev run`.
- **Phone channel** (`src/shared/phone.ts`, `src/main/phone.ts`, `state/phone.ts`, Settings → Phone): off until a channel is set up.
  Every connection goes out from main (alerts POSTed, Telegram long-polled); nothing listens on a port. Secrets (bot token, ntfy and
  webhook URLs, the pairing) live in the vault and never reach the window. Alerts go through `notify()` in `state/missions.ts` and
  leave only after the window has been in the background `awayMinutes`, are dropped if the mission moved on, and carry the title,
  agent and a few masked screen lines (`maskSecrets`), never diffs or files. Only the paired Telegram user and chat are answered,
  strangers get no reply. Levels (notify < respond < operate) are set only in the app. Whatever the level, nothing from a phone
  pushes, merges, deletes, runs a shell command or changes settings: those requests don't exist in `PhoneRequest`. Approve sends
  the agent's keys (`answers` in `src/shared/agents.ts`, plus any [y/N]) only while the screen's `fingerprint` still matches the
  alert's, so a tap can't land on a later question. `/new` only shows a draft: its Start button (one use, 10 minutes) starts it, always in a
  new worktree and with the agent's normal permission prompts, never the unattended mode. Stop's button asks first;
  `/run`, `/spec`, a stage's approval and cards whose work is a recipe or a Lead (`runsUnattended`) also need `unattended` (off by default), since
  those agents get no permission prompts; the window checks it (`mayRunUnattended` in state/phone.ts). A pull request and a bake-off stay at the
  desk (`deskOnly`). A button carries its whole request and main checks `REQUEST_LEVEL` on every tap; a card or stage that changed since it was
  shown (`seen`, `attempt`) is refused. A run's text only reaches prompts, never a recipe's `run:` commands: keep it so. add an agent's `answers` only after checking its real prompt. Reply types one
  line only into an agent that's waiting (never into a menu). Every remote action is kept on the mission (`remote`) and shown on its
  card. "Pause phone control" refuses all commands and keeps alerts. Tests use a fake Bot API (`SLDEV_TELEGRAM_API`,
  scripts/e2e/telegram.cjs; phone.cjs, phone-work.cjs), never the real one.
- **Sessions** (`components/SessionsView.tsx`, the left sidebar's default view): a row's number is the one Alt+number (Ctrl on macOS) goes to,
  so both come from `groupSessions`. New session (`lib/newSession.ts`) starts an agent without a brief: a Freeform mission with an empty prompt.
  CLI keys (`lib/prefix.ts`, Ctrl-b then a key) are off by default, since tmux and the CLI in a terminal need Ctrl-b. Terminals show commands
  through `withoutInternals` (`src/shared/agents.ts`), never the hooks file or MCP JSON.
- **One copy of the app** (`onlyCopy` in `src/main/index.ts`): the installed app takes Electron's single-instance lock, since a second copy
  rewrites `claude-hooks.json` and `mcp-endpoint.json` and breaks the first one's agents. `npm run dev` doesn't take it. `installUpdate`
  releases it before `quitAndInstall`, because the updated AppImage starts before the old one has quit.
- **Layout restore** must not re-run commands: restored runtime/task panels wait for Enter, and
  restored missions resume their session instead of re-sending the prompt.
- **Agent spawning**: agents start from an **argv array** (`agentCommand` in `src/shared/agents.ts` returns one
  element per argument, never quoted) and main spawns it without a shell (`src/main/launch.ts`: a real
  `.exe` first, npm `.cmd` shims unwrapped to `node <script>`, versioned launchers like Cursor's `agent.cmd`
  run as `versions\<newest>\node.exe index.js`, cmd.exe only as a last resort, and a `.ps1` next to the `.cmd`
  for multi-line prompts cmd.exe can't take). Never join an agent command into a string or run it through `cmd /c`/`sh -c`: on
  Windows that once delivered the prompt as the single word "need". `commandText()` is for display only.
  `src/main` starts processes only through `src/main/exec.ts` (test/exec.test.ts greps for it); a local target takes exactly
  the old code path, and a WSL argv goes after `wsl.exe … --exec bash -lc 'exec "$@"' sldev`, still one element per argument
  (`wrapArgv` in `src/shared/workspaceTarget.ts`), never after `--`, where the distro's shell would parse it again.
  An agent never starts in a distro whose PATH wasn't read: what it starts with (hook info, installed agents, prompt paths)
  comes from `distroEnvReady` in `src/main/wsl.ts`, which waits out a cold start (60 s) and otherwise rejects, never guessing
  `/mnt/` or falling back to `bash -lc`'s PATH (where a Windows install can come first); the window never caches a failure.
  Shell strings (`command: string`) are for user-typed runtime/task commands; on Windows they run in cmd.exe,
  except a command starting with a `.ps1`, which goes to PowerShell (cmd.exe would open it in Notepad).
- **The CLI** (`cli/`) is open source: it may import only `src/shared/*` and the Electron-free `src/main/` modules it
  already uses (pty, exec, launch, hooks, mcp, git, github, editors, rules, memory, context, missionKinds, sldevSkills, runtimes), never the UI.
  Keep those modules free of `electron` imports (they take a data dir or a sink instead). The client checks the
  daemon's version on connect (`connect` in `cli/src/client.ts`): a daemon left by an older sldev is replaced when nothing
  runs in it, and the daemon answers every command, an unknown one with an error, because a silent one hung `sldev` after
  upgrades. Bump `cli/package.json` and `cli/src/version.ts` together. It has its own data folder
  (`~/.config/sldev`, `dataDir` in `cli/src/paths.ts`) and config (`<data>/config.json`, `cli/src/config.ts`), and shares
  code with the app, not state: it never reads the app's settings, and only `sldev clean --orphans` reads the app's records
  (`appDataDir`), read only. A daemon left by sldev 0.4 in `<app userData>/cli` is kept while it runs panes, else replaced. Panes survive a reboot through
  `<data>/sessions.json` (`cli/src/sessions.ts`, written on every change but output, not only on exit): the next daemon reopens
  shells in their folder and resumes agents only through their resume (`restorePlan`), never by sending the prompt again; print
  runs, repeat passes and children come back ended. `sldev stop` forgets them. Its only network requests are the update check
  (`cli/src/updates.ts`: the TUI asks the npm registry for sldev-cli's `latest` at most once a day, cached in `<data>/update.json`,
  each version announced once; off with `updateCheck: false`, `SLDEV_NO_UPDATE_CHECK` or `CI`; tests never pass the `update`
  service) and the workflows view (`sldev workflows`, Ctrl-b w), which asks GitHub through the user's `gh`, and only while it's open. Another one means updating
  `/privacy` like the app. `sldev clean` never removes a worktree a live pane, an unfinished loop or the app (its missions,
  runs, automations) uses. No `sldev run`: the factory stays in the app.
  A request from inside a pane (the client sends `from` when `SLDEV_MISSION_ID` and `SLDEV_CLI_DAEMON`, the daemon's
  random instance id, are both set) is guarded in `guard` in `cli/src/daemon.ts`: `new` only with the pane's `--allow-spawn <n>`
  (children: worktree, print, no failover, can't spawn, git push blocked through env config), `send`/`kill`/… only on its
  own children, `ls`/`read`/`wait` open, the rest refused. A new command must go in `OPEN` or `CHILD_ONLY` on purpose, or it's
  refused from panes. The guard changes the protocol's meaning, so bump the CLI version with it (an older daemon ignores `from`).
- **Destructive actions** ask first with `confirmAction`/`confirmDelete` (`components/Modal.tsx`,
  flows in `lib/removals.tsx`), saying what is removed and kept. Never `window.confirm`/`alert`.
  Worktrees are removed without `--force` unless the user ticked "discard", and never while something
  runs in them.
- **Delete all missions** (Mission Control; `src/shared/missionCleanup.ts` plans, `clearMissionsFlow` in `lib/removals.tsx` asks and removes):
  missions sharing a worktree go or stay together (a follow-up only records its `cwd` inside its parent's worktree), as do a Lead and its
  workers. What still runs (also an agent idle at its prompt), or is in an unfinished run or repeat, stays with the reason; uncommitted work stays unless "discard" is ticked.
- **Styling** (UI guide look): OKLCH surface ladder (`--background` < `--surface` < `--surface-raised` <
  `--muted`, borders above), radius scale (`--radius-xs/sm` chips, `--radius` 6px buttons/inputs,
  `--radius-lg` cards, `--radius-xl` modals, `--radius-full` pills/dots), and an inner radius smaller
  than its container. Buttons: `.btn` secondary, `.btn.primary` light-grey fill (one per area),
  `.btn.ghost`, `.btn.danger` (destructive only on hover); focus-visible ring. Colour means state only,
  through `src/shared/status.ts` (`missionSignal` etc. → tone) and `StatusDot`/`StatusPill`: working
  green, attention amber, error red, review blue, done teal; pulse = live activity (ping halo, never
  blink). The aurora border (`.aurora`) is for containers only (cards, modals, board icons), never
  buttons or inputs, and a status border wins over it. Dialogs use the shared `Modal` (`<dialog>`).
  Field labels are uppercase 10px; hints under fields explain the effect. Every async region has
  empty/loading/error states (`components/States.tsx`). Icons come from lucide-react (1.5px, square caps)
  and icon-only buttons get `title` and `aria-label`.
- **Themes**: dark (default), light and "match system" (Settings → Appearance). Light mode only redefines tokens
  (`:root[data-theme='light']` in app.css), so never hard-code a colour in a rule or a component: use the ladder, `--tint`
  for faint washes, `--overlay` behind dialogs, `--shadow`/`--shadow-strong`, `--code-bg`. Things drawn outside CSS follow
  `appearance` in `lib/theme.ts` (xterm palette in `lib/terminals.ts`, CodeMirror in `NotePanel.tsx`, dockview in `Dock.tsx`).
  The theme is resolved in the renderer (main's `nativeTheme` stays on "system", so a previewed dev site keeps the OS
  scheme); main gets the resolved one for the window background and title-bar buttons, and passes it to the preload as
  `--sldev-theme=` so the first paint matches. Check a UI change in both: `SLDEV_E2E_THEME=light npm run e2e -- <scenario>`.

## Gotchas

- **TypeScript 7**: `paths` entries must start with `./`, and there's no `baseUrl`.
- **Exact versions** in package.json. Add deps with `--save-exact` and prefer versions at least two weeks old.
- **npm 10.9 crashes** (`reading 'edgesOut'`) when installing some packages, vitest for example.
  Install those with `npx -y npm@11.6.2 install …` and check that `npm ci --dry-run` still works.
- **Ubuntu sandbox**: Electron needs `--no-sandbox` here (chrome-sandbox SUID).
- **gh** is a snap on the dev box and can't read repos under /tmp.
- **Electron 45**: use the async `safeStorage` APIs; the sync ones are deprecated.
- **Linux release builds run on `ubuntu-22.04`**, not `ubuntu-latest`: native modules link against the
  runner's glibc, and a newer runner makes the app fail to start on older distros. The release workflow
  rejects anything above glibc 2.35. It compiles with clang 15 there, because gcc 11/12 reject Electron's V8 headers.
- **Linux ships an AppImage and a .deb**, both listed in one `latest-linux.yml` (each updater picks its own file). The
  AppImage (`toolsets.appimage` pinned for the static runtime: no libfuse2 on Ubuntu 24.04+) is what install.sh installs and
  updates without a password; the .deb installs under /opt, so electron-updater needs pkexec/gksudo and a password.
- **ssh2 `hostVerifier`** is async (callback); the typings need a cast through `unknown`.

## Testing without side effects

Never run a real `claude`/`codex` mission, dispatch a real workflow, or push from tests, because
they spend the user's quota or touch real repos. The e2e harness runs against a temp git repo with
fake CLIs in `scripts/e2e/fakebin/`. `claude` fires the hook events from `--settings` and edits
files; `codex` prints, goes quiet, then rings the bell. Add a fake there for a new agent.

## Workflows and releases

- `.github/workflows/ci.yml`: typecheck, test and build on pushes to `master` and on PRs (not on every branch push).
- `.github/workflows/cli-windows.yml`: the CLI's tests on Windows, only when files the CLI is built from change.
- `.github/workflows/release.yml`: push `release/<version>` to build Linux, Windows and macOS
  installers and attach them to GitHub release `v<package.json version>`. Bump the version
  first. Builds are unsigned for now.

## Production docs

`docs/go-to-production.md` is the owner's launch guide (phases, accounts, secrets, runbooks). Keep it in sync
when you change releases. `docs/v1-roadmap.md` is the 1.0 scope, its status and what still
needs checking against the real agent CLIs. Work happens on `master` (the old `v1` branch was removed on 2026-11-20);
releases are still cut from `release/<version>` branches, and pushing `master` builds nothing but CI.

## Skills

Step-by-step playbooks live in `.claude/skills/*/SKILL.md`. Claude Code loads them automatically;
other agents can read them as plain Markdown:

- `verify-in-app`: run and extend the e2e harness, read screenshots
- `add-agent-cli`: add or fix a built-in agent CLI
- `add-feature`: new sidebar view, panel, IPC channel or persisted store, end to end
- `cut-release`: version bump, release branch, watching the build

## Conventions

- Match the surrounding code: small modules, comments only for the non-obvious "why", no
  default exports, named functions, `void promise` for fire-and-forget.
- Commit messages: imperative summary line, optional body. Don't commit `out/`, `dist/`,
  `.e2e-out/`, or anything secret.
