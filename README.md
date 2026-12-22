<div align="center">

<img src="website/public/favicon.svg" width="64" alt="" />

# sldev-io

**Every coding agent, working as one team.**

One desktop window for Claude Code, Codex, Cursor Agent, GitHub Copilot, OpenCode, Gemini CLI or any CLI agent.<br />
Start each on a task, see which one is working, which is done and which needs you,<br />
then review the diff and commit, merge or open a PR.

[![Latest release](https://img.shields.io/github/v/release/ben42-01/sldev-io?label=release&color=3b82f6)](https://sldev-io.vercel.app/download)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-22c55e)](LICENSE)
![Linux · Windows · macOS](https://img.shields.io/badge/Linux%20·%20Windows%20·%20macOS-555)
[![GitHub stars](https://img.shields.io/github/stars/ben42-01/sldev-io?style=flat&color=a855f7)](https://github.com/ben42-01/sldev-io/stargazers)

[**Download**](https://sldev-io.vercel.app/download) · [Website](https://sldev-io.vercel.app/app) · [Docs](https://sldev-io.vercel.app/docs) · [CLI](https://sldev-io.vercel.app/cli) · [Changelog](https://sldev-io.vercel.app/changelog)

<img src="docs/media/mission-control.png" alt="sldev-io Mission Control: a Codex mission that needs you to approve a command, a Claude Code mission ready for review, and finished missions with their diffs" />

<sub>The real app: a Codex mission waiting for your answer, a Claude Code mission ready for review, each on its own branch.</sub>

</div>

## Why

Writing code got cheap. Deciding what ships didn't. Running agents in nine terminal tabs, you end up checking each one,
missing the one stuck on a `[y/N]` prompt, and untangling changes they made in the same checkout.

sldev-io gives every agent its own git worktree, tells you when one needs you, and puts every change through a review
you can actually read before anything is committed, merged or pushed. Agents do the work. You decide.

- **Free and open source** (Apache-2.0): every feature, no account, no license key, no trial.
- **Local**: your agents, your machine, your subscriptions. No telemetry, nothing proxied.
- **Agent-agnostic**: mix vendors in one project and switch per task. Not an IDE: files open in your own editor.

## Install

| | |
|---|---|
| **macOS / Linux** | `curl -fsSL https://sldev-io.vercel.app/install.sh \| sh` |
| **Windows** | [Download the installer](https://sldev-io.vercel.app/download/windows) |
| **CLI only** | `npm i -g sldev-cli` (Node.js 22.16+), [more below](#prefer-the-terminal-the-sldev-cli) |
| **All downloads** | [sldev-io.vercel.app/download](https://sldev-io.vercel.app/download) (AppImage, .deb, .dmg for Apple Silicon and Intel, .exe) |

On first start a **Setup** panel checks git, the GitHub CLI, Node, Docker, SSH and every agent CLI, and installs what's
missing with the right command for your machine. On Windows and Linux the app updates itself; on macOS it tells you
when a new version is out.

## How it works: Plan → Build → Review → Ship

<sub>The clips below are from the two-minute promo, drawn from the app's screens.</sub>

### Plan: a board your agents work from

Agents turn a feature into stories with acceptance criteria. They land in *Proposed*: you approve them, agents pick
them up one by one, and the card moves to Done when its PR merges.

<img src="docs/media/plan-board.webp" alt="The work board: agents write stories, you approve them, agents pick them up, and a merged PR moves the card to Done" width="100%" />

### Build: many agents, one window

Every mission runs in its own worktree. Mission Control shows who is working, who is done, and who is waiting on you,
with a one-click answer when an agent asks for approval.

<img src="docs/media/build-missions.webp" alt="Mission Control: each agent in its own git worktree, an alert when one needs you, and a card when it is done" width="100%" />

A **Lead mission** plans the work, hands parts to other agents (even other vendors), merges their branches and runs the
tests, so you review one branch.

<img src="docs/media/build-lead.webp" alt="A Lead mission delegating three tasks to Codex, Claude Code and Gemini CLI, then merging them into one tested branch" width="100%" />

The **Software Factory** runs a recipe: spec, build, test, pull request. Failed tests go back to the agent; nothing is
pushed without your click.

<img src="docs/media/build-factory.webp" alt="A Software Factory run: write the spec, build the API and UI in parallel, run the tests, then a pull request that waits for your click" width="100%" />

### Review: read what changed, by purpose

The review cockpit groups the diff into what you asked for and what you didn't, folds the noise, and flags what could
break. Every changed line is still shown, so no agent can hide a change. Send a part back with a note in one click.

<img src="docs/media/review-cockpit.webp" alt="The review cockpit: changes grouped by purpose, noise folded, an unasked-for change sent back, and nothing hidden" width="100%" />

### Ship

Commit, merge or open a PR from the review, with the branch's CI runs beside it. Then get your standup written from the
day's missions.

## Prefer the terminal? The `sldev` CLI

The same idea without the desktop app: each agent in its own tab, marked as working, ready or needs you. It works over
SSH, and you can detach and come back.

```bash
npm i -g sldev-cli     # the command is sldev

sldev new --agent claude --worktree rate-limit "Rate-limit the invite endpoint"
sldev new --agent codex --worktree invite-email "Invite people by email"
sldev                  # attach
```

<img src="docs/media/cli-needs-you.png" alt="The sldev CLI: three agents in tabs, one working, one asking to run npm test, one ready" width="100%" />

<sub>The real CLI in a demo project, with scripted agents.</sub>

An agent can also run the others: with the `sldev-conductor` skill it splits a task, starts an agent per part and merges
their branches into one for you to review. **[CLI guide →](cli/README.md)**

## Also in the box

- **Terminals first**: dockable, splittable terminals with runtimes and tasks detected from your project
- **Failover**: when an agent hits its usage limit mid-task, the next one picks up on the same branch
- **Evals**: run the same task on several agents with real checks, and see which does best on *your* code
- **Specs, memory and context** that missions point agents at, plus skills and MCP for any agent
- **GitHub**: PR review with posted comments, Actions runs, issues as board cards
- **Remote and containers**: SSH with an encrypted credential vault, Docker shells and logs, projects in WSL 2 or a container
- **Phone alerts** (Telegram, ntfy, webhook) when an agent needs you while you're away
- **Diagrams**: a code map, file tree and database schema drawn from your repo, locally

## Supported agents

Claude Code · Codex · Cursor Agent · GitHub Copilot CLI · OpenCode · Gemini CLI · any CLI you add as a command template.

Claude Code is tracked through its hooks, without touching your `~/.claude/settings.json`. Every other agent is
tracked from its terminal: output means *Working*, quiet means *Ready for you*, and a bell, a notification or its
approval prompt on screen means *Needs you*. Worktrees, review, merge and PRs work the same for all of them.

## Key shortcuts

| | Linux / Windows | macOS |
|---|---|---|
| Command palette | `Ctrl+Shift+P` | `⌘⇧P` |
| New agent mission | `Ctrl+Shift+M` | `⌘⇧M` |
| New terminal / split right | `Ctrl+Shift+T` / `Ctrl+Shift+D` | `⌘T` / `⌘D` |
| Quick open file | `Ctrl+Alt+P` | `⌘P` |
| Broadcast input to visible terminals | `Ctrl+Alt+B` | `⌘⇧B` |
| Show/hide the window from anywhere | `Ctrl+Shift+Space` | `Ctrl+Shift+Space` |

## Support the project

sldev-io is free for everyone, and sponsoring unlocks nothing. If it saves you time, **[star the repo](https://github.com/ben42-01/sldev-io)**
so other developers find it, or [sponsor it on GitHub](https://github.com/sponsors/ben42-01).

## Contributing

Bug reports, agent CLIs that misbehave, and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to build
and test it locally, and [ROADMAP.md](ROADMAP.md) for what's next.

Licensed under [Apache-2.0](LICENSE).
