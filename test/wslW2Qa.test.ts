// QA for WSL W2 (missions in WSL): edges the build's own tests leave open. The whole argv a WSL mission starts with
// (settings path, MCP config with Windows paths, a nasty prompt) through wrapArgv and the fake wsl.exe; the hook
// command with hostile paths; hook payload mapping that fails; per-target hook info, paths and agents through
// src/main/missionTargets.ts with the fake distro; distro names from wsl.exe's UTF-16LE list against the lowercase
// target keys; and the MCP tools' path handling for look-alike and worktree paths.
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'
import { request } from 'http'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { HookEvent, Mission } from '@shared/types'
import { interopHookCommand, parseDistroVersions, parseFoundCommands, projectTargetKey, shQuote, targetKey, type WorkspaceTarget } from '@shared/workspaceTarget'
import { agentCommand, findAgent, installedBin, setInstalledBins, sldevMcp } from '@shared/agents'
import { contextPointer } from '@shared/context'
import { hookInfo, hookInfoFor, startHookServer, stopHookServer } from '../src/main/hooks'
import { handleMcp } from '../src/main/mcp'
import { exec, pathResolver, setTargetResolver } from '../src/main/exec'
import { codexWhere, hostPathFor, installedAgents, missionHookInfo, targetPathFor, targetPaths } from '../src/main/missionTargets'
import { distroEnv, installedIn, knownVersions, parseDistroEnv, resetWslCaches } from '../src/main/wsl'
import { NASTY_PROMPTS } from './wslPrompts'

const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }
const M = '__SLDEV_PATH__'

/** the hook server's files and the fake distros share one temp root; the hook server is a module singleton */
let data: string
const events: HookEvent[] = []
let mapPath: (mission: string, p: string) => string = (_m, p) => p

beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), "sldev w2 qa's "))
  await startHookServer({ dir: data, node: '/opt/sldev io/sldev-io', onHook: (e) => events.push(e), mcp: { missions: () => [], send: () => {} }, mapPath: (m, p) => mapPath(m, p) })
})
afterAll(() => {
  stopHookServer()
  rmSync(data, { recursive: true, force: true })
})

const post = (mission: string, event: string, input: object): Promise<void> =>
  new Promise((done, fail) => {
    const info = hookInfo()!
    const body = JSON.stringify({ mission, event, input: JSON.stringify(input) })
    const req = request({ host: '127.0.0.1', port: info.port, path: '/hook', method: 'POST', headers: { 'x-sldev-token': info.token, 'content-type': 'application/json' } }, (res) => {
      res.resume()
      res.on('end', () => done())
    })
    req.on('error', fail)
    req.end(body)
  })

describe('hook payloads from a WSL mission', () => {
  afterEach(() => {
    events.length = 0
    mapPath = (_m, p) => p
  })

  it('keeps the path as it came when the mapper throws, and the event still arrives', async () => {
    mapPath = () => {
      throw new Error('no distro')
    }
    await post('m-1', 'SessionStart', { session_id: 's1', transcript_path: '/home/ann/.claude/projects/x/s1.jsonl' })
    await new Promise((r) => setTimeout(r, 100))
    expect(events).toHaveLength(1)
    expect(events[0].transcriptPath).toBe('/home/ann/.claude/projects/x/s1.jsonl')
  })

  it('never calls the mapper for a missing, empty or non-string transcript_path', async () => {
    const seen: string[] = []
    mapPath = (_m, p) => (seen.push(p), `mapped:${p}`)
    await post('m-1', 'SessionStart', { session_id: 's1' })
    await post('m-1', 'SessionStart', { session_id: 's2', transcript_path: '' })
    await post('m-1', 'SessionStart', { session_id: 's3', transcript_path: 42 })
    await post('m-1', 'SessionStart', { session_id: 's4', transcript_path: '/t.jsonl' })
    await new Promise((r) => setTimeout(r, 150))
    expect(seen).toEqual(['/t.jsonl'])
    expect(events.find((e) => e.sessionId === 's4')?.transcriptPath).toBe('mapped:/t.jsonl')
  })
})

