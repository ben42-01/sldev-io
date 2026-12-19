// Agents and usage for a container project (D2, #16): agent detection inside the container, Claude transcripts and
// Codex sessions read through `docker exec` (only the appended bytes), and "not available" when out of reach.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { containerResolver, pathResolver, setTargetResolver } from '../src/main/exec'
import { claudeWhere, codexWhere, installedAgents, targetPaths } from '../src/main/missionTargets'
import { missionTokens } from '../src/main/usage'
import { USAGE_UNAVAILABLE } from '@shared/usage'

/**
 * A fake docker CLI: `inspect` answers from $FAKE_DOCKER_DIR/state (`<id> <running>`; no file: no such container),
 * `exec` runs its argv on this computer with only the container's PATH ($FAKE_DOCKER_DIR/cbin, a few tools and the
 * agents "installed in the container") and its CODEX_HOME; it fails like docker while the container is stopped.
 */
const FAKE = `#!/bin/sh
echo "$*" >> "$FAKE_DOCKER_DIR/calls"
case "$1" in
  inspect)
    [ -f "$FAKE_DOCKER_DIR/state" ] || { echo "Error: No such container: $7" >&2; exit 1; }
    cat "$FAKE_DOCKER_DIR/state" ;;
  exec)
    grep -q ' true' "$FAKE_DOCKER_DIR/state" 2>/dev/null || { echo "Error response from daemon: container is not running" >&2; exit 1; }
    shift
    while :; do case "$1" in -i|-t|-it) shift ;; -u|-w|-e) shift 2 ;; *) break ;; esac; done
    shift
    exec env -i PATH="$FAKE_DOCKER_DIR/cbin" HOME="$FAKE_DOCKER_DIR/home" CODEX_HOME="$FAKE_DOCKER_DIR/codex" "$@" ;;
  *) echo "fake docker: $*" >&2; exit 1 ;;
esac
`

const line = (id: string, out = 2) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })

