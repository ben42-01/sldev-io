# Contributing to sldev-io

Thanks for helping. Issues and pull requests are welcome: bugs, agent CLIs that behave differently from what
sldev-io expects, docs, and features. For anything big, open an issue first so we can agree on the shape.

[AGENTS.md](AGENTS.md) is the map of the codebase and its invariants (things that broke before). Read it before a
larger change; coding agents working in this repo read it too.

## Develop

```bash
npm ci               # also rebuilds node-pty for Electron
npm run dev          # hot-reloading dev app
npm run typecheck
npm test             # unit tests (vitest)
npm run e2e -- smoke # build, then drive the real app with fake agent CLIs; screenshots in .e2e-out/
```

On Ubuntu 23.10+ Electron may abort with a `chrome-sandbox` / SUID sandbox error. Either fix the helper once:

```bash
sudo chown root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

or run `npm run dev:nosandbox`.

Before you call a change done: `npm run typecheck && npm test`, and for UI or behaviour changes an e2e scenario
(`scripts/e2e/scenarios/`) plus a look at its screenshots. Tests never run a real agent or push anywhere: the
harness uses fake CLIs in `scripts/e2e/fakebin/`.

## Layout

- `src/main`: Electron main process: ptys, SSH, git/gh, the hooks server, skills, notes, credential vault, persistence
- `src/preload`: the `window.api` bridge
- `src/renderer`: React UI; terminal sessions live in `lib/terminals.ts`, outside React
- `src/shared`: types and pure, unit-tested logic shared by every process
- `cli/`: the `sldev` CLI (`npm i -g sldev-cli`)
- `website/`: the site at https://sldev-io.vercel.app

## How missions track agents

**Claude Code** gets the richest tracking: missions launch `claude --settings <userData>/claude-hooks.json …`. That
file registers Claude Code hooks (SessionStart, UserPromptSubmit, PreToolUse, Notification, Stop, SessionEnd) that run
a tiny relay script with Electron's bundled Node and POST to a loopback server in the app (random port, per-run token).
Your own `~/.claude/settings.json` is never modified.

**Every other agent** is tracked from its terminal: output means *Working*, 5 seconds of quiet means *Ready for you*,
and a terminal bell, an OSC 9 / OSC 777 notification or the agent's approval prompt on screen means *Needs you*.
Worktrees, diff review, commit / merge / PR and notifications work the same for all agents. Custom agents are command
templates (`{prompt}`, `{model}`, `{name}`) in Settings → Agents.

## Installers

```bash
npm run dist:linux   # AppImage and deb
npm run dist:mac     # dmg, plus the zip auto-update needs (on macOS)
npm run dist:win     # NSIS installer (on Windows)
```

node-pty is native, so each OS builds its own installer.

## README media

The README's animated clips (`docs/media/*.webp`) are cut from the rendered promo (`marketing/promo`) by
`scripts/readme-media.sh`; the screenshot (`docs/media/mission-control.png`) is a real app capture from `npm run e2e -- mission-control`. When a
screen they show changes, render again and rerun the script.

## CI and releases

Launching (downloads, signing): see [docs/go-to-production.md](docs/go-to-production.md).

- **CI** (`.github/workflows/ci.yml`) runs on pushes to `master` and on pull requests: typecheck, unit tests, build.
  **CLI on Windows** (`.github/workflows/cli-windows.yml`) runs the CLI's tests on Windows when CLI files change.
- **Release** (`.github/workflows/release.yml`) runs when you push a `release/**` branch (e.g. `release/1.3.0`). It
  builds Linux (AppImage and deb), Windows (NSIS exe) and macOS (dmg, Intel and Apple Silicon), then publishes them
  with the update metadata electron-updater reads (`latest*.yml`, `.blockmap`, the macOS zip) as release
  `v<package.json version>` in this repo. Bump `version` before cutting the branch; pushing again to the branch
  replaces the assets. You can also start it from the Actions tab and switch macOS off.
- After publishing, releases older than 3 days (`KEEP_DAYS`) are deleted with their installers; their git tags stay.
- Users never browse that page: the website's `/download/<windows|mac|mac-intel|linux>` (`website/api/download.ts`)
  redirects to the newest matching installer, and `curl -fsSL https://sldev-io.vercel.app/install.sh | sh` installs
  it on macOS and Linux.
- A version with a suffix (`1.3.0-beta.1`, `1.3.0-rc.1`) becomes a GitHub **pre-release**, so it never shows as "Latest".

### Cutting a release

```bash
# 1. on an up-to-date master, set the version (no git tag: the workflow creates the release)
git switch master && git pull
npm version 1.3.0 --no-git-tag-version
git commit -am "Release v1.3.0" && git push origin master

# 2. push a release branch with the same version: this starts the build
git switch -c release/1.3.0
git push -u origin release/1.3.0

# 3. watch it (or open the Release workflow in the Actions tab), takes 10-20 minutes
gh run watch $(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId') --exit-status

# 4. back to work
git switch master
```

When it finishes, the website's download buttons and `install.sh` serve the new installers right away, and installed
builds pick the update up within 6 hours. If one OS fails, fix it on the release branch and push again; the files on
the release are replaced.

Builds are unsigned until signing secrets are added: Windows shows a SmartScreen warning, and on macOS users must
right-click → Open the first time (or run `xattr -cr /Applications/sldev-io.app`).