describe('the interop hook command with hostile paths', () => {
  it('runs nothing hidden in the exe or relay path: $(…), backticks, double quotes and newlines stay text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sldev-hook-hostile-'))
    try {
      const pwned = join(dir, 'pwned')
      // run with the folder as cwd, so a `touch pwned` that ran would leave the file there
      const fake = join(dir, 'sl"dev $(touch pwned) .exe')
      writeFileSync(fake, '#!/bin/sh\nprintf "%s\\0" "$@"\n', { mode: 0o755 })
      const relay = 'C:\\Users\\a`touch pwned`\\x\ny\\hook-relay.cjs'
      const out = execFileSync('sh', ['-c', interopHookCommand(fake, relay, 'PreToolUse')], { cwd: dir, env: { PATH: process.env.PATH }, encoding: 'utf8' })
      expect(out.split('\0').slice(0, -1)).toEqual([relay, 'PreToolUse'])
      expect(existsSync(pwned)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the WSL settings file registers the same events and matchers as the local one, each through interop', async () => {
    const info = await missionHookInfo()
    expect(info).toBe(hookInfo())
    const local = JSON.parse(readFileSync(join(data, 'claude-hooks.json'), 'utf8')).hooks
    // a WSL folder's hook info writes the WSL file; reached here through the per-target function, not the fake
    hookInfoFor(ubuntu, { toTarget: (p) => `/mnt/c${p}`, interop: true })
    const wslFile = JSON.parse(readFileSync(join(data, 'claude-hooks-wsl-ubuntu.json'), 'utf8')).hooks
    expect(Object.keys(wslFile)).toEqual(Object.keys(local))
    for (const e of Object.keys(local)) {
      expect(wslFile[e][0].matcher).toBe(local[e][0].matcher)
      expect(wslFile[e][0].hooks[0].timeout).toBe(local[e][0].hooks[0].timeout)
      expect(wslFile[e][0].hooks[0].command).toBe(interopHookCommand(`/mnt/c/opt/sldev io/sldev-io`, join(data, 'hook-relay.cjs'), e))
      // the relay sits in a folder whose name has an apostrophe and a space: quoted for sh
      expect(wslFile[e][0].hooks[0].command.endsWith(`${shQuote(join(data, 'hook-relay.cjs'))} ${e}`)).toBe(true)
    }
  })
})