describe.skipIf(process.platform === 'win32')('a container project: agents and usage', () => {
  let root: string
  let project: string
  let fake: string
  const path0 = process.env.PATH
  const ID = '1'.repeat(64)
  const state = (running: boolean | null): void => {
    const f = join(fake, 'state')
    if (running === null) rmSync(f, { force: true })
    else writeFileSync(f, `${ID} ${running}\n`)
  }
  const calls = (): string[] => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : [])
  const execs = (): string[] => calls().filter((c) => c.startsWith('exec '))
  let mounts: { host: string; inside: string }[]

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-cusage-'))
    project = join(root, 'shop')
    fake = join(root, 'fake')
    mkdirSync(join(fake, 'bin'), { recursive: true })
    mkdirSync(join(fake, 'cbin'), { recursive: true })
    mkdirSync(join(fake, 'home', '.claude', 'projects'), { recursive: true })
    mkdirSync(project)
    writeFileSync(join(fake, 'bin', 'docker'), FAKE, { mode: 0o755 })
    // the container's PATH: the tools the scripts use, and only `claude` of the agents
    for (const tool of ['sh', 'wc', 'tr', 'tail', 'head', 'cat', 'env']) symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim(), join(fake, 'cbin', tool))
    writeFileSync(join(fake, 'cbin', 'claude'), '#!/bin/sh\n', { mode: 0o755 })
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  beforeEach(() => {
    process.env.PATH = `${join(fake, 'bin')}:${path0}`
    process.env.FAKE_DOCKER_DIR = fake
    rmSync(join(fake, 'calls'), { force: true })
    state(true)
    mounts = [{ host: project, inside: '/workspace' }]
    setTargetResolver(containerResolver(() => ({ [project]: { kind: 'docker', container: 'shop-dev', mounts, user: '1000:1000' } }), pathResolver(() => undefined), 'linux'))
  })
  afterEach(() => {
    process.env.PATH = path0
    delete process.env.FAKE_DOCKER_DIR
    setTargetResolver(null)
  })

  it('offers only the agents installed in the container', async () => {
    expect(await installedAgents(['claude', 'codex', 'sh-not-an-agent', '-x'], project)).toEqual(['claude'])
    expect(execs()).toHaveLength(1)
  })

  it("a stopped container rejects with the reason, never this computer's agents", async () => {
    state(false)
    await expect(installedAgents(['claude', 'sh'], project)).rejects.toThrow(/shop-dev/)
    expect(execs()).toHaveLength(0)
    state(null)
    await expect(installedAgents(['sh'], project)).rejects.toThrow(/shop-dev/)
  })

  it('maps prompt paths through the mounts', async () => {
    expect(await targetPaths(project, [join(project, 'src', 'a.ts')])).toEqual(['/workspace/src/a.ts'])
    await expect(targetPaths(project, ['/etc/passwd'])).rejects.toThrow(/mounts/)
  })

  it("counts a container transcript's tokens, reading only the new bytes each poll", async () => {
    // the transcript path as Claude in the container names it: outside every mount, so only the container has it
    const file = join(fake, 'home', '.claude', 'projects', 't1.jsonl')
    const poll = async () => (await missionTokens([{ id: 'm', agent: 'claude', cwd: project, from: 0, to: 1, transcriptPath: file }], { claude: claudeWhere })).m
    writeFileSync(file, line('a') + '\n')
    expect(await poll()).toMatchObject({ output: 2 })
    const first = readFileSync(file).length
    const c = line('c', 5)
    appendFileSync(file, line('b') + '\n' + c.slice(0, 20))
    expect(await poll()).toMatchObject({ output: 4 })
    // the second read started right after the first one's bytes
    expect(readFileSync(join(fake, 'calls'), 'utf8')).toMatch(new RegExp(`${file} ${first + 1} \\d+\\n$`))
    appendFileSync(file, c.slice(20) + '\n')
    expect(await poll()).toMatchObject({ output: 9 })
    // stopped since: the numbers read so far hold, nothing made up
    state(false)
    expect(await poll()).toMatchObject({ output: 9 })
  })

  it('a transcript out of reach is "not available", never a number', async () => {
    const poll = async (p: string) => (await missionTokens([{ id: 'm', agent: 'claude', cwd: project, from: 0, to: 1, transcriptPath: p }], { claude: claudeWhere })).m
    expect(await poll(join(fake, 'home', '.claude', 'projects', 'missing.jsonl'))).toBe(USAGE_UNAVAILABLE)
    const file = join(fake, 'home', '.claude', 'projects', 't2.jsonl')
    writeFileSync(file, line('a') + '\n')
    state(false)
    expect(await poll(file)).toBe(USAGE_UNAVAILABLE)
  })

  it('reads a transcript under a folder the container mounts from here (~/.claude) on this computer', async () => {
    const hostClaude = join(root, 'host-claude')
    mkdirSync(join(hostClaude, 'projects'), { recursive: true })
    mounts = [{ host: project, inside: '/workspace' }, { host: hostClaude, inside: '/home/dev/.claude' }]
    // hooks store it as this computer's path (mapPath), so it's read here, with no docker call
    const file = join(hostClaude, 'projects', 't.jsonl')
    writeFileSync(file, line('a', 7) + '\n')
    expect((await missionTokens([{ id: 'm', agent: 'claude', cwd: project, from: 0, to: 1, transcriptPath: file }], { claude: claudeWhere })).m).toMatchObject({ output: 7 })
    expect(execs()).toHaveLength(0)
  })

  it("finds the container's Codex session for the mission's folder, and says when it can't ask", async () => {
    const started = Date.parse('2026-12-18T10:00:00.000Z')
    const d = new Date(started)
    const dir = join(fake, 'codex', 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    mkdirSync(dir, { recursive: true })
    const session = (cwd: string, total: number) =>
      [
        JSON.stringify({ type: 'session_meta', payload: { cwd, timestamp: new Date(started + 1000).toISOString() } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 0 } } } })
      ].join('\n') + '\n'
    writeFileSync(join(dir, 'ours.jsonl'), session('/workspace', 50))
    writeFileSync(join(dir, 'elsewhere.jsonl'), session('/other', 999))
    const req = { id: 'm', agent: 'codex', cwd: project, from: started, to: started + 60000 }
    expect((await missionTokens([req], { codex: codexWhere })).m).toMatchObject({ input: 50, output: 3 })
    // the next poll: files that didn't grow aren't read again (one exec for CODEX_HOME, one listing)
    rmSync(join(fake, 'calls'))
    expect((await missionTokens([req], { codex: codexWhere })).m).toMatchObject({ input: 50 })
    expect(execs()).toHaveLength(2)
    state(false)
    expect((await missionTokens([req], { codex: codexWhere })).m).toBe(USAGE_UNAVAILABLE)
  })
})
