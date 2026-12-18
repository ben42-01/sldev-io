---
status: building
issues: [62, 63, 64, 65, 66, 67, 68, 69]
---

# Docker workspaces

A project whose code runs in a Docker container gets the whole app, as a WSL project does since 1.1.0: missions
with live status, worktrees, git, Review (Explain the change, Ask why, Run checks), the Ship bar, Board pick-up,
Factory, Evals, Lead missions, repeats, usage, context and memory. Moved here from `docs/remote-workspaces.md`
(2026-12-18), which keeps the shared target model and the WSL history.

## Goal

The same features as a local project, not a reduced "remote mode", for a project whose folder is on this computer
and mounted into a running dev container. Today a terminal can open `docker exec -it` from Remote → Containers
(`components/Containers.tsx`, listed by `listContainers` in `src/main/docker.ts`), and that's all.

## Model

**What already exists (from WSL, W0–W4).** A project runs on one target (`WorkspaceTarget` in
`src/shared/workspaceTarget.ts`): `local`, `wsl` or `docker`. Main resolves it per call (`targetFor(cwd)` in
`src/main/exec.ts`), and every process starts through `exec.ts`. The `docker` kind is in the type
(`{ kind: 'docker'; container; mounts: { host, inside }[] }`) but `toTarget`, `toHost`, `wrapArgv`, `shellArgv`
(`src/shared/workspaceTarget.ts`) and `hookInfoFor` (`src/main/hooks.ts`) throw "Docker projects aren't supported
yet". `targetKey` already answers `docker:<container>`. `ProjectTarget` (`src/shared/types.ts`, what the window gets
from `project:target`) has no docker kind yet.

```
local   [git, status]
docker  [docker, exec, -i, -u, <uid>:<gid>, -w, /workspace, -e, NAME, …, <container>, git, status]    (-t added for terminals)
```

`docker exec` passes no environment of its own, so every variable a spawn adds (the hook/mission variables in
`HOOK_ENV`, `CI=1` for Run checks…) goes in as an `-e NAME` (value from the spawn's env, never on the command line,
so tokens don't show in `ps`), the way `wslEnv` lists them in WSLENV for a distro.

**The resolver can't be path-only.** Today's resolver is `pathResolver` (`src/main/exec.ts`, set in `index.ts`), which
works from the folder's path alone (`targetForPath`): a WSL folder is recognisable by its path, a mounted dev-container
folder isn't, it's an ordinary local path. A docker project's target comes from its saved setting ("Run in
container", below), so D1 adds a per-folder lookup in front of `pathResolver`.

**A dev container.** The project folder is on this computer and mounted into a running container (as VS Code Dev
Containers and most compose setups do). Files and git stay on this computer, exactly as a local project; what runs in
the container is everything that *executes the project*: agents, runtimes, tasks, Run checks, setup commands, factory
and eval stages, terminals opened on the project. The app doesn't build, start or stop dev containers in the first
version (the Containers view still starts and stops them by hand).

**Which side runs what.** In WSL every call in a folder goes to the distro, git and gh included (`run`/`git` in
`src/main/git.ts` call `proc.targetFor(cwd)`; `github.ts` and `docker.ts` go through `run`). For docker that's wrong
twice: git and gh stay on this computer (Decision 3), and `docker` itself must never be wrapped in `docker exec`. So
the docker resolver answers by purpose: the app's own git, gh, docker and editor calls (`git.ts`, `github.ts`,
`docker.ts`, `editors.ts`, the diagram and context readers) get `local`; ptys, typed commands (`execShell`/`spawnShell`),
agents, setup and checks get the container. The agent's own git (its commits) runs in the container with the
container's git; both gits must read the worktree (next paragraph).

