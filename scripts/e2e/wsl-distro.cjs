// The fake WSL distro the W3 scenarios (wsl-review, wsl-flows) share: its programs, a project in it with a remote, and
// what they assert about every WSL run (no host path in a prompt, the work in the distro). See fakebin/wsl.exe.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const fakebin = path.join(__dirname, 'fakebin')
const which = (bin) => execFileSync('sh', ['-c', `command -v ${bin}`]).toString().trim()

/** variables the fake gh and agents read, passed into the distro the way a user would: listed in WSLENV */
const WSLENV = ['FAKE_GH_AUTHED', 'FAKE_GH_WHERE_LOG', 'FAKE_GH_SHIP', 'FAKE_GH_PR_128_HEAD', 'FAKE_GH_OLD', 'SLDEV_E2E_TMP', 'CODEX_HOME'].map((v) => `${v}/u`).join(':')

/**
 * A distro under `root`: claude, codex, gh, node and npm on the PATH its .bashrc sets (the app's PATH doesn't cross),
 * plus `extra` scripts by name. Returns its bin folder (remove gh from it to have no gh in the distro).
 */
function distro(root, name = 'Ubuntu', extra = {}) {
  const bin = path.join(root, name, 'opt', 'agents', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  for (const a of ['claude', 'codex', 'gh']) fs.symlinkSync(path.join(fakebin, a), path.join(bin, a))
  for (const b of ['node', 'npm']) fs.symlinkSync(which(b), path.join(bin, b))
  for (const [file, text] of Object.entries(extra)) fs.writeFileSync(path.join(bin, file), text, { mode: 0o755 })
  const home = path.join(root, name, 'root')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
  fs.writeFileSync(path.join(home, '.bashrc'), `export PATH=${bin}:/usr/local/bin:/usr/bin:/bin\n`)
  // the distro's own git identity: the host's ~/.gitconfig isn't there
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = e2e\n\temail = e2e@example.com\n')
  return bin
}

/**
 * gh gone from the distro. The dev box may have its own gh in /usr/bin, which the distro's PATH also has (the fake
 * doesn't chroot), so ours is replaced by what bash says for a program that isn't there, rather than removed.
 */
function removeGh(bin) {
  fs.rmSync(path.join(bin, 'gh'))
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "bash: gh: command not found" >&2\nexit 127\n', { mode: 0o755 })
}

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.com' }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/**
 * A git project at `dir` (a host path under the distro's root) with `files`, committed on main and pushed to a bare
 * `origin.git` next to it. The remote's URL is its host path: the fake distro doesn't chroot.
 */
function project(dir, files) {
  for (const [f, text] of Object.entries({ '.gitignore': '.sldev/runs/\n.sldev/drafts/\nnode_modules/\n', 'src/app.js': "console.log('hi')\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), text)
  }
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
  const origin = path.join(path.dirname(dir), `${path.basename(dir)}-origin.git`)
  git(path.dirname(dir), 'init', '-q', '--bare', '-b', 'main', origin)
  git(dir, 'remote', 'add', 'origin', origin)
  git(dir, 'push', '-q', '-u', 'origin', 'main')
  return origin
}

/** the wsl.exe calls so far, each its argv */
const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

/** the wsl.exe calls that ran `prog …args` (after `sldev`), e.g. ran(log, 'git', 'commit') */
const ran = (log, ...argv) => calls(log).filter((c) => {
  const a = c.slice(c.indexOf('sldev') + 1)
  const cmd = a[0] === 'bash' && a[1] === '-c' ? a[2].split(/\s+/) : a
  return argv.every((x, i) => cmd[i] === x || (i > 0 && cmd.includes(x)))
})

/** What every WSL scenario checks at its end: prompts name no host path under the test root, and work ran in the distro. */
async function noHostPaths(h, root, label) {
  const missions = (await h.js(`window.api.store.get('missions')`))?.missions ?? []
  const bad = missions.filter((m) => (m.prompt ?? '').includes(root))
  h.expect(missions.length > 0 && !bad.length, `${label}: no mission prompt names a host path under the test root (${missions.length} missions${bad.length ? `; ${bad.map((m) => m.title).join(', ')}` : ''})`)
}

module.exports = { WSLENV, distro, removeGh, project, git, calls, ran, noHostPaths }
