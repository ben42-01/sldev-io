import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { request } from 'http'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { HookEvent, Mission } from '@shared/types'
import { COMMANDS_SCRIPT, installPlace, interopHookCommand, onWindowsDrive, parseFoundCommands, projectTargetKey, shQuote, targetKey, toHost, toTarget, type WorkspaceTarget } from '@shared/workspaceTarget'
import { agentCommand, findAgent, installedBin, setInstalledBins, sldevMcp, statusSource } from '@shared/agents'
import { contextPointer, hitLine, recallText, type ContextHit } from '@shared/context'
import { hookInfo, hookInfoFor, startHookServer, stopHookServer } from '../src/main/hooks'
import { handleMcp } from '../src/main/mcp'
import { codexUsage } from '../src/main/usage'
import { distroEnv, distroEnvReady, installedIn, parseDistroEnv, projectTarget, resetWslCaches } from '../src/main/wsl'

const FAKE_WSL = resolve('scripts/e2e/fakebin/wsl.exe')
const ubuntu: WorkspaceTarget = { kind: 'wsl', distro: 'Ubuntu' }

describe('the interop hook command', () => {
  const exe = toTarget(ubuntu, 'C:\\Program Files\\sldev-io\\sldev-io.exe')
  const relay = "C:/Users/O'Brien/AppData/Roaming/sldev-io/hook-relay.cjs"

  it('runs the exe by its /mnt/c path and the relay by its Windows path, quoted for sh', () => {
    expect(exe).toBe('/mnt/c/Program Files/sldev-io/sldev-io.exe')
    expect(interopHookCommand(exe, relay, 'Stop')).toBe(
      `set -f; w=ELECTRON_RUN_AS_NODE:SLDEV_HOOK_PORT:SLDEV_HOOK_TOKEN:SLDEV_MISSION_ID; IFS=:; for v in $WSLENV; do case \${v%%/*} in ELECTRON_RUN_AS_NODE|SLDEV_HOOK_PORT|SLDEV_HOOK_TOKEN|SLDEV_MISSION_ID|'') ;; *) w=$w:$v ;; esac; done; unset IFS; ` +
        `ELECTRON_RUN_AS_NODE=1 WSLENV=$w '/mnt/c/Program Files/sldev-io/sldev-io.exe' 'C:/Users/O'\\''Brien/AppData/Roaming/sldev-io/hook-relay.cjs' Stop`
    )
  })

  it('sh hands the program its arguments intact and the hook variables crossing back', () => {
    const dir = mkdtempSync(join(tmpdir(), "sldev hook's "))
    try {
      // stands in for the exe at a path with a space and an apostrophe: prints what it got
      const fake = join(dir, 'sldev io.exe')
      writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" "run=$ELECTRON_RUN_AS_NODE" "wslenv=$WSLENV"\n')
      chmodSync(fake, 0o755)
      const out = execFileSync('sh', ['-c', interopHookCommand(fake, relay, 'Notification')], { env: { PATH: process.env.PATH, WSLENV: 'SLDEV_HOOK_PORT/u:USERPROFILE/p::SLDEV_MISSION_ID:ELECTRON_RUN_AS_NODE/w:*' }, encoding: 'utf8' })
      // the distro's own entries stay; ours appear once, unflagged (a second `SLDEV_HOOK_PORT/u` could win in WSL)
      expect(out.trim().split('\n')).toEqual([relay, 'Notification', 'run=1', 'wslenv=ELECTRON_RUN_AS_NODE:SLDEV_HOOK_PORT:SLDEV_HOOK_TOKEN:SLDEV_MISSION_ID:USERPROFILE/p:*'])
      // without a WSLENV of its own, no trailing colon
      const bare = execFileSync('sh', ['-c', interopHookCommand(fake, relay, 'Stop')], { env: { PATH: process.env.PATH }, encoding: 'utf8' })
      expect(bare).toContain('wslenv=ELECTRON_RUN_AS_NODE:SLDEV_HOOK_PORT:SLDEV_HOOK_TOKEN:SLDEV_MISSION_ID\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('quotes for sh', () => {
    expect(shQuote("it's")).toBe(`'it'\\''s'`)
    expect(shQuote('$HOME `x`')).toBe(`'$HOME \`x\`'`)
  })
})

describe('hook info per target', () => {
  let dir: string
  const events: HookEvent[] = []
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-hooks-'))
    // what an app before W3 left: one WSL settings file for every distro
    writeFileSync(join(dir, 'claude-hooks-wsl.json'), '{}')
    await startHookServer({
      dir,
      node: '/opt/sldev io/sldev-io',
      onHook: (e) => events.push(e),
      mcp: { missions: () => [], send: () => {} },
      mapPath: (mission, p) => (mission === 'm-wsl' ? toHost(ubuntu, p, { like: '\\\\wsl$\\Ubuntu\\home\\ann\\shop' }) : mission === 'm-wsl2' ? toHost(ubuntu, p, { like: '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop' }) : p)
    })
  })
  afterAll(() => {
    stopHookServer()
    rmSync(dir, { recursive: true, force: true })
  })

  it('a local folder gets exactly the hook info it always had', () => {
    const local = hookInfoFor({ kind: 'local' }, { toTarget: (p) => p })
    expect(local).toBe(hookInfo())
    expect(local).toEqual({ port: expect.any(Number), token: expect.any(String), settingsPath: join(dir, 'claude-hooks.json'), mcp: { command: '/opt/sldev io/sldev-io', script: join(dir, 'sldev-mcp.cjs') } })
    const settings = JSON.parse(readFileSync(join(dir, 'claude-hooks.json'), 'utf8'))
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(`ELECTRON_RUN_AS_NODE=1 "/opt/sldev io/sldev-io" "${join(dir, 'hook-relay.cjs')}" Stop`)
  })

  it('a WSL folder gets the distro settings file and the MCP server through interop', () => {
    const asDistro = (p: string): string => `/mnt/c${p}`
    const info = hookInfoFor(ubuntu, { toTarget: asDistro, interop: true })!
    expect(info.settingsPath).toBe(asDistro(join(dir, 'claude-hooks-wsl-ubuntu.json')))
    expect(info.mcp).toEqual({ command: '/mnt/c/opt/sldev io/sldev-io', script: join(dir, 'sldev-mcp.cjs'), env: { ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' } })
    expect(info.noHooks).toBeUndefined()
    const settings = JSON.parse(readFileSync(join(dir, 'claude-hooks-wsl-ubuntu.json'), 'utf8'))
    expect(settings.hooks.PreToolUse[0].matcher).toBe('*')
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(interopHookCommand('/mnt/c/opt/sldev io/sldev-io', join(dir, 'hook-relay.cjs'), 'Stop'))
    // the MCP config Claude and Codex get carries WSLENV
    expect(sldevMcp(info.mcp!, 'm-1').env).toEqual({ ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' })
    // the local file is untouched
    expect(readFileSync(join(dir, 'claude-hooks.json'), 'utf8')).not.toContain('WSLENV')
  })

  it("an executable the distro can't name degrades to no hooks instead of throwing", () => {
    const share = hookInfoFor(ubuntu, {
      toTarget: () => {
        throw new Error('\\\\server\\share is in no distro')
      },
      interop: true
    })!
    expect(share.settingsPath).toBeUndefined()
    expect(share.mcp).toBeUndefined()
    expect(share.noHooks).toMatch(/no path inside this WSL distro/)
    expect(share.port).toBe(hookInfo()!.port)
  })

  it('an unknown interop answer counts as on; interop off gives neither hooks nor tools, and says why', () => {
    expect(hookInfoFor(ubuntu, { toTarget: (p) => p })!.settingsPath).toBeDefined()
    const off = hookInfoFor(ubuntu, { toTarget: (p) => p, interop: false, interopOff: 'Interop is off in Ubuntu.' })!
    expect(off.settingsPath).toBeUndefined()
    expect(off.mcp).toBeUndefined()
    expect(off.noHooks).toBe('Interop is off in Ubuntu.')
    expect(off.port).toBe(hookInfo()!.port)
  })

  it("each distro gets its own settings file with the app's executable as that distro mounts it; the old shared file is gone", () => {
    expect(existsSync(join(dir, 'claude-hooks-wsl.json'))).toBe(false)
    const a = hookInfoFor(ubuntu, { toTarget: (p) => `/mnt/c${p}`, interop: true })!
    const b = hookInfoFor({ kind: 'wsl', distro: 'Debian' }, { toTarget: (p) => `/c${p}`, interop: true })!
    expect(a.settingsPath).toBe(`/mnt/c${join(dir, 'claude-hooks-wsl-ubuntu.json')}`)
    expect(b.settingsPath).toBe(`/c${join(dir, 'claude-hooks-wsl-debian.json')}`)
    const stop = (f: string): string => JSON.parse(readFileSync(join(dir, f), 'utf8')).hooks.Stop[0].hooks[0].command
    expect(stop('claude-hooks-wsl-ubuntu.json')).toBe(interopHookCommand('/mnt/c/opt/sldev io/sldev-io', join(dir, 'hook-relay.cjs'), 'Stop'))
    expect(stop('claude-hooks-wsl-debian.json')).toBe(interopHookCommand('/c/opt/sldev io/sldev-io', join(dir, 'hook-relay.cjs'), 'Stop'))
    expect(b.mcp?.command).toBe('/c/opt/sldev io/sldev-io')
    // a root read later (the first read failed) rewrites that distro's file
    hookInfoFor({ kind: 'wsl', distro: 'Debian' }, { toTarget: (p) => `/mnt/c${p}`, interop: true })
    expect(stop('claude-hooks-wsl-debian.json')).toBe(interopHookCommand('/mnt/c/opt/sldev io/sldev-io', join(dir, 'hook-relay.cjs'), 'Stop'))
  })

  it('docker without a mailbox in the container gets no hooks, and the reason (the mailbox itself: test/mailbox.test.ts)', () => {
    expect(hookInfoFor({ kind: 'docker', container: 'c', mounts: [] }, { toTarget: (p) => p })).toMatchObject({ noHooks: expect.stringMatching(/container c/) })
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

  it("maps a WSL mission's transcript path to the host, keeping the project's UNC head", async () => {
    await post('m-wsl', 'SessionStart', { session_id: 's', transcript_path: '/home/ann/.claude/projects/x/s.jsonl' })
    await post('m-wsl2', 'SessionStart', { session_id: 's', transcript_path: '/home/ann/.claude/projects/x/s.jsonl' })
    await post('m-local', 'SessionStart', { session_id: 's', transcript_path: '/home/me/.claude/projects/x/s.jsonl' })
    await new Promise((r) => setTimeout(r, 100))
    expect(events.map((e) => e.transcriptPath)).toEqual([
      '\\\\wsl$\\Ubuntu\\home\\ann\\.claude\\projects\\x\\s.jsonl',
      '\\\\wsl.localhost\\Ubuntu\\home\\ann\\.claude\\projects\\x\\s.jsonl',
      '/home/me/.claude/projects/x/s.jsonl'
    ])
  })
})

describe('the PATH read', () => {
  const M = '__SLDEV_PATH__'
  it('also reads the interop flag and Codex home', () => {
    expect(parseDistroEnv(`hello\n${M}/usr/bin:/bin${M}interop=1${M}/home/ann/.codex${M}`)).toEqual({ path: '/usr/bin:/bin', interop: true, codexHome: '/home/ann/.codex' })
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=0${M}/srv/codex${M}`)).toEqual({ path: '/usr/bin', interop: false, codexHome: '/srv/codex' })
  })
  it('a missing or garbled flag is unknown (counts as on); a missing PATH is no answer', () => {
    // an older script's output: only the PATH
    expect(parseDistroEnv(`${M}/usr/bin${M}`)).toEqual({ path: '/usr/bin' })
    expect(parseDistroEnv(`${M}/usr/bin${M}interop=maybe${M}relative${M}`)).toEqual({ path: '/usr/bin' })
    expect(parseDistroEnv('no marks')).toBeNull()
  })
})

describe('with the fake wsl.exe', () => {
  let root: string
  const saved: Record<string, string | undefined> = {}
  const set = (k: string, v: string | undefined): void => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sldev-wsl-w2-'))
    for (const d of ['Ubuntu', 'Ubuntu-22.04']) {
      const bin = join(root, d, 'opt', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
      if (d === 'Ubuntu') writeFileSync(join(bin, 'agent'), '#!/bin/sh\n', { mode: 0o755 })
      mkdirSync(join(root, d, 'root'), { recursive: true })
      writeFileSync(join(root, d, 'root', '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
      writeFileSync(join(root, d, 'root', '.bashrc'), `export PATH=${bin}:/usr/bin:/bin\nexport CODEX_HOME=/srv/codex\n`)
      mkdirSync(join(root, d, 'home', 'ann', 'shop'), { recursive: true })
    }
  })
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
    resetWslCaches()
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const on = (): string => {
    const log = join(root, `calls-${Math.random().toString(36).slice(2)}.log`)
    set('SLDEV_WSL_ON_LINUX', '1')
    set('SLDEV_WSL_EXE', FAKE_WSL)
    set('SLDEV_E2E_WSL_ROOT', root)
    set('FAKE_WSL_LOG', log)
    return log
  }
  const count = (log: string): number => readFileSync(log, 'utf8').split('\n').filter(Boolean).length

  it('reads PATH, interop, CODEX_HOME and the drive root in one call', async () => {
    const log = on()
    expect(await distroEnv('Ubuntu')).toEqual({ path: `${join(root, 'Ubuntu', 'opt', 'bin')}:/usr/bin:/bin`, interop: true, codexHome: '/srv/codex', driveRoot: '/mnt/' })
    expect((await distroEnvReady('Ubuntu')).interop).toBe(true)
    expect(count(log)).toBe(1)
  })

  it('interop off: the flag, and the hint says so', async () => {
    on()
    set('FAKE_WSL_INTEROP', '0')
    expect((await distroEnvReady('Ubuntu-22.04')).interop).toBe(false)
    const folder = join(root, 'Ubuntu-22.04', 'home', 'ann', 'shop')
    expect(await projectTarget(folder)).toEqual({ kind: 'wsl', distro: 'Ubuntu-22.04', version: 2, interop: false })
    resetWslCaches()
    set('FAKE_WSL_INTEROP', undefined)
    expect(await projectTarget(folder)).toEqual({ kind: 'wsl', distro: 'Ubuntu-22.04', version: 2 })
  })

  it('checks every agent in the distro with one wsl.exe call, after the PATH read', async () => {
    const log = on()
    await distroEnv('Ubuntu')
    const before = count(log)
    expect(await installedIn('Ubuntu', ['claude', 'codex', 'agent', 'cursor-agent', ''])).toEqual(['claude', 'agent'])
    expect(count(log) - before).toBe(1)
    expect(await installedIn('Ubuntu-22.04', ['claude', 'agent'])).toEqual(['claude'])
  })
})

describe('agents per target', () => {
  afterEach(() => {
    setInstalledBins([], 'local')
    setInstalledBins([], 'wsl:ubuntu')
  })
  const cursor = findAgent('cursor')

  it('keeps installed names per target, local by default', () => {
    setInstalledBins(['cursor-agent'], 'local')
    setInstalledBins(['agent'], 'wsl:ubuntu')
    expect(installedBin(cursor)).toBe('cursor-agent')
    expect(installedBin(cursor, 'wsl:ubuntu')).toBe('agent')
    expect(installedBin(cursor, 'wsl:debian')).toBeUndefined()
  })

  it("argv[0] becomes the alias installed in the mission's target", () => {
    setInstalledBins(['cursor-agent'], 'local')
    setInstalledBins(['agent'], 'wsl:ubuntu')
    expect(agentCommand(cursor, {}, 'go', undefined)[0]).toBe('cursor-agent')
    expect(agentCommand(cursor, {}, 'go', undefined, { target: 'wsl:ubuntu' })[0]).toBe('agent')
  })

  it('target keys, and where a missing agent should be', () => {
    expect(targetKey({ kind: 'local' })).toBe('local')
    expect(targetKey({ kind: 'wsl', distro: 'Ubuntu-22.04' })).toBe('wsl:ubuntu-22.04')
    expect(projectTargetKey({ kind: 'wsl', distro: 'Ubuntu', version: 2 })).toBe('wsl:ubuntu')
    expect(projectTargetKey({ kind: 'wsl', distro: 'Legacy', version: 1 })).toBe('local')
    expect(projectTargetKey({ kind: 'local' })).toBe('local')
    expect(installPlace({ kind: 'wsl', distro: 'Ubuntu', version: 2 })).toBe('installed in the WSL distro Ubuntu')
    expect(installPlace({ kind: 'local' })).toBe('on your PATH')
    expect(installPlace(null)).toBe('on your PATH')
  })

  it('reads the command -v script output', () => {
    expect(parseFoundCommands('claude\r\nagent\nnoise line\n', ['claude', 'codex', 'agent'])).toEqual(['claude', 'agent'])
    const out = execFileSync('sh', ['-c', COMMANDS_SCRIPT, 'sh', 'sh', 'sldev-surely-missing', 'ls'], { encoding: 'utf8' })
    expect(out.trim().split('\n').map((l) => l.split('\t')[0])).toEqual(['sh', 'ls'])
    expect(out).toMatch(/^sh\t\/\S*\/sh\n/)
    expect(parseFoundCommands(out, ['sh', 'sldev-surely-missing', 'ls'])).toEqual(['sh', 'ls'])
  })

  it("doesn't count an agent found only on a Windows drive (WSL appends the Windows PATH)", () => {
    const out = [
      'claude\t/mnt/c/Users/rogue/AppData/Roaming/npm/claude',
      'opencode\t/home/rogue/.nvm/versions/node/v22.23.5/bin/opencode',
      'codex\t/mnt/d/tools/codex',
      'gemini\t/mnt/C/not-a-drive/gemini', // drives are mounted lowercase: /mnt/C is an ordinary folder
      'agent\t/mnt/wsl/agent', // WSL's own shared folder, not a drive
      'aider\taider' // a shell function or alias: no path
    ].join('\n')
    expect(parseFoundCommands(out, ['claude', 'opencode', 'codex', 'gemini', 'agent', 'aider'])).toEqual(['opencode', 'gemini', 'agent', 'aider'])
    expect(onWindowsDrive('/mnt/c/Program Files/x')).toBe(true)
    expect(onWindowsDrive('/mnt/c')).toBe(false)
    expect(onWindowsDrive('/home/ann/mnt/c/x')).toBe(false)
  })

  it('the mission details say why hooks were left off', () => {
    const claude = findAgent('claude')
    expect(statusSource(claude)).toMatch(/its hooks report/)
    expect(statusSource(claude, 'WSL interop is off in Ubuntu.')).toMatch(/^Claude Code doesn't report its status here: WSL interop is off in Ubuntu\. So sldev-io watches its terminal/)
  })
})

describe('paths in prompts', () => {
  const hit: ContextHit = { kind: 'learning', source: '.sldev/memory.md', line: 12, title: 'Use npm ci', body: 'Use npm ci', paths: [], origin: '', day: '2026-12-01' } as unknown as ContextHit

  it('a local root is written as before; a distro root gives distro paths', () => {
    expect(hitLine(hit, 'C:\\work\\shop')).toBe('- C:\\work\\shop\\.sldev\\memory.md:12: Use npm ci (2026-12-01)')
    expect(hitLine(hit, '/home/me/shop')).toBe('- /home/me/shop/.sldev/memory.md:12: Use npm ci (2026-12-01)')
    const root = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
    const where = toTarget(ubuntu, root)
    const text = contextPointer([hit], where, { memoryPath: toTarget(ubuntu, `${root}\\.sldev\\memory.md`), memoryExists: true, tools: true })
    expect(text).toContain('in /home/ann/shop/.sldev/memory.md. Read it')
    expect(text).toContain('- /home/ann/shop/.sldev/memory.md:12: Use npm ci')
    expect(text).not.toContain('wsl.localhost')
    expect(recallText([hit], where)).toBe('- /home/ann/shop/.sldev/memory.md:12: Use npm ci (2026-12-01)')
  })
})

describe('sldev tools from a WSL mission', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sldev-mcp-wsl-'))
    mkdirSync(join(dir, 'shop', '.sldev', 'drafts'), { recursive: true })
    writeFileSync(join(dir, 'shop', '.sldev', 'drafts', 'mission-x.md'), '---\ntitle: X\n---\n\nDo x.\n')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  // the host folder stands for \\wsl.localhost\Ubuntu\home\ann\shop; the agent names it /home/ann/shop
  const host = (): string => join(dir, 'shop')
  const self = (): Mission => ({ id: 'm-1', title: 'T', prompt: '', root: host(), cwd: host(), options: { agent: 'claude' }, status: 'working', createdAt: 0, updatedAt: 0 })
  const paths = {
    toTarget: (_m: Mission, p: string): string => p.replace(host(), '/home/ann/shop'),
    toHost: (_m: Mission, p: string): string => p.replace('/home/ann/shop', host())
  }

  it('sldev_check reads a Linux absolute path where the host finds it, and names it as the agent does', async () => {
    const r = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: '/home/ann/shop/.sldev/drafts/mission-x.md' }, cwd: '' }, { missions: () => [self()], send: () => {}, paths })
    expect(r.text).toBe('/home/ann/shop/.sldev/drafts/mission-x.md: OK. A build mission: "X", 0 criteria.')
    const missing = await handleMcp({ mission: 'm-1', tool: 'sldev_check', args: { path: '/home/ann/shop/nope.md' }, cwd: '' }, { missions: () => [self()], send: () => {}, paths })
    expect(missing.error).toBe('Could not read /home/ann/shop/nope.md. Did you write it?')
  })

  it("sldev_remember keeps a file the agent named by its distro path, relative to the project", async () => {
    await handleMcp({ mission: 'm-1', tool: 'sldev_remember', args: { note: 'Run npm ci first.', paths: ['/home/ann/shop/src/app.ts', '/etc/passwd'] }, cwd: '' }, { missions: () => [self()], send: () => {}, paths })
    const memory = readFileSync(join(host(), '.sldev', 'memory.md'), 'utf8')
    expect(memory).toMatch(/Run npm ci first\..*files: src\/app\.ts$/m)
    expect(memory).not.toContain('passwd')
  })
})

describe('Codex usage in a distro', () => {
  let home: string
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'sldev-codex-'))
    const day = new Date(Date.UTC(2026, 11, 4, 12))
    const dir = join(home, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'))
    mkdirSync(dir, { recursive: true })
    const session = (cwd: string, tokens: number): string =>
      [
        JSON.stringify({ type: 'session_meta', payload: { cwd, timestamp: day.toISOString() } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: tokens, output_tokens: 10 } } } })
      ].join('\n') + '\n'
    writeFileSync(join(dir, 'rollout-a.jsonl'), session('/home/ann/shop', 1000))
    writeFileSync(join(dir, 'rollout-b.jsonl'), session('/home/ann/other', 5000))
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))
  const t = Date.UTC(2026, 11, 4, 12)
  const req = { id: 'm', agent: 'codex', cwd: '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop', from: t - 1000, to: t + 60000 }

  it("finds the session whose cwd is the mission's folder as the distro sees it", async () => {
    const u = await codexUsage(req, async () => ({ home, cwd: '/home/ann/shop' }))
    expect(u?.input).toBe(1000)
  })
  it('unknown where → null, never another session', async () => {
    expect(await codexUsage(req, async () => null)).toBeNull()
    // the host path never matches a distro session
    expect(await codexUsage(req, async () => ({ home, cwd: req.cwd }))).toBeNull()
  })
})