**Choosing the container.** Project settings → "Run in container": the list shows running containers that mount this
folder (from `docker inspect`'s `Mounts`, bind mounts whose `Source` is this folder or a parent of it), with the
mapping filled in. A container that doesn't mount it isn't offered. The setting stores the container's *name* and
resolves it to an id on use (a recreated container gets a new id). If the container is stopped, actions say so with
a Start button (`containerAction` in `src/main/docker.ts`), never a silent local run. There's no per-project settings
store for the target yet (WSL's comes from the path): D1 adds one.

**Worktrees inside the mount.** `../.sldev-worktrees/<repo>/` (`addWorktree` and `prWorktreePath` in
`src/main/git.ts`) is outside the mounted folder, so the container can't see it. For a docker project, worktrees go
to `<repo>/.sldev/worktrees/`, git-ignored the way `.sldev/runs` is (`prepareRunDir` in `src/main/factory.ts` writes a
`.gitignore` holding `*` in the folder). A worktree's `.git` file holds the host's absolute path, so git *inside* the
container (agents commit) can't find the repository.

Not `git worktree add --relative-paths` (checked 2026-12-18, see Decision 5): it sets
`extensions.relativeWorktrees` and `core.repositoryformatversion=1` in the repository's config, and every git older
than 2.48 then refuses the *whole repository*, main checkout included ("fatal: unknown repository extension found:
relativeworktrees"; the dev box has 2.43). Instead the app creates the worktree with the host's git as now and then
rewrites only the worktree's `.git` file to a relative `gitdir: ../../../.git/worktrees/<name>`. Checked with host
git 2.43 and container git 2.54: the container commits on the branch, the host sees the commit, `git worktree list`
and `git worktree prune` keep the worktree, and no extension is set. The back-pointer (`.git/worktrees/<name>/gitdir`)
stays absolute; only the host's git uses it (list, prune, repair). A `git worktree repair` or `move` on the host
writes the absolute path back, so the app rewrites the file after its own `move`, and Run checks / mission start check
it's still relative.

Inside the repo folder, worktrees are also seen by what walks the project: the Explorer, the code map
(`diagram.ts`), test runners and linters started in the main checkout. D1 has them skip `.sldev/worktrees`; test
runners can't be told, so the guide says to exclude it (most already skip git-ignored folders).

**Hooks and the MCP server: a mailbox in the mounted folder.** There's no interop, so the agent in the container
reaches the app through files. The relay appends each hook event as a JSON line to
`<repo>/.sldev/runs/hooks/<mission>.jsonl`; the app reads what's new (the way `usage.ts` reads appended bytes). The MCP
server writes a request file and waits for the app's answer file next to it. Nothing listens on a network, so nothing
changes for privacy or security. Needs `node` in the container, which Claude Code already requires. Slower than HTTP
(polled, around 250 ms), which is fine for status and tool calls.

The container can't see the app's userData, where `writeHookFiles` (`src/main/hooks.ts`) puts the relay
(`hook-relay.cjs`), the MCP script and Claude's settings file. For a docker project those three are copied into
`<repo>/.sldev/runs/hooks/` too (a mailbox relay and a mailbox MCP script, not the HTTP ones), and `hookInfoFor`
returns their container paths. Hook payloads carry container paths (`transcript_path`); `mapPath` maps them back
through the mounts, like WSL's.

**Usage and transcripts.** Claude's logs are in the container's home. Read them through `docker exec` (only the
appended bytes, as now: `tail -c +<offset+1>` instead of `fh.read` at the offset in `src/main/usage.ts`), or, if the
container mounts `~/.claude` from the host, from there. Out of reach: usage shows "not available for this project"
rather than wrong numbers.

## Decisions

1. **Hook channel: the mailbox in the mounted folder** (decided 2026-12-02). Set aside: the hook server also listening
   on the Docker bridge address with the container calling `host.docker.internal`. Faster, but a server reachable
   beyond loopback is a security decision and a `/privacy` update, and on Linux the container needs `--add-host
   host.docker.internal:host-gateway`, which the app can't add to a container that's already running.
2. **The app doesn't manage containers** in the first version: it runs in one that is already running and mounts the
   project.
3. **Files and git stay on this computer;** only what executes the project runs in the container. The app's git and
   gh run on the host; the agent's commits run with the container's git (see "Which side runs what").
4. **Never a silent local run:** a stopped or missing container stops the action with the reason and a Start button.
5. **Worktree paths: a relative `.git` file, written by the app, not `--relative-paths`** (2026-12-18, from a check
   with git 2.54 in `alpine` against the host's 2.43). `--relative-paths` marks the repository with an extension that
   every git before 2.48 refuses, which would break the user's own git, IDE and CI on that repo. Rewriting only the
   worktree's `.git` file works with any git on either side, so there's no git version to require or refuse.
6. **Processes in the container run as the container's user** (`docker exec -u`, the uid:gid the container's config
   names, else the owner of the mounted folder): run as root, the files agents write are owned by root on the host,
   and the host's git then stops with "detected dubious ownership" (seen in the same check).

## D1: Container projects

The docker target on W0's exec: `toTarget`/`toHost`/`wrapArgv`/`shellArgv` for `docker` (with `-u` and `-e`), the
per-project target setting and the resolver in front of `pathResolver` (by purpose: git, gh, docker and editors
local), a `docker` kind in `ProjectTarget`, the container picker from `docker inspect`, the host ↔ container mapping,
terminals, runtimes, tasks and Run checks in the container, worktrees in `.sldev/worktrees` with the relative `.git`
file (and skipped by the Explorer and code map), the stopped-container state.

Size M. **Done when:** scripts, Run checks and a terminal run in the container; git and files stay local; a worktree
made by the app commits from inside the container and still lists and prunes on the host.

## D2: Missions in containers

The hook/MCP mailbox (Decision 1) with its relay, MCP script and settings copied into the mount, agent availability
inside the container (the agents installed there, like `installedAgents` in `src/main/missionTargets.ts` does for a
distro), usage and transcripts.

Size L. **Done when:** a Claude mission in a container goes working → ready with its report; the sldev tools answer.

## D3: Everything else and ship

Factory, Evals, Board pick-up, Lead missions and repeats on a docker project; the `/docs/docker` guide (a
`website/docs/docker/index.html` too, which `test/docsPages.test.ts` checks, next to the `wsl` one); changelog.

Size M. **Done when:** the same e2e variants as W3 (`wsl-flows.cjs`, `wsl-review.cjs`, `wsl-missions.cjs` in
`scripts/e2e/scenarios/`), against a real container.

## Testing

No real `claude`/`codex` and no real pushes, as always (`scripts/e2e/fakebin/`).

- **Unit:** `workspaceTarget.ts` for the docker target (mounts, nested mounts, `wrapArgv` with and without `-t`, `-u`
  and `-e`, a path outside every mount), the resolver by purpose (git local, pty in the container), the relative
  `.git` rewrite, the mailbox reader (partial lines, a file that grows while read).
- **Docker for real:** the dev box has Docker (29.x), so the docker e2e runs against a real container (a small image
  with node, git and the fake agents copied in), with the project mounted. CI (`.github/workflows/ci.yml`) runs no e2e
  today; Ubuntu runners have Docker if it's ever added.

## Risks

| Risk | What we do |
|---|---|
| Files written as root from a container, owned by root on the host (and the host's git then refuses the repo as "dubious ownership") | Use the container's own user (`docker exec -u`, Decision 6); note it in the guide |
| Worktree `.git` paths across host and container | A relative `.git` file written by the app (Decision 5); checked again before a mission or Run checks starts there |
| A host `git worktree repair`/`move` writes the absolute path back | The app rewrites after its own moves; the start check above catches the rest |
| Worktrees inside the repo picked up by the Explorer, code map, test runners | Skipped by the app; the guide says to exclude `.sldev/worktrees` |
| Usage logs out of reach | Usage shows "not available for this project" rather than wrong numbers |
| A container restarted with a new id | Store the container's name, resolve it on use |

## Open questions

- **(needs you) Docker Desktop on Windows and macOS.** Can't be answered from here: this box runs Docker Engine on
  Linux, where `Mounts[].Source` is the host path as is. On Docker Desktop it may be a VM path, and there are no
  macOS runners (and only the `win11-wsl` VM for Windows). Choices:
  - **Linux only in the first version:** D1–D3 as written; on Docker Desktop the picker says containers there
    aren't supported yet. Smallest, ships soonest, but Windows/macOS users (most Dev Containers users) wait.
  - **Linux plus Windows (Docker Desktop with WSL 2):** check what `docker inspect` prints in the Windows VM before
    D1 and add that mapping (it may pass through WSL paths, `src/main/wsl.ts`). Adds a VM check and maybe a mapping
    layer to D1; macOS still waits.
  - **All three:** also map macOS's paths, without a Mac to test on; risky to ship untested.
- **(needs you) Where the hook mailbox lives for a worktree mission.** Under the main checkout's
  `<repo>/.sldev/runs/hooks/` (one place to watch, always in the mount) or under each worktree's own `.sldev/runs`
  (cleaned up with the worktree, but one more folder to watch per mission). The spec assumes the main checkout.
- ~~Verify `git worktree add --relative-paths`~~ Answered: checked 2026-12-18 with git 2.54 in a container; it breaks
  git < 2.48 on the whole repo, so it's not used. The relative `.git` file works on 2.43 → Decision 5 and the Model.
- ~~Which git runs a worktree's commands~~ Answered from `src/main/git.ts` (every git call goes through
  `proc.targetFor(cwd)`): the app's git runs on the host, the agent's commits in the container, and the relative `.git`
  file makes both agree → "Which side runs what", Decision 3.
