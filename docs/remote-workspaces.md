# Projects in WSL and Docker: plan

> **Status (2026-12-14):** WSL is done: W0–W4 merged (PRs #50–#55) and checked on real Windows; it ships in 1.1.0.
> It was built phase by phase with the Factory recipe `.sldev/factory/wsl-workspaces.yml` (one run per phase).
> Docker is the later plan below, not being built yet. WSL first, Docker second. SSH missions are out of scope: the Remote view keeps its shells, files and port
> forwards, and that's all SSH gets. Decided: **WSL 2 only**, and the **mailbox** for Docker's hooks and MCP.

**The goal:** a project that lives in a WSL distro, or whose code runs in a Docker container, gets the whole
app: missions with live status, worktrees, git, Review (Explain the change, Ask why, Run checks), the Ship bar,
Board pick-up, Factory, Evals, Lead missions, repeats, usage, context and memory. The same features as a local
project, not a reduced "remote mode".

**What works today:** a terminal can open a shell there (`wsl`, `docker exec -it`, from Remote → Containers),
and that's it. The app runs every command on this computer and assumes the project folder is a local folder:

- 7 main modules start processes (`git.ts`, `pty.ts`, `runtimes.ts`, `factory.ts`, `evals.ts`, `editors.ts`,
  `shellEnv.ts`), plus `run()` from `git.ts`, which 10 more use (`github.ts`, `docker.ts`, `diagram.ts`, …).
- About 30 main modules read or write the project's files directly (`fs`, `fsp`).
- Agents start from an argv through `src/main/launch.ts`, which looks them up on *this* machine's PATH.
- Claude's hooks and the sldev MCP server are scripts in userData, run with the app's executable as Node
  (`ELECTRON_RUN_AS_NODE`), that POST to the hook server on `127.0.0.1` (`src/main/hooks.ts`).
- Usage reads agent logs from this machine's home (`~/.claude/projects`, `~/.codex`).

## The idea: a project has a target

A project runs on one **target**: `local` (today), `wsl` (a distro) or `docker` (a running container). The
target and its path mapping live in one pure module, and everything that starts a process or touches project
files goes through it. Local projects take exactly today's code path.

```ts
// src/shared/workspaceTarget.ts (pure, unit-tested)
type WorkspaceTarget =
  | { kind: 'local' }
  | { kind: 'wsl'; distro: string }                                   // project path inside the distro: /home/ann/shop
  | { kind: 'docker'; container: string; mounts: { host: string; inside: string }[] }

toTarget(target, hostPath): string      // \\wsl.localhost\Ubuntu\home\ann\shop → /home/ann/shop; a host path → its mount inside
toHost(target, targetPath): string      // the reverse, for files the app reads (transcripts, reports in .sldev/runs)
wrapArgv(target, argv, cwd): string[]   // the argv main actually spawns (below)
```

```
local   [git, status]
wsl     [wsl.exe, -d, Ubuntu, --cd, /home/ann/shop, --exec, bash, -lc, 'exec "$@"', sldev, git, status]
docker  [docker, exec, -i, -w, /workspace, <container>, git, status]    (-t added for terminals)
```

`bash -lc 'exec "$@"' sldev …` gives agents the user's login PATH (nvm, npm globals, ~/.local/bin) without
quoting the argv into a string: the argv stays an array all the way, as the agent-spawning invariant requires.
It's `--exec`, not `--` (decided in W0): after `--`, `wsl.exe` hands the rest of its command line to the distro's
default shell, which parses quotes, `$`, backticks and globs in a prompt again. `--exec` runs `bash` directly with
its arguments. The W0 probe checks both on real Windows; if `--exec` fails there, W2 passes the prompt in a file.

The target is stored per project next to `recentFolders` (a `projectTargets` map in settings, keyed by folder),
and resolved in main for every call: the renderer passes the folder, as it does now, and never builds a wrapped
argv itself.

**Considered and set aside:** running the sldev CLI daemon inside WSL or the container, with the app as its
client. It's the cleanest model in the long run (one long-lived process, no per-call startup, ptys owned
there), but it puts the CLI's protocol under every feature of the app, which is a much bigger change.
Revisit if `wsl.exe` per call turns out too slow (W0 measures it).

## WSL

**Opening a project.** The folder picker already reaches `\\wsl.localhost\<distro>\…` (and the older
`\\wsl$\…`). A folder under either is a WSL project: the target is detected from the path, so there's no new
setting to find. New project → Clone gets a "Clone into WSL" choice (distros from `wsl.exe -l -q`, whose output
is UTF-16LE). A one-line hint on a WSL project says where it runs.

**Files** stay readable from Windows through the UNC path, so file reads stay as they are (`fs.ts`, notes,
memory, board file, context, rules, skills, drafts). Exception: `fs.watch` doesn't see changes on
`\\wsl.localhost` (no inotify across the 9P share), so the Explorer, drafts and the board file poll on WSL
projects (every 2 s while visible, the same cadence they'd get from a watcher's debounce).

**Commands** (git, gh, runtimes, tasks, checks, setup commands, terminals) go through `wrapArgv`. Windows git on
a UNC path would "work" but slowly, with line-ending and file-mode surprises; git in the distro is the one the
user's repo is set up for. Worktrees stay at `../.sldev-worktrees/<repo>/` inside the distro.

**Agents** start in the distro through `wrapArgv`, so the user's Linux install of Claude Code, Codex and the rest
runs. `launch.ts`'s Windows logic (`.exe`/`.cmd` lookup) is skipped for WSL targets. Agent availability ("not
installed") is checked in the distro (`command -v`), cached per distro.

**Hooks and the MCP server: through WSL interop, no network change.** WSL can run Windows programs, and a Windows
process's `127.0.0.1` is the app's hook server, whatever WSL's network mode. So for a WSL project:

- `claude-hooks.json` and `sldev-mcp.cjs` are passed as the distro sees them (`/mnt/c/Users/…/AppData/…`),
- the hook command is the app's own `.exe` at its `/mnt/c/…` path with the relay script's *Windows* path, so it
  runs on Windows (stdin passes through interop), and
- the MCP server is started the same way, its stdio piped through interop.