describe.skipIf(process.platform === 'win32')('missions through the fake distro', () => {
  let root: string
  let shop: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const bashrc = (distro: string, body: string): void => {
    const home = join(root, distro, 'root')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(join(home, '.bashrc'), body)
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-w2-qa-'))
    const bin = join(root, 'Ubuntu', 'opt', 'bin')
    mkdirSync(bin, { recursive: true })
    for (const b of ['claude', 'codex']) writeFileSync(join(bin, b), '#!/bin/sh\n', { mode: 0o755 })
    shop = join(root, 'Ubuntu', 'home', 'ann', 'shop')
    mkdirSync(shop, { recursive: true })
    mkdirSync(join(root, 'Ubuntu', 'srv'), { recursive: true })
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    resetWslCaches()
    setTargetResolver(null)
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const on = (): void => {
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    setTargetResolver(pathResolver(knownVersions))
    bashrc('Ubuntu', `export PATH=${join(root, 'Ubuntu', 'opt', 'bin')}:/usr/bin:/bin\nexport CODEX_HOME=/srv/codex\n`)
  }

  it("a whole Claude mission argv (settings, MCP config with Windows paths, nasty prompt) reaches the distro's program byte for byte", async () => {
    on()
    const claude = findAgent('claude')
    const mcp = sldevMcp({ command: '/mnt/c/Program Files/sldev-io/sldev-io.exe', script: "C:\\Users\\O'Brien\\AppData\\Roaming\\sldev-io\\sldev-mcp.cjs", env: { ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' } }, 'm-1')
    for (const prompt of NASTY_PROMPTS) {
      const argv = agentCommand(claude, {}, prompt, 'Title "quoted" $x', { settingsPath: "/mnt/c/Users/O'Brien/AppData/Roaming/sldev-io/claude-hooks-wsl.json", mcp, target: 'wsl:ubuntu' })
      expect(argv).toContain('--settings')
      const r = await exec(ubuntu, ['printf', '%s\\0', ...argv.slice(1)], shop)
      expect(r.code).toBe(0)
      expect(r.stdout.split('\0').slice(0, -1)).toEqual(argv.slice(1))
    }
  })

  it('a Codex mission argv with its MCP TOML strings arrives intact too', async () => {
    on()
    const codex = findAgent('codex')
    const mcp = sldevMcp({ command: '/mnt/c/Program Files/sldev-io/sldev-io.exe', script: 'C:\\Users\\ann\\AppData\\Roaming\\sldev-io\\sldev-mcp.cjs', env: { ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' } }, 'm-2')
    const argv = agentCommand(codex, {}, NASTY_PROMPTS[6], undefined, { mcp, target: 'wsl:ubuntu' })
    expect(argv.some((a) => a.includes('WSLENV'))).toBe(true)
    const r = await exec(ubuntu, ['printf', '%s\\0', ...argv.slice(1)], shop)
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(argv.slice(1))
  })

  it('a local folder gets exactly the old answers from every per-target helper', async () => {
    on()
    const here = join(data, 'proj')
    expect(await missionHookInfo(here)).toBe(hookInfo())
    expect(await targetPaths(here, [here, '/mnt/c/x', '\\\\server\\share\\y'])).toEqual([here, '/mnt/c/x', '\\\\server\\share\\y'])
    expect(hostPathFor(here, '/home/ann/.claude/x.jsonl')).toBe('/home/ann/.claude/x.jsonl')
    expect(targetPathFor(here, join(here, 'a b'))).toBe(join(here, 'a b'))
    expect(await installedAgents(['sh', 'sldev-surely-missing-bin'], here)).toEqual(['sh'])
    expect(await codexWhere(here)).toEqual({ home: process.env.CODEX_HOME || join(homedir(), '.codex'), cwd: here })
  })

  it('a WSL folder: hook info with distro paths, its agents, its prompt paths and Codex home', async () => {
    on()
    const info = await missionHookInfo(shop)
    expect(info?.port).toBe(hookInfo()!.port)
    expect(info?.settingsPath?.endsWith('claude-hooks-wsl-ubuntu.json')).toBe(true)
    expect(info?.mcp?.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' })
    expect(info?.noHooks).toBeUndefined()
    expect(await installedAgents(['claude', 'codex', 'gemini'], shop)).toEqual(['claude', 'codex'])
    const memory = join(shop, '.sldev', 'memory.md')
    expect(await targetPaths(shop, [shop, memory])).toEqual(['/home/ann/shop', '/home/ann/shop/.sldev/memory.md'])
    expect(hostPathFor(shop, '/home/ann/.claude/projects/s.jsonl')).toBe(join(root, 'Ubuntu', 'home', 'ann', '.claude', 'projects', 's.jsonl'))
    expect(hostPathFor(shop, 'relative/s.jsonl')).toBe('relative/s.jsonl')
    expect(await codexWhere(shop)).toEqual({ home: join(root, 'Ubuntu', 'srv', 'codex'), cwd: '/home/ann/shop' })
    // the prompt lines name distro paths only
    const [where, mem] = await targetPaths(shop, [shop, memory])
    const text = contextPointer([], where, { memoryPath: mem, memoryExists: true, tools: true })
    expect(text).not.toContain(root)
  })

  it('interop off: no settings, no MCP, and the reason names the distro and the fix', async () => {
    on()
    set('FAKE_WSL_INTEROP', '0')
    const info = await missionHookInfo(shop)
    expect(info?.settingsPath).toBeUndefined()
    expect(info?.mcp).toBeUndefined()
    expect(info?.noHooks).toMatch(/interop is off in Ubuntu/)
    expect(info?.noHooks).toMatch(/\[interop\] enabled=true.*wsl --shutdown/)
    expect(info?.port).toBe(hookInfo()!.port)
  })

  it('a newer WSL that registers only WSLInterop-late counts as interop on', async () => {
    on()
    set('FAKE_WSL_INTEROP', '0')
    const binfmt = join(root, 'Ubuntu', 'proc', 'sys', 'fs', 'binfmt_misc')
    mkdirSync(binfmt, { recursive: true })
    writeFileSync(join(binfmt, 'WSLInterop-late'), 'enabled\n')
    try {
      expect((await distroEnv('Ubuntu'))?.interop).toBe(true)
    } finally {
      rmSync(join(binfmt, 'WSLInterop-late'))
    }
  })

  it("binfmt_misc not mounted at all: interop is unknown (counts as on), not off", async () => {
    on()
    set('FAKE_WSL_BINFMT', '0')
    const env = await distroEnv('Ubuntu')
    expect(env?.path).toBeTruthy()
    expect(env?.interop).toBeUndefined()
    const info = await missionHookInfo(shop)
    expect(info?.noHooks).toBeUndefined()
    expect(info?.settingsPath).toBeTruthy()
  })

  it("a CODEX_HOME that isn't absolute is unknown: Codex usage is then not available, never guessed", async () => {
    on()
    bashrc('Ubuntu', 'export PATH=/usr/bin:/bin\nexport CODEX_HOME=relative/codex\n')
    expect((await distroEnv('Ubuntu'))?.codexHome).toBeUndefined()
    expect(await codexWhere(shop)).toBeNull()
  })

  it('a codex home with spaces is kept, and $HOME/.codex is the default', async () => {
    on()
    bashrc('Ubuntu', 'export PATH=/usr/bin:/bin\nexport CODEX_HOME="/srv/my codex"\n')
    expect((await distroEnv('Ubuntu'))?.codexHome).toBe('/srv/my codex')
    resetWslCaches()
    bashrc('Ubuntu', 'export PATH=/usr/bin:/bin\nunset CODEX_HOME\n')
    // the fake distro's $HOME is the host folder <root>/Ubuntu/root
    expect((await distroEnv('Ubuntu'))?.codexHome).toBe(`${join(root, 'Ubuntu', 'root')}/.codex`)
  })

  it('hostile agent names are checked as plain words, in one call, and run nothing', async () => {
    on()
    const pwned = join(root, 'pwned')
    const log = join(root, `calls-${Date.now()}.log`)
    set('FAKE_WSL_LOG', log)
    await distroEnv('Ubuntu')
    const before = readFileSync(log, 'utf8').split('\n').filter(Boolean).length
    const asked = ['claude', `x'; touch ${pwned}; '`, `$(touch ${pwned})`, `\`touch ${pwned}\``, 'a b', '-v', '--help', 'codex']
    expect(await installedIn('Ubuntu', asked)).toEqual(['claude', 'codex'])
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean).length - before).toBe(1)
    expect(existsSync(pwned)).toBe(false)
  })

  it('a distro that is not installed rejects with its name (the renderer then shows nothing installed)', async () => {
    on()
    await expect(installedIn('NotADistro', ['claude'])).rejects.toThrow(/NotADistro/)
  })
})

describe('the PATH read output edges', () => {
  it('reads CRLF around the flag and text after the last mark', () => {
    expect(parseDistroEnv(`motd\r\n${M}/usr/bin${M}interop=1\r\n${M}/home/a/.codex${M}\r\nbye\r\n`)).toEqual({ path: '/usr/bin', interop: true, codexHome: '/home/a/.codex' })
  })
  it('drops a codex home with a newline, and a PATH with one is no answer', () => {
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=0${M}/a\n/b${M}`)).toEqual({ path: '/usr/bin', interop: false })
    expect(parseDistroEnv(`${M}/usr/bin\n/x${M}interop=1${M}/c${M}`)).toBeNull()
  })
  it('a codex home without its closing mark is unknown', () => {
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=1${M}/home/a/.codex`)).toEqual({ path: '/usr/bin', interop: true })
  })
  it('only interop=0 counts as off', () => {
    for (const flag of ['interop=', 'interop=2', 'interop=00', 'INTEROP=0', 'interop = 0']) expect(parseDistroEnv(`${M}/usr/bin${M}${flag}${M}`)?.interop).toBeUndefined()
  })
})

describe("distro names from wsl.exe's UTF-16LE list against target keys", () => {
  const utf16 = (s: string, bom = true): Buffer => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, 'utf16le')])
  afterEach(() => {
    setInstalledBins([], 'wsl:ubuntu-22.04')
    setInstalledBins([], 'local')
  })

  it('a listed name in any case and a path in another give the same key, so installed agents are found', () => {
    const rows = parseDistroVersions(utf16('  NAME            STATE           VERSION\r\n* UBUNTU-22.04    Running         2\r\n  Debian          Stopped         1\r\n'))
    expect(rows.map((r) => [r.name, r.version])).toEqual([
      ['UBUNTU-22.04', 2],
      ['Debian', 1]
    ])
    const listed = targetKey({ kind: 'wsl', distro: rows[0].name })
    const fromPath = projectTargetKey({ kind: 'wsl', distro: 'ubuntu-22.04', version: 2 })
    expect(listed).toBe(fromPath)
    setInstalledBins(['agent'], listed)
    expect(installedBin(findAgent('cursor'), fromPath)).toBe('agent')
    // a WSL 1 distro's folder is local: its agents are this computer's
    expect(projectTargetKey({ kind: 'wsl', distro: rows[1].name, version: rows[1].version })).toBe('local')
  })

  it('the command -v answer: a stray BOM is trimmed, a NUL-damaged line and unasked names are not found', () => {
    expect(parseFoundCommands('\ufeffclaude\n', ['claude'])).toEqual(['claude'])
    expect(parseFoundCommands('claude\0\ncodex\n', ['claude', 'codex'])).toEqual(['codex'])
    expect(parseFoundCommands('rm\nclaude\n', ['claude'])).toEqual(['claude'])
    expect(parseFoundCommands('claude\nclaude\n', ['claude', 'claude'])).toEqual(['claude', 'claude'])
  })
})

describe('sldev tools: paths a WSL agent gives', () => {
  let dir: string
  // the host folders stand for \\wsl.localhost\Ubuntu\home\ann\shop and a worktree of it
  const host = (): string => join(dir, 'shop')
  const wt = (): string => join(dir, 'wt', 'feature')
  const self = (cwd = host()): Mission => ({ id: 'm-1', title: 'T', prompt: '', root: host(), cwd, options: { agent: 'claude' }, status: 'working', createdAt: 0, updatedAt: 0 })
  const paths = {
    toTarget: (_m: Mission, p: string): string => p.replace(dir, '/home/ann'),
    toHost: (_m: Mission, p: string): string => p.replace('/home/ann', dir)
  }
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-mcp-w2qa-'))
    mkdirSync(join(host(), '.sldev', 'drafts'), { recursive: true })
    mkdirSync(join(wt(), '.sldev', 'drafts'), { recursive: true })
    writeFileSync(join(wt(), '.sldev', 'drafts', 'mission-y.md'), '---\ntitle: Y\n---\n\nDo y.\n')
    writeFileSync(join(wt(), 'rel.md'), '---\ntitle: R\n---\n\nDo r.\n')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const memory = (): string => readFileSync(join(host(), '.sldev', 'memory.md'), 'utf8')

  it('sldev_remember keeps project and worktree files, drops look-alikes, the root itself and escapes', async () => {
    await handleMcp(
      {
        mission: 'm-1',
        tool: 'sldev_remember',
        args: { note: 'Note one.', paths: ['/home/ann/shopping/x.ts', '/home/ann/shop', '/home/ann/shop/../secret', '/home/ann/wt/feature/src/b.ts', '/home/ann/shop/src/c.ts', `${host()}/src/d.ts`] },
        cwd: ''
      },
      { missions: () => [self(wt())], send: () => {}, paths }
    )
    const line = memory().split('\n').find((l) => l.includes('Note one.'))!
    expect(line).toMatch(/files: src\/b\.ts, src\/c\.ts, src\/d\.ts$/)
    expect(line).not.toMatch(/shopping|secret/)
  })

  it('sldev_check in a worktree: a distro path and a relative one both read, and the drafts hint names the distro path', async () => {
    const deps = { missions: () => [self(wt())], send: () => {}, paths }
    const abs = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: '/home/ann/wt/feature/.sldev/drafts/mission-y.md' }, cwd: '' }, deps)
    expect(abs.text).toMatch(/^\/home\/ann\/wt\/feature\/\.sldev\/drafts\/mission-y\.md: OK/)
    expect(abs.text).toContain('reads drafts from /home/ann/shop/.sldev/drafts')
    expect(abs.text).not.toContain(dir)
    const rel = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: 'rel.md' }, cwd: '' }, deps)
    expect(rel.error).toBeUndefined()
    expect(rel.text).not.toContain(dir)
  })

  it('a mapper that throws leaves the path as given instead of failing the tool', async () => {
    const bad = { toTarget: (): string => { throw new Error('x') }, toHost: (): string => { throw new Error('y') } }
    const r = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: '/nowhere/file.md' }, cwd: '' }, { missions: () => [self()], send: () => {}, paths: bad })
    expect(r.error).toBe('Could not read /nowhere/file.md. Did you write it?')
    const s = await handleMcp({ mission: 'm-1', tool: 'sldev_remember', args: { note: 'Note two.', paths: ['src/e.ts'] }, cwd: '' }, { missions: () => [self()], send: () => {}, paths: bad })
    expect(s.text).toBe('Saved to the project memory.')
  })

  it('without path mappers (the CLI) the answers are the host paths, as before', async () => {
    const r = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: join(wt(), '.sldev', 'drafts', 'mission-y.md') }, cwd: '' }, { missions: () => [self(wt())], send: () => {} })
    expect(r.text).toContain(`reads drafts from ${join(host(), '.sldev', 'drafts')}`)
  })
})
