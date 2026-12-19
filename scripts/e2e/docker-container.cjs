// The real container the D3 docker scenarios (docker-flows, docker-review, docker-missions) share, mirroring
// wsl-distro.cjs for WSL: ubuntu:24.04 with this machine's node and npm and the fake agents bind-mounted (no image to pull),
// the project at /workspace, run as the project folder's owner. The app's own docker calls go through a logging shim
// in front of the real docker, so a scenario can tell what ran in the container (`docker exec`) from what ran here.
// Needs docker and the ubuntu:24.04 image: `container` returns null (and the scenario skips with a note) otherwise.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const fakebin = path.join(__dirname, 'fakebin')

/**
 * Starts the container for `project` (a host folder, mounted at /workspace) and sets it as the project's "Run in
 * container". `hostRoot` is told to the fake agents (FAKE_HOST_ROOT): a prompt naming a path under it is a host path
 * the container can't open, and they fail on it. `out` is the container's TMPDIR, readable from the host.
 */
async function container(h, { project, hostRoot, label, out }) {
  const realPath = process.env.PATH.split(path.delimiter).filter((d) => path.resolve(d) !== path.resolve(fakebin))
  const find = (name) => realPath.map((d) => path.join(d, name)).find((p) => fs.existsSync(p))
  const real = find('docker')
  const node = find('node')
  try {
    if (!real) throw new Error('no docker on PATH')
    if (!node) throw new Error('no node on PATH')
    execFileSync(real, ['image', 'inspect', 'ubuntu:24.04'], { stdio: 'ignore' })
  } catch (e) {
    h.log(`SKIP ${label}: needs docker, node and the ubuntu:24.04 image (${String(e.message ?? e).split('\n')[0]})`)
    return null
  }
  const bin = path.join(hostRoot, 'real-docker')
  const log = path.join(hostRoot, 'docker-calls.log')
  fs.mkdirSync(bin, { recursive: true })
  // one line per call, its arguments joined (a multi-line prompt on one line)
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$*" | tr '\\n' ' ' >> '${log}'\necho >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
  process.env.PATH = bin + path.delimiter + process.env.PATH

  const name = `sldev-e2e-${process.pid}-${label}`
  const docker = (...args) => execFileSync(real, args, { encoding: 'utf8' }).trim()
  const st = fs.statSync(project)
  const ro = (from, to) => ['-v', `${from}:${to}:ro`]
  // node's install folder: <prefix>/bin/node, with npm in <prefix>/lib/node_modules
  const prefix = path.dirname(path.dirname(fs.realpathSync(node)))
  docker('run', '-d', '--name', name, '-v', `${project}:/workspace`, '-v', `${out}:/out`, '-e', 'TMPDIR=/out', '-e', `FAKE_HOST_ROOT=${hostRoot}`,
    ...ro(prefix, '/opt/node'), ...ro(path.join(fakebin, 'claude'), '/usr/local/bin/claude'), ...ro(path.join(fakebin, 'codex'), '/usr/local/bin/codex'),
    'ubuntu:24.04', 'sleep', '1200')
  // node and npm from this machine's install (nvm's builds run on the image's glibc), linked where every shell finds them
  docker('exec', '-u', 'root', name, 'ln', '-s', `/opt/node/bin/${path.basename(fs.realpathSync(node))}`, '/opt/node/bin/npm', '/usr/local/bin/')
  const setting = { kind: 'docker', container: name, mounts: [{ host: project, inside: '/workspace' }], user: `${st.uid}:${st.gid}` }
  await h.js(`window.api.store.set('projectTargets', ${JSON.stringify({ targets: { [project]: setting } })})`)

  /** the docker calls so far, each one line */
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
  return {
    name,
    docker,
    calls,
    /** `docker exec … <name> <argv…>` calls whose command (after the container's name) starts with `argv` */
    execs: (...argv) => calls().filter((c) => c.startsWith('exec ') && c.includes(` ${name} ${argv.join(' ')}`)),
    remove: () => {
      try {
        execFileSync(real, ['rm', '-f', '-v', name], { stdio: 'ignore' })
      } catch {
        // already gone
      }
    }
  }
}

/** What every docker scenario checks at its end: no mission prompt names a host path under the test root. */
async function noHostPaths(h, hostRoot, label) {
  const missions = (await h.js(`window.api.store.get('missions')`))?.missions ?? []
  const bad = missions.filter((m) => (m.prompt ?? '').includes(hostRoot))
  h.expect(missions.length > 0 && !bad.length, `${label}: no mission prompt names a host path under the test root (${missions.length} missions${bad.length ? `; ${bad.map((m) => m.title).join(', ')}` : ''})`)
}

module.exports = { container, noHostPaths }