Cost: interop starts a Windows process per hook (about 100–300 ms). Hooks have a 10 s timeout and the relay is
already fire-and-forget, so that's fine.

WSL 2 only: a WSL 1 distro (`wsl.exe -l -v` says VERSION 1) isn't offered as a target, and the project hint says
to convert it (`wsl --set-version <distro> 2`).

Fallback when interop is off (`[interop] enabled=false` in `/etc/wsl.conf`):
detect it once per distro (`wsl.exe -d X -- cmd.exe /c exit` fails) and say so on the project: missions still
run, tracked from terminal activity like agents without hooks, and the hint explains how to turn interop on.
No second transport in the first version.

**Agent logs** (usage, Claude transcripts for reports and Ask why) are under the distro's home. Hook payloads
carry Linux paths (`/home/ann/.claude/projects/…`); `toHost` turns them into UNC paths for `usage.ts` and
`knownTranscripts`. Codex's `~/.codex` is found the same way.

**Editors:** VS Code and Cursor open WSL folders with `code --remote wsl+<distro> <linux path>`; other editors get
the UNC path (`editors.ts` decides per editor, with the editor list it already has).

### WSL phases

| # | Phase | Size | Done when | Status |
|---|---|---|---|---|
| W0 | **Groundwork.** `workspaceTarget.ts` (mapping, `wrapArgv`, distro list parsing) with tests. One `exec(target, argv, cwd)` in main that `run()`, `pty.ts` and `launch.ts` all use; every spawn site moved onto it. Local projects behave exactly as before. Measure `wsl.exe` startup per call on a real machine. | L | All tests pass unchanged; the e2e suite is green; a grep finds no `spawn`/`execFile` outside the exec module | Done (PR #50; probe results below) |
| W1 | **WSL projects.** Detect from the path (nothing stored), git and worktrees in the distro, terminals/runtimes/tasks there, polling instead of `fs.watch`, Clone into WSL, the project hint. | M | Open, branch, worktree, run a script, Git view, all on a WSL project | Done (PR #51) |
| W2 | **Missions in WSL.** Agents launched in the distro, availability per distro, hooks and MCP through interop, the interop-off fallback, transcripts and usage via `toHost`, needs-you, reports, failover, resume after restart. | L | A Claude mission goes working → needs you → ready with its report; Codex tracked from the terminal; sldev tools answer | Done (PR #52) |
| W3 | **Everything built on missions.** Review (Explain, Ask why, Run checks, PR worktrees), Ship bar (gh in the distro), Board pick-up, Factory runs, Evals, Lead missions, repeats, editors with `--remote wsl+`; agent tasks name the alias installed in the distro (`state/tasks.ts` passes no `target` to `agentCommand` yet); `git worktree list`'s forward-slash paths compared with backslash paths (`listWorktrees`, `branchList`, `prWorktree`: a PR's worktree not recognised on its second checkout); the distro's drive mount root read with `wslpath` in the PATH read instead of assuming `/mnt/<drive>` (`toTarget`, `onWindowsDrive`, one `claude-hooks-wsl.json` for every distro). | M | Each feature's e2e scenario has a WSL variant that passes | Done (PR #54; the WSL e2e variants pass on the fake distro, and the short check passed in the Windows VM on 2026-12-11) |
| W4 | **Ship it.** The real-Windows checklist below, `/docs/wsl` guide, changelog. | S | Checklist done on a real Windows 11 machine with WSL 2 (narrowed on 2026-12-11 to the cold start; the rest optional) | Done (PR #55; the required cold-start check passed in the Windows VM on 2026-12-14, the optional items not run, see below) |

### W0: where it landed

`src/shared/workspaceTarget.ts` is the pure part (`WorkspaceTarget`, `toTarget`/`toHost`, `wrapArgv`, `shellArgv`,
`wsl.exe -l` parsing); `src/main/exec.ts` is the only module in `src/main` that starts processes (a unit test greps
for it). Target resolution has one seam: `targetFor(cwd)` asks the resolver set with `setTargetResolver`; in W0 the
app's resolver returns local for every folder, so W1 changes only the resolver. The CLI never sets one and stays
local. `SLDEV_WSL_EXE` (absolute path) replaces `wsl.exe`; off Windows the WSL path also needs
`SLDEV_WSL_ON_LINUX=1`, which only tests set (fake: `scripts/e2e/fakebin/wsl.exe`, which like the real one passes
only the variables `WSLENV` names). wsl.exe passes only `WSLENV`'s variables into the distro, so exec.ts (`wslEnv`) adds
every variable a caller set on top of the app's env (`GIT_TERMINAL_PROMPT`, `CI`, a mission's hook port…) to `WSLENV`
with `/u`; values cross as they are, so translating host paths in them (`/p`, hook settings) is still W2's.

### W1: where it landed

- **Resolver.** `setTargetResolver(pathResolver(wsl.knownVersions))` in `src/main/index.ts`: a folder `isWslPath` recognises
  runs in its distro, except a WSL 1 distro's, which stays local (Windows git on the UNC path, as before). The target
  comes from the path only, so worktrees and PR worktrees in the distro need nothing more; nothing is stored, and
  `projectTargets` waits for Docker. The pure part is `targetForPath` in `workspaceTarget.ts`. Without Windows or
  `SLDEV_WSL_ON_LINUX=1` every folder resolves local, so a stray UNC-looking string never makes `exec` throw.
- **Test root.** Under the Linux switch only, `<SLDEV_E2E_WSL_ROOT>/<distro>/<linux path>` is the host form of a distro
  path (`PathOptions.testRoot`, passed in by `exec.ts`'s `pathOptions()`; the shared module reads no env). `toHost` leaves
  a path already under the root as it is, because the fake doesn't chroot. The fake wsl.exe maps an absolute argv path
  whose first folder exists in the distro root (`/home/…`, `/root/…`) under it, and logs each call to `FAKE_WSL_LOG`.
- **Distro caches** (`src/main/wsl.ts`, no electron): `wsl.exe -l -v` is read once on first need (the resolver counts an
  unknown distro as WSL 2 until then; `project:target` loads it first). The distro's PATH is read once per distro with
  `bash -lic` between marks (8 s timeout; a failed read is tried again on the next need) and handed to every non-interactive wsl spawn as `SLDEV_WSL_PATH` (WSLENV `/u`);
  the fixed prelude `[ -n "$SLDEV_WSL_PATH" ] && PATH="$SLDEV_WSL_PATH"` in front of `exec "$@"` sets it. A typed
  command (runtime, task, check) goes through the same script as the argv `bash -c <command>`: parsed as typed, and
  exec'd on any bash (a prelude line before it made bash 5.0 fork it, so a kill missed it). Interactive terminals build their own. A failed read leaves `bash -lc`'s PATH and
  the hint says node may not be found.
- **Git view.** `git:snapshot` (repo?, status, branches, worktrees) and `git:worktreeStatuses` (all worktrees) are one
  call each for every project. Locally they run the same commands as before; in WSL each is one `bash -c` script in the
  distro printing marked sections (`src/shared/git.ts`), with the branch format, paths and branches as positional
  arguments. A refresh is 2 wsl.exe calls whatever the number of worktrees (checked in `test/gitSnapshot.test.ts` and
  the e2e). git.ts turns path arguments into the distro's (`toGit`) and paths git prints into host paths (`fromGit`):
  `--show-toplevel`, `worktree list`, `%(worktreepath)`, `--git-common-dir`. `fromGit` keeps the UNC head of the folder
  git ran in (`toHost`'s `like`), so a project opened as `\\wsl$\…` gets `\\wsl$\…` paths back, never a second
  spelling of its own folder. Worktree statuses run from a repo of the group that still exists.
- **Explorer.** `DirWatchers` polls a WSL folder every 2 s instead of `fs.watch`: names and types, plus files' sizes and
  mtimes in a folder of at most 500 entries (`STAT_CAP`; each lstat is a 9P round trip). Subfolders aren't stat'ed.
- **Hint and clone.** `project:target` answers the hint under the project's name ("Runs in WSL · Ubuntu", or the WSL 1
  convert command). New project → Clone has Where: this computer or a WSL 2 distro (`wsl:distros`), whose `$HOME`
  (`wsl:home`) becomes the parent folder; "This computer" puts the parent from before back. Windows without WSL, or
  with no distro, lists none (not an error). Start from scratch in WSL came in W2.
- `just --summary` gets 8 s in a distro (3 s locally). gh calls on a WSL project run in the distro (`run()` resolves by
  `cwd`) and fail with gh's error when it's missing there; making them work is W3. `git diff --no-index` uses `/dev/null`
  for a distro project on Windows, not `NUL`.

### W2: where it landed

- **One place knows how an agent reaches the app.** `hookInfoFor(target, access)` in `src/main/hooks.ts` (electron-free; the
  CLI never calls it) answers `missions:hookInfo(folder)`, through `src/main/missionTargets.ts`, which also answers
  `agents:installed(bins, folder)`, `project:targetPaths` and the path mapping for hooks, MCP and usage. Local: exactly
  `hookInfo()`. WSL: `claude-hooks-wsl.json` (written once, next to `claude-hooks.json`) whose hook command is
  `interopHookCommand` (`src/shared/workspaceTarget.ts`): `ELECTRON_RUN_AS_NODE=1 WSLENV=ELECTRON_RUN_AS_NODE:SLDEV_HOOK_PORT:SLDEV_HOOK_TOKEN:SLDEV_MISSION_ID[:<the distro's WSLENV without those names>] '<exe /mnt/c/…>' '<relay, Windows path>' <Event>`,
  each path `sh`-quoted. The inherited WSLENV lists our names flagged `/u` (the way in); a short `sh` loop drops them, since
  which of two entries for one name WSL takes isn't documented. When the app's executable or data folder has no path in
  the distro (a portable copy on a share), `hookInfoFor` returns `noHooks` (tracked from the terminal) rather than throwing,
  and `startMission` asks for the hook info before it makes the worktree. `settingsPath` and the MCP command are the distro's paths (`toTarget`), the MCP script keeps its
  Windows path, and the MCP env is `{ ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' }`. `wslEnv` is unchanged:
  the hook command is the one place that sends variables back. Docker throws "not supported yet" there, for D2.
- **Interop** is read in the PATH read: the same `bash -lic` prints the PATH, `interop=1|0` (any
  `/proc/sys/fs/binfmt_misc/WSLInterop*`; nothing when binfmt_misc isn't mounted, no `register` there) and
  `${CODEX_HOME:-$HOME/.codex}`, each closed by the mark (`parseDistroEnv`). No answer counts as on. The answer is kept for
  the app's life, so turning interop on needs a restart of sldev-io (the hint says so). With interop off, `hookInfo` has `noHooks` (why, and `[interop] enabled=true` in `/etc/wsl.conf`,
  then `wsl --shutdown`) and neither settings nor MCP: every agent starts without them, the mission stores `noHooks`, is
  tracked from its terminal (`usesHooks(m)` in `state/missions.ts` replaces `agent.hooks` for tracking), and its details
  (`statusSource(agent, m.noHooks)`) and the project hint (`ProjectTarget.interop: false`) say so.
- **Availability per target.** `setInstalledBins(bins, key)`/`installedBin(agent, key)` in `src/shared/agents.ts` keep a
  list per target key (`targetKey`: `local`, `wsl:<distro>`); `agentCommand` renames argv[0] to the alias installed in
  `extra.target`. For a WSL folder main runs one `sh -c 'for b; do command -v …'` in the distro for every bin, after the
  PATH read (`installedIn`), never cached in main: the renderer asks again when a form opens. `useAgents(folder)` (New
  mission form, Start from scratch) shows the folder's list and "isn't installed in the WSL distro Ubuntu"; the renderer
  learns a folder's key from `project:target` (`projectTargetKey`, `targetKeyFor`/`knownTargetKey` in `state/project.ts`).
  Failover (`failoverAgent(current, cwd)`) and a Lead's `installed` list read the mission folder's key. Settings → Agents
  stays this computer's.
- **Paths in prompts.** The renderer maps the root and memory file through `project:targetPaths` before
  `contextPointer` (so local prompts are byte-identical: no call is made for a local folder), and `missions:briefFile`
  returns the brief's path as the agent sees it (the file stays in userData, read through `/mnt/c`). Mission-kind
  closings and handoffs carry no absolute host paths (checked; the New project skill path is relative).
- **Paths coming back.** `HookServerOptions.mapPath` (optional; the CLI passes none) turns a payload's `transcript_path`
  into a host path for the mission's folder (`toHost` with `like`, so `\\wsl$` projects stay `\\wsl$`) before
  `knownTranscripts`, the Stop report and `Mission.transcriptPath`, so Claude's usage works unchanged. `McpDeps.paths`
  (optional) lets `sldev_check` read a Linux absolute path, compares `sldev_remember`/`sldev_recall` paths with the
  folder's distro path (canonical whatever the UNC head), and `recallText`, the check text and the drafts note name the
  distro's paths. The MCP request's `cwd` is not compared anywhere, so nothing needed canonicalising there.
- **Usage.** Codex: `missionTokens(reqs, codexWhere)` reads sessions under the distro's `CODEX_HOME` (from the PATH
  read, as a host path) and compares their `cwd` with the folder's distro path; unknown → null.
- **Resume after restart.** `missionResumeCommand` uses the hook info and target key of the mission's folder, which
  `loadMissions` fetches after setting the list. A restored panel's command is set at mount, so `resumeWhenKnown`
  replaces it (`setPendingCommand` in `lib/terminals.ts`, only while it still waits for Enter) once the targets are known;
  this also closes an older race where a panel restored before the missions loaded showed the first prompt.
- **Start from scratch** has the same Where as Clone; the folder is created on the UNC path and the New project mission
  starts there like any other.
- **Tests.** `test/wslMissions.test.ts` (hook command quoting run through `sh`, hook info per target, payload mapping
  with `\\wsl$`/`\\wsl.localhost`, the PATH read's parser and the fake's one-call reads, per-target agents, prompt
  paths, MCP paths, Codex usage). `npm run e2e -- wsl-missions`: agents only on the fake distro's PATH (its `.bashrc`),
  Claude through every status with its report and tools, Codex from the terminal, a restart resuming with `--resume` and
  the WSL settings, interop off (`FAKE_WSL_INTEROP=0`, the fake's `WSLInterop` binfmt file), Start from scratch in
  Ubuntu. The fake wsl.exe now gives programs `TMPDIR` under the distro's root, `FAKE_WSL_ROOT` and `FAKE_WSL_CWD`, and the
  fake claude names transcript and tool paths as the distro would and starts without `--settings`.
- **Open (from the spec):** the long-brief file stays in userData, read through `/mnt/c`; move it to the project's
  `.sldev/runs/` if the real-Windows check finds that slow.

### Before W3: W2 on real Windows

W3 builds on missions, so W2's interop assumptions got a short check in the Windows VM first (the rest of the
checklist under "Testing" waits for W4). Run on 2026-12-07: Windows 11 (build 26300) in a KVM VM with nested WSL 2,
Ubuntu, the app from `npm run dev` (Electron as the executable the hooks and MCP go through), the project opened as
`\\wsl.localhost\Ubuntu\home\<user>\w2test`, Claude Code and OpenCode installed in the distro through nvm.

- [x] The MCP server over interop stdio, started through the Electron executable (GUI subsystem), answers its tools:
      a mission's `sldev_status` and `sldev_recall` both answered. `hookInfoFor` stays as it is.
- [x] A Linux Claude's hook command runs the app's executable through interop and the port, token and mission id cross
      back: working → ready with Claude's own report, working shown within about 3 s of the start on a cold distro
      (`wsl --shutdown` first). Needs you turned amber on a permission prompt and went back to working once answered.
      The mission ran the distro's `claude` (`~/.nvm/…`), not the Windows one under `/mnt/c`.
- [x] A multi-line prompt with quotes reaches a real Claude in the distro intact (`"double"`, `'single'`, `$HOME`,
      backticks, `& | ; > < %PATH% ^`, all as typed); a long brief (about 300 lines, read from `/mnt/c/…`) started
      quickly and its line count was right. The brief file can stay in userData.
- [x] Claude's usage is counted (Overview and Agents board), so the transcript path from the distro is mapped to a
      host path. Codex not tested (no account): its session logs under the distro's home go to the W4 checklist.
      OpenCode, tracked from the terminal, went working → ready with its screen as the report.
- [x] With WSLENV naming `SLDEV_HOOK_PORT` and `SLDEV_MISSION_ID` twice (set in `~/.bashrc`), the hook env still
      crosses: working → ready with a report.
- [x] Resume after restart: a ready Claude mission resumed its session after the app was restarted, without
      re-sending the prompt.

Not run (left for W4): interop off on a real distro, Codex's usage, `\\wsl$` as the opened path.

**Found:**
- **Bug (W2.1):** an agent installed only on Windows counts as installed in the distro. With WSL's default
  `appendWindowsPath`, `command -v` (`COMMANDS_SCRIPT` in `src/shared/workspaceTarget.ts`) finds the npm shim under
  `/mnt/c/Users/<user>/AppData/Roaming/npm/`, so the New mission form offers an agent that would start the Windows copy
  on Linux paths. Fixed in W2.1: the script prints the path `command -v` found, and `parseFoundCommands` drops one
  under `/mnt/<drive>/` (`onWindowsDrive`). A custom `[automount] root` isn't covered yet (W3).
- **For `/docs/wsl`:** a fresh distro needs its own git identity (`git config --global user.name/email`; commits in a
  mission's worktree fail without it) and its own Linux node with the agents installed through it; Windows installs
  show up on the distro's PATH but aren't the ones to use. Claude Code runs read-only commands such as `ls` without
  asking, so testing Needs you takes a command that changes something.
- **VM, not the app:** `npm ci` on Windows left Electron's binary undownloaded once ("Electron uninstall" from
  electron-vite); `node node_modules\electron\install.js` fetched it. The VM itself got usable with Hyper-V
  enlightenments (with `evmcs`), the system disk on virtio, `cache='none' io='native'` and the host on its performance
  power profile.

### W3: where it landed

- **Prompts name the distro's paths.** Every file a helper or stage is told to write is mapped before it goes into a
  prompt: `agentPaths(folder, hostPaths)` / `agentPath` in `state/project.ts` (one `project:targetPaths` call; a local folder
  gets its array back as it is, with no IPC). Used by Explain and Ask why (`state/review.ts`), the factory's `{out}`, outputs
  and skill paths (`stagePrompt` now takes the stage's cwd), the eval judge's verdict file, Write stories' and the retro's
  JSON files (`state/board.ts`) and Skills → Run. The fake `claude` and `codex` fail with "host path in a WSL prompt" (exit 3)
  when a prompt names a path under the test root, so every scenario proves it.
- **Worktree paths compare canonically.** `samePath(a, b, opts)` in `src/shared/workspaceTarget.ts`: `\\wsl$` and
  `\\wsl.localhost` as one form, `\\?\` dropped, either separator, no trailing one, drive letters and UNC paths case-blind.
  `src/main/git.ts` compares a PR's worktree with it (`checkOutPrHead`, `findPrWorktree`, `removePrWorktree`), `branchList`
  marks worktree branches with it, and on Windows `git worktree list`'s `C:/…` paths are turned back into `C:\…`
  (`windowsSlashes`). test/prWorktreeWindows.test.ts covers reuse, move, find and remove with Windows paths.
- **The drive mount root is read, not assumed.** The PATH read also runs `wslpath -u 'C:\'` and keeps its parent
  (`/mnt/`, or `/` for a distro with `[automount] root = /`); `toTarget`, `toHost`, `onWindowsDrive` and
  `parseFoundCommands` take it through `PathOptions.driveRoot` (`exec.ts` keeps it per distro), with `/mnt/` when the
  read gives nothing usable. The hooks file is per distro, `claude-hooks-wsl-<distro lowercase>.json`, rewritten only when
  its content changes; the old shared `claude-hooks-wsl.json` is removed when the hook server starts.
- **gh runs in the distro, and says so when it can't.** `src/shared/github.ts`: "The GitHub CLI (gh) isn't installed in the
  WSL distro Ubuntu." and "Not logged in to GitHub in the WSL distro Ubuntu. Run `gh auth login` there." for the PR list,
  the PR and mission Ship bars, Post review and push & PR; local messages are unchanged. Post review's `--input` file is
  given by its distro path.
- **Editors.** `src/shared/editors.ts`: VS Code and its family open a WSL file with `--remote wsl+<distro>` and its distro
  path (local files exactly as before); a diff's "before" file goes in the worktree's `.sldev/runs/editor-diff/` so both
  sides are in the distro; terminal editors (`terminalGoto`, the Explorer's open) get the distro path. JetBrains still gets
  the UNC path (W4 checklist).
- **Agent tasks** pass their folder's target to `agentCommand`, so a task shows and runs the alias installed in the distro
  (`cursor-agent` when only that is there); the Tasks view asks which agents the distro has when it opens.
- **Board pick-up, Factory, Evals, Lead and repeats** needed nothing beyond the paths above: they already run through
  missions, git and terminals, which W1/W2 moved into the distro. `npm run e2e -- wsl-flows` runs each of them on the fake
  distro (Write stories and a retro without the sldev tools, pick-up from origin's fetched main to Done on a merged PR,
  a two-stage recipe, an eval with a check and a judge, a two-pass repeat, a Lead with two workers merged);
  `npm run e2e -- wsl-review` covers Explain, Ask why, Run checks with the PR's worktree created, reused and moved, the
  Ship bar, the PR Ship bar with and without gh, the editors and an agent task. Both check that no mission prompt names a
  path under the test root and that the work ran with `-d Ubuntu`.
- **Checked on real Windows (2026-12-11).** The short check ran in the Windows 11 VM (nested WSL 2, Ubuntu, the app
  from `npm run dev`, a throwaway GitHub repo opened as `\\wsl.localhost\Ubuntu\home\<user>\w3test`, gh installed and
  logged in inside the distro). All five items passed:
  - [x] Explain the change on a PR: nothing checked out on opening, the PR's worktree created in the distro on Explain,
        the walkthrough shown, Run checks printing `Ubuntu`, a second Run checks reusing the worktree (no "already
        exists"), and the worktree moving after a push.
  - [x] Board pick-up of one card: worktree in the distro from the fetched `origin/main`, a real Claude in the distro
        (its nvm `claude`), the card in Review, nothing pushed without a click.
  - [x] A factory recipe (print-mode agent stage, then a `run:` stage): `{out}` named by its distro path and written,
        `where=Ubuntu` from the run stage, each stage committed.
  - [x] VS Code: opened a WSL file in a **WSL: Ubuntu** remote window at the right line, with no UNC prompt; an editor
        diff showed both sides there and left `git status` clean.
  - [x] `[automount] root = /`: `wslpath -u 'C:\'` gave `/c/`, an agent installed only on Windows (Gemini under
        `/c/Users/…`) wasn't offered, and a Claude mission went working → ready with its report through
        `claude-hooks-wsl-ubuntu.json` (the old shared file gone), once the distro was warm (see the next point).

  **Found (W4):** in that VM a cold distro takes about 36 s after `wsl --shutdown` before any `wsl.exe` call answers
  (systemd services: landscape-client, chrony, snapd, wsl-pro), then under 1 s. A mission started in that window gets no
  PATH read (8 s timeout), so it runs `bash -lc`'s PATH, where the first `claude` is the Windows npm shim under the drive
  root, and its hooks path uses the default `/mnt/`: Claude fails with "Settings file not found". The window keeps that
  hook info for the session (`hookFor` in `state/missions.ts`), so it stays wrong until a restart. Not new in W3 (W2 has
  the same fallback), but a slow machine must get a clear message or a wait, never the Windows agent.

### W4: where it landed

- **A cold distro waits, then refuses.** `distroEnvReady(distro)` in `src/main/wsl.ts`: the PATH read (`bash -lic`, 8 s) that
  times out is read again until `COLD_START_MS` (60 s) has passed since that caller's first try: each caller gets its own full wait, and only the wsl.exe reads in flight are
  shared (a caller joining a read that runs longer than its own limit waits only its own limit); any other failure throws at once; the error names the distro and says to try again. Nothing from a failed read is kept. Hook
  info (`missionHookInfo`), the installed-agents check (`installedIn`), prompt paths (`targetPathReady`, so `project:targetPaths`
  and Post review's `--input`) go through it (the old non-waiting `distroInterop` and `distroDriveRoot` are gone): no `/mnt/` guess and no unknown interop for
  anything an agent starts with. Git, terminals, runtimes and the project hint keep the plain 8 s read (`distroEnv`). Tests
  and e2e shorten both limits with `SLDEV_WSL_PATH_TIMEOUT_MS` / `SLDEV_WSL_COLD_START_MS`, read only under
  `SLDEV_WSL_ON_LINUX=1`.
- **The window shows the wait.** Main sends `wsl:distro` (`starting` once a read timed out, then `ready` or `failed`;
  `ready` also after any earlier failed read). The renderer (`state/project.ts`) shows "Waiting for <distro> to start…" on
  the New mission form's Launch button, and as a toast only while a mission start or resume waits on it (`whileShown`, from
  `hookFor(folder, true)`): the warm-up of restored missions at startup and the agent check don't toast; a refusal shows where the mission was started (the form's error,
  scrolled into view; a Board card goes to Backlog with it; a factory, eval or Lead stage fails with it; a restored panel's
  Enter shows it and retries). On `ready` the folders of that distro are asked for their target again (every folder whose
  target was read, the hint's own included), so the hint's "may still be starting (PATH not read)" goes.
- **Nothing cached from a failure in the window.** `hookFor` keeps only answers, and for a WSL folder asks the agent check
  and the hook info together (one wait in main, not two); `startMission` asks it before the memory lines and before any
  worktree, so a refusal leaves nothing behind. A failed agent check in a distro drops that distro's installed list.
- **Belt and braces in main:** `ptyLaunch` refuses an agent argv carrying `SLDEV_MISSION_ID` for a WSL distro whose PATH
  isn't read, so a mission's agent can't start on `bash -lc`'s PATH (where the Windows npm shim can come first).
- **Fake distro:** `FAKE_WSL_COLD=<file>` in `scripts/e2e/fakebin/wsl.exe` holds the PATH read while the file exists.
  `npm run e2e -- wsl-cold`: the hint, the wait, the mission reaching Ready for you with `claude-hooks-wsl-ubuntu.json` once
  warm, a refusal in a second distro with no worktree and no agent, then the same Launch working; a decoy `claude` first on
  the app's PATH proves the distro's own agent ran. `test/wslW4.test.ts` covers the ready read, `/c/` drive paths in the hook
  and MCP commands once warm, installed agents and prompt paths on a cold `/`-root distro, local folders untouched, and the
  renderer asking again after a refusal.
- **Guide and changelog:** `/docs/wsl` (`website/src/content/docs.tsx`, linked from the workspace and New project guides) and
  an undated 1.1.0 entry in `website/src/content/changelog.json`. No version bump: the release is cut later.

**Real-Windows checklist (owner, in the VM), run 2026-12-14** on the same VM as the W2 and W3 checks (`win11-wsl`:
Windows 11 build 26300, nested WSL 2 Ubuntu, `claude` from nvm in the distro, a tiny local repo `~/w4test`). Required for
W4 was the cold start; it passed. The optional items were not run for lack of time; the owner saw nothing in daily use
that suggests they're broken.

- [x] **Cold start (required), passed.**
  - *Cold distro that answers in time:* after `wsl --shutdown` the hint read "Runs in WSL · Ubuntu · may still be
    starting (PATH not read)"; Launch and a toast said "Waiting for Ubuntu to start…" for about the same time W3 measured
    (~36 s), then the mission ran the distro's `claude` (`~/.nvm/...`, not `/mnt/c/...`) and went working → Ready for
    you with Claude's own report. The toast went away and the hint lost its note. `claude-hooks-wsl-ubuntu.json` had
    `/mnt/c/...` paths. No `HCS_E_`/`Wsl/Service/` errors were noted in the logs, so treating only a hanging wsl.exe as
    "still starting" holds in this VM.
  - *Answers too late (`sleep 70` in `~/.bashrc`):* it waited, then after about 60 s refused with "Ubuntu didn't answer
    within 60 s…" in the New mission form; the toast went away, no agent terminal opened, the Windows `claude` never
    started, and New mission didn't list Windows-only agents. Not checked by hand: that no worktree was left (the
    `wsl-cold` e2e scenario checks it on the fake distro).
  - *Works again without a restart:* with the sleep removed, the same Launch started the distro's `claude` and reached
    Ready for you; the hint read "Runs in WSL · Ubuntu".
  - *The original W3 bug, a cold `[automount] root = /` distro:* it waited, started and reached Ready for you, no
    "Settings file not found", and the hooks file had `/c/...` paths, never `/mnt/c/...`.
  - *A restored mission after a cold restart (optional):* not run.
- [ ] Interop off on a real distro (`[interop] enabled=false`, `wsl --shutdown`): the hint says so, a mission runs without
      hooks and says why. *Not run (time).*
- [ ] A project opened as `\\wsl$\…`: worktrees, a PR's worktree reused on its second checkout, transcripts. *Not run (time).*
- [ ] Codex's usage read from the distro's home. *Not run (no Codex account).*
- [ ] Windows `npm test`, without the old forward-slash worktree failures. *Not run (time).*
- [ ] JetBrains opening a file by its UNC path. *Not run (not installed in the VM).*
- [ ] gh installed but not logged in in the distro / not installed: the PR list and Ship bars say so, nothing hangs. *Not run (time).*
- [ ] A task timeout on a bash 5.0 distro (Ubuntu 20.04) leaves no process in the distro. *Not run (no 20.04 distro).*
- [ ] Cancelling a clone into WSL removes the partial folder. *Not run (time).*
- [ ] Explorer polling with a big folder expanded stays responsive. *Not run (time).*
- [ ] Clone on Windows without WSL installed. *Not run (the VM has WSL).*
- [ ] The app run from a network share (missions start without hooks and say why). *Not run (no share).*
- [ ] binfmt_misc unmounted (interop counted as on). *Not run (time).*
- [ ] Evals, Lead missions and repeats on a real distro. *Not run (quota; the fake-distro e2e variants cover them).*
- [ ] A Board card's PR moving it to Done with gh in the distro. *Not run (needs a GitHub repo; W3's check covered pick-up).*

**Follow-ups:** none found. The unchecked items above stay open: whoever next has a Windows machine with WSL can tick
them, and anything they turn up goes into `/docs/wsl`'s known limits.

### W0 probe results

`npm run wsl:probe` on Windows 11 with WSL 2 (see the header of `test/wsl.probe.ts`): `wsl.exe` startup per call
(median/p90 over 20 calls), the nasty-prompt matrix through `--exec` and `--` (also through node-pty) and the
login-shell PATH, a `--cd` folder with a space and non-ASCII, typed command lines through `execShell`, and whether a
timeout that kills `wsl.exe` also stops the program in the distro (a git left running would keep `index.lock`). It
writes `.e2e-out/wsl-probe.md`; paste it here.

**Run 2026-12-04** by the owner: Windows 11 (Insider build 26300) in a KVM VM on Ubuntu, 4 cores, 7 GB, with WSL 2
(Ubuntu) nested inside it; node 26.14 on Windows. Nesting slows every process start, so the times are an upper
bound; on real hardware expect them well below this.

| What | Result | Means |
|---|---|---|
| `wsl.exe -d X --exec true` | median 1080 ms, p90 1378 ms | A call costs about a second here, 3× a local `git status` on the same VM (375 ms) |
| `exec()` (`--exec bash -lc 'exec "$@"' sldev true`) | median 1120 ms, p90 1443 ms | The login shell adds only about 40 ms on top of wsl.exe |
| `git status --porcelain` through `exec()` | median 1176 ms, p90 1609 ms | **W1 must batch** the Git view's calls into one `bash -lc` per refresh (Risks), or a refresh takes seconds |
| Prompt matrix, `--exec` (exec() and node-pty) | all 14 byte-exact | The riskiest item is retired: no prompt file needed in W2 |
| Prompt matrix, `--` | `` $HOME ${PATH} $(id) `whoami` `` expanded | Confirms D5: never `--` |
| `--cd` with a UNC path, a space and non-ASCII | same folder | toTarget's mapping holds through wsl.exe |
| Typed command lines (`execShell`) | all 14 byte-exact | |
| Timeout kills wsl.exe | the program in the distro stopped too | No leftover git holding `index.lock`; nothing to add in W1 |
| Login-shell PATH (`bash -lc`) | `git` found, **`node` not found** (nvm) | nvm sets PATH in `.bashrc`, which a non-interactive login shell skips; `bash -lic` finds it |

**For W1 (node not on `bash -lc`'s PATH).** nvm is the usual way to install node, and with it neither `npm run …`
runtimes nor agents installed with npm (Claude Code, Codex) start through `bash -lc`. Don't switch to `bash -lic`
for every call (an interactive shell prints, can prompt, and is slower): read the distro's PATH once with `bash -lic`,
cache it per distro (like `shellEnv.ts` does for the local login shell), and pass it in. Agent availability (W2) uses
the same PATH.

The probe's full output is `.e2e-out/wsl-probe.md` of that run.

**`npm test` on the same Windows VM** failed the same tests on `master` as on the W0 branch (more on master), so W0
broke nothing on Windows; its own two Unix-only tests were fixed. The failures that were already there, left for a
later fix: git-heavy tests timing out at 5 s (process starts are slow on Windows, slower in the VM), `EPERM` deleting
temp folders that are still open, tests that read sources with CRLF line endings after a Windows checkout (`cliSite`,
`docsPages`), and `git worktree list`'s forward-slash paths compared with backslash paths (`listWorktrees`,
`branchList`, `prWorktree`). The last one may be a real bug for Windows users: a PR's worktree not recognised on the
second checkout.

## Docker

**The model: a dev container.** The project folder is on this computer and mounted into a running container (as
VS Code Dev Containers and most compose setups do). Files and git stay on this computer, exactly as a local
project; what runs in the container is everything that *executes the project*: agents, runtimes, tasks, Run
checks, setup commands, factory and eval stages, terminals opened on the project. The app doesn't build, start or
stop dev containers in the first version (the Containers view still starts and stops them by hand).

**Choosing the container.** Project settings → "Run in container": the list shows running containers that mount
this folder (from `docker inspect`'s `Mounts`), with the mapping filled in. A container that doesn't mount it
isn't offered. If the container is stopped, actions say so with a Start button, never a silent local run.

**Worktrees need to be inside the mount.** `../.sldev-worktrees` is outside the mounted folder, so the container
can't see it. For a docker project, worktrees go to `<repo>/.sldev/worktrees/` (git-ignored, like `.sldev/runs`).
Second catch: a worktree's `.git` file holds the host's absolute path, so git *inside* the container (agents
commit) can't find the repository. Git 2.48+ writes relative paths with `git worktree add --relative-paths`
(**verify** the version and the flag before D1), which works on both sides. Older git: refuse worktree missions
on that project with the reason, rather than leave broken worktrees.

**Hooks and the MCP server: the decision this needs.** There's no interop, so the agent in the container has to
reach the app somehow:

- **(A) A mailbox in the mounted folder (chosen, 2026-12-02).** The relay appends each hook event as a JSON line to
  `<repo>/.sldev/runs/hooks/<mission>.jsonl`; the app reads what's new (the way `usage.ts` reads appended bytes).
  The MCP server writes a request file and waits for the app's answer file next to it. Nothing listens on a
  network, so nothing changes for privacy or security. Needs `node` in the container, which Claude Code already
  requires. Slower than HTTP (polled, around 250 ms), which is fine for status and tool calls.
- **(B) Listen for containers.** The hook server also listens on the Docker bridge address, and the container
  calls `host.docker.internal`. Faster, but a server reachable beyond loopback (token-protected, still) is a
  security decision and a `/privacy` update, and on Linux the container needs `--add-host
  host.docker.internal:host-gateway`, which the app can't add to a container that's already running.

**Usage and transcripts:** Claude's logs are in the container's home. Read them through `docker exec cat` (only the
appended bytes, as now), or, if the container mounts `~/.claude` from the host, from there.

### Docker phases

| # | Phase | Size | Done when |
|---|---|---|---|
| D1 | **Container projects.** The docker target on W0's exec, container picker from `docker inspect`, mapping, terminals/runtimes/tasks/checks in the container, worktrees in `.sldev/worktrees` with relative paths, the stopped-container state. | M | Scripts, Run checks and a terminal run in the container; git and files stay local |
| D2 | **Missions in containers.** The hook/MCP channel (A or B, decided before), agent availability inside the container, usage and transcripts. | L | A Claude mission in a container goes working → ready with its report; sldev tools answer |
| D3 | **Everything else + ship.** Factory, Evals, Board pick-up, Lead, repeats; `/docs/docker`; changelog. | M | The same e2e variants as W3, against a real container |

## Testing

No real `claude`/`codex` and no real pushes, as always (`scripts/e2e/fakebin/`).

- **Unit:** `workspaceTarget.ts` (UNC ↔ Linux paths, `\\wsl$` and `\\wsl.localhost`, mounts, `wrapArgv` for each
  target, `wsl -l -q`'s UTF-16 output), the interop hook command, the mailbox reader.
- **WSL on Linux CI:** a fake `wsl.exe` in `fakebin/` that takes `-d <distro> --cd <dir> --exec …` (or `--`, which it
  runs through `$SHELL -c` like the real one), maps the distro to a temp folder (`SLDEV_E2E_WSL_ROOT`), and runs the
  rest there. With a test-only switch letting the WSL code path
  run on Linux, the e2e scenarios get WSL variants: real git, real ptys, fake agents. This tests the wrapping and
  mapping, not WSL itself.
- **WSL for real:** GitHub's Windows runners can't run WSL 2 reliably, so before W4 ships someone runs the
  checklist on a real Windows 11 machine: open a WSL project, a Claude mission with hooks, Codex, a multi-line
  prompt with quotes (the argv must survive `wsl.exe`; this is the riskiest single thing, see the "need" bug in
  `AGENTS.md`), interop off, Review on a PR, Board pick-up, the editors. From W1's review: a project opened as
  `\\wsl$\…` (worktree paths and mission folders in the same form), a task timeout on a bash 5.0 distro (Ubuntu
  20.04) leaving no process in the distro, cancelling a clone into WSL (does the distro's git die with wsl.exe before
  the cleanup deletes over 9P?), a cold start (`wsl --shutdown`, then open the project: is the PATH read in 8 s?),
  Explorer polling with a big folder expanded, and Clone on Windows without WSL installed. From W2: Linux Claude's `sh`
  really runs `sldev-io.exe` through interop with the hook command and the env crosses back (port, token, mission); the
  MCP server over interop stdio with the Electron (GUI-subsystem) executable answers its tools (if not, fall back to node
  in the distro running the script, and record it here); the cwd the MCP server sees and `\\wsl$` vs
  `\\wsl.localhost` in transcript paths; interop really off (`/etc/wsl.conf`, `wsl --shutdown`) and the binfmt check
  right; per-hook cost (100–300 ms expected) and hooks within their 10 s timeout on a cold distro; a multi-line prompt
  with quotes to a real Claude in the distro and a long brief read from `/mnt/c/…`; Codex's session logs found under
  the distro's home; a restored WSL mission resuming with the WSL settings. From W2's review: which entry WSL takes when
  WSLENV names a variable twice (the hook command now removes the duplicates, check the hook env still crosses);
  a distro with a custom `[automount] root` (drives at `/c/…`): `toTarget` assumes `/mnt/<drive>` and
  `claude-hooks-wsl.json` is one file for every distro (could come from `wslpath -u` in the PATH read); a binfmt_misc
  that isn't mounted (interop reported unknown); the app run from a network share (missions start without hooks).
  From W3: Evals, Lead missions and repeats on a real distro; gh installed but not logged in there (the Ship bars and
  the PR list say so); a Board card's PR moving it to Done with gh in the distro; a project opened as `\\wsl$\…` with a
  PR's worktree (created, then reused: `samePath` across both forms); JetBrains IDEs opening a file by its UNC path.
  From W3's VM check (left optional there): gh missing in the distro (the PR tab says it isn't installed, nothing hangs);
  Windows `npm test`, where the forward-slash worktree failures from master should be gone. Fixed in W4 (see "W4: where it
  landed"): a PATH read that times out on a cold distro (above, "Found (W4)") no longer starts the Windows agent or hands out
  `/mnt/` paths; missions wait up to 60 s, then refuse, and the window asks for the hook info again next time.
- **For `/docs/wsl` (W4):** run `gh auth login` inside the distro (the Windows gh's login isn't used); git credentials
  for pushes must work in the distro too (a credential helper there, or the Windows Git Credential Manager set as the
  distro's `credential.helper`); VS Code opens WSL files only with its WSL extension installed.
- **Docker for real:** Ubuntu runners have Docker, so the docker e2e runs against a real container (a small image
  with node and the fake agents copied in), with the project mounted.

## Risks

| Risk | What we do |
|---|---|
| A prompt mangled on its way through `wsl.exe` (quotes, newlines, `%`) | W0 tests a matrix of nasty prompts through the real `wsl.exe` early (`npm run wsl:probe`); if any breaks, pass the prompt in a file the agent reads, as the `.ps1` fallback does for cmd.exe |
| `wsl.exe` startup per call makes git polling slow | Measure in W0. Batch the Git view's calls into one `bash -lc` per refresh; if still slow, revisit the daemon idea |
| Interop off or blocked by policy | Detect, fall back to terminal tracking, say how to turn it on |
| Files written as root from a container, owned by root on the host | Use the container's own user (`docker exec -u` from the container's config); note it in the guide |
| Worktree `.git` paths across host and container | Relative paths (git 2.48+), else refuse with the reason |
| Usage logs out of reach | Usage shows "not available for this project" rather than wrong numbers |

## Decisions

1. **Docker hook channel:** the mailbox in the mounted folder (A). Decided 2026-12-02.
2. **WSL 1:** not supported, WSL 2 only. Decided 2026-12-02.
3. **Real-Windows checks:** the owner runs them in a Windows 11 VM with nested WSL 2 on their Ubuntu machine (KVM,
   host-passthrough CPU). Decided 2026-12-04.
