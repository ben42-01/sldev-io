---
status: draft
---

# Docker workspaces

A project whose code runs in a Docker container gets the whole app, as a WSL project does since 1.1.0: missions
with live status, worktrees, git, Review (Explain the change, Ask why, Run checks), the Ship bar, Board pick-up,
Factory, Evals, Lead missions, repeats, usage, context and memory. Moved here from `docs/remote-workspaces.md`
(2026-12-18), which keeps the shared target model and the WSL history.

## Goal

The same features as a local project, not a reduced "remote mode", for a project whose folder is on this computer
and mounted into a running dev container. Today a terminal can open `docker exec -it` from Remote → Containers, and
that's all.

## Model

**What already exists (from WSL, W0–W4).** A project runs on one target (`WorkspaceTarget` in
`src/shared/workspaceTarget.ts`): `local`, `wsl` or `docker`. Main resolves it per call (`targetFor(cwd)` in
`src/main/exec.ts`), and every process starts through `exec.ts`. The `docker` kind is in the type
(`{ kind: 'docker'; container; mounts: { host, inside }[] }`) but `toTarget`, `toHost`, `wrapArgv` and `hookInfoFor`
throw "Docker projects aren't supported yet".

```
local   [git, status]
docker  [docker, exec, -i, -w, /workspace, <container>, git, status]    (-t added for terminals)
```

**A dev container.** The project folder is on this computer and mounted into a running container (as VS Code Dev
Containers and most compose setups do). Files and git stay on this computer, exactly as a local project; what runs in
the container is everything that *executes the project*: agents, runtimes, tasks, Run checks, setup commands, factory
and eval stages, terminals opened on the project. The app doesn't build, start or stop dev containers in the first
version (the Containers view still starts and stops them by hand).

**Choosing the container.** Project settings → "Run in container": the list shows running containers that mount this
folder (from `docker inspect`'s `Mounts`), with the mapping filled in. A container that doesn't mount it isn't
offered. If the container is stopped, actions say so with a Start button, never a silent local run.

**Worktrees inside the mount.** `../.sldev-worktrees` is outside the mounted folder, so the container can't see it.
For a docker project, worktrees go to `<repo>/.sldev/worktrees/` (git-ignored, like `.sldev/runs`). A worktree's
`.git` file holds the host's absolute path, so git *inside* the container (agents commit) can't find the repository.
Git 2.48+ writes relative paths with `git worktree add --relative-paths`, which works on both sides. Older git: refuse
worktree missions on that project with the reason, rather than leave broken worktrees.

**Hooks and the MCP server: a mailbox in the mounted folder.** There's no interop, so the agent in the container
reaches the app through files. The relay appends each hook event as a JSON line to
`<repo>/.sldev/runs/hooks/<mission>.jsonl`; the app reads what's new (the way `usage.ts` reads appended bytes). The MCP
server writes a request file and waits for the app's answer file next to it. Nothing listens on a network, so nothing
changes for privacy or security. Needs `node` in the container, which Claude Code already requires. Slower than HTTP
(polled, around 250 ms), which is fine for status and tool calls.

**Usage and transcripts.** Claude's logs are in the container's home. Read them through `docker exec cat` (only the
appended bytes, as now), or, if the container mounts `~/.claude` from the host, from there. Out of reach: usage shows
"not available for this project" rather than wrong numbers.

## Decisions

1. **Hook channel: the mailbox in the mounted folder** (decided 2026-12-02). Set aside: the hook server also listening
   on the Docker bridge address with the container calling `host.docker.internal`. Faster, but a server reachable
   beyond loopback is a security decision and a `/privacy` update, and on Linux the container needs `--add-host
   host.docker.internal:host-gateway`, which the app can't add to a container that's already running.
2. **The app doesn't manage containers** in the first version: it runs in one that is already running and mounts the
   project.
3. **Files and git stay on this computer;** only what executes the project runs in the container.
4. **Never a silent local run:** a stopped or missing container stops the action with the reason and a Start button.

## D1: Container projects

The docker target on W0's exec: `toTarget`/`toHost`/`wrapArgv` for `docker`, the container picker from `docker
inspect`, the host ↔ container mapping, terminals, runtimes, tasks and Run checks in the container, worktrees in
`.sldev/worktrees` with relative paths, the stopped-container state.

Size M. **Done when:** scripts, Run checks and a terminal run in the container; git and files stay local.

## D2: Missions in containers

The hook/MCP mailbox (Decision 1), agent availability inside the container (the agents installed there, like
`missionTargets.ts` does for a distro), usage and transcripts.

Size L. **Done when:** a Claude mission in a container goes working → ready with its report; the sldev tools answer.

## D3: Everything else and ship

Factory, Evals, Board pick-up, Lead missions and repeats on a docker project; the `/docs/docker` guide; changelog.

Size M. **Done when:** the same e2e variants as W3, against a real container.

## Testing

No real `claude`/`codex` and no real pushes, as always (`scripts/e2e/fakebin/`).

- **Unit:** `workspaceTarget.ts` for the docker target (mounts, nested mounts, `wrapArgv` with and without `-t`, a
  path outside every mount), the mailbox reader (partial lines, a file that grows while read).
- **Docker for real:** Ubuntu runners have Docker, so the docker e2e runs against a real container (a small image with
  node and the fake agents copied in), with the project mounted.

## Risks

| Risk | What we do |
|---|---|
| Files written as root from a container, owned by root on the host | Use the container's own user (`docker exec -u` from the container's config); note it in the guide |
| Worktree `.git` paths across host and container | Relative paths (git 2.48+), else refuse with the reason |
| Usage logs out of reach | Usage shows "not available for this project" rather than wrong numbers |
| A container restarted with a new id | Store the container's name, resolve it on use |

## Open questions

- **Verify `git worktree add --relative-paths`** (version and flag) before D1. The dev box has git 2.43, below 2.48:
  is "refuse worktree missions" the whole answer there, or does D1 need a fallback (fixing up the `.git` file)?
- Which git runs a worktree's commands: the host's (files stay local) or the container's (agents commit there)? Both
  must agree on the worktree's paths.
- Docker Desktop on Windows and macOS: mount sources in `docker inspect` are VM paths; how are they mapped back to the
  host folder?
