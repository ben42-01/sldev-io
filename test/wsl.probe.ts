/**
 * WSL probe: measures wsl.exe on a real Windows machine and checks that prompts survive it. Not part of `npm test`
 * (the file isn't *.test.ts); it has its own config, vitest.wsl-probe.config.mts.
 *
 * Run it on Windows 11 with WSL 2, from the repo root after `npm ci`:
 *
 *   npm run wsl:probe                              (the default distro)
 *   set WSL_PROBE_DISTRO=Ubuntu-22.04 && npm run wsl:probe     (cmd.exe)
 *   $env:WSL_PROBE_DISTRO='Ubuntu-22.04'; npm run wsl:probe    (PowerShell)
 *
 * The distro needs bash, git and coreutils (printf, od). It takes a few minutes; one step waits 7 s on purpose. It prints a Markdown block and writes it to
 * .e2e-out/wsl-probe.md: paste that into docs/remote-workspaces.md under "Probe results".
 *
 * On Linux it runs against the fake (SLDEV_WSL_ON_LINUX=1 SLDEV_WSL_EXE=<abs>/scripts/e2e/fakebin/wsl.exe
 * SLDEV_E2E_WSL_ROOT=<dir>), which only checks the probe itself: those numbers mean nothing.
 */
import { execFile, type ExecFileOptions } from 'child_process'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { it } from 'vitest'
import { parseDistroList, toHost } from '../src/shared/workspaceTarget'
import { exec, execShell, ptyLaunch, ptySpawn } from '../src/main/exec'
import { run } from '../src/main/git'
import { NASTY_PROMPTS } from './wslPrompts'

const onWindows = process.platform === 'win32'
const fake = !onWindows && process.env.SLDEV_WSL_ON_LINUX === '1' && !!process.env.SLDEV_WSL_EXE
const WSL = process.env.SLDEV_WSL_EXE || 'wsl.exe'
const RUNS = 20

function raw(args: string[], opts: ExecFileOptions = {}): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) =>
    execFile(WSL, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout as Buffer, stderr: String(stderr) })
    )
  )
}

async function time(fn: () => Promise<unknown>): Promise<{ median: number; p90: number }> {
  const ms: number[] = []
  await fn() // warm-up: the first call may boot the distro's VM
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now()
    await fn()
    ms.push(performance.now() - t)
  }
  ms.sort((a, b) => a - b)
  return { median: Math.round(ms[Math.floor(ms.length / 2)]), p90: Math.round(ms[Math.floor(ms.length * 0.9) - 1]) }
}

const label = (p: string): string => {
  if (!p) return '(empty)'
  const shown = p.length > 40 ? `${p.slice(0, 12)}… (${Buffer.byteLength(p)} bytes)` : p
  return '`' + JSON.stringify(shown).slice(1, -1).replace(/`/g, '\\`').replace(/\|/g, '\\|') + '`'
}

const bashQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex')

it.runIf(onWindows || fake)('probes wsl.exe', { timeout: 15 * 60_000 }, async () => {
  const distro = process.env.WSL_PROBE_DISTRO || (await defaultDistro())
  const target = { kind: 'wsl' as const, distro }
  const out: string[] = []
  const say = (line = ''): void => void out.push(line)

  say(`### wsl.exe probe: ${distro}${fake ? ' (FAKE wsl.exe on Linux: not real numbers)' : ''}`)
  say()
  say(`${new Date().toISOString().slice(0, 10)} · ${process.platform} · node ${process.version} · ${RUNS} calls each after one warm-up`)
  say()

  // a repository inside the distro for the git timing
  const repo = '/tmp/sldev-wsl-probe'
  const prep = await exec(target, ['bash', '-c', `mkdir -p ${repo} && cd ${repo} && (git rev-parse --git-dir >/dev/null 2>&1 || git init -q) && echo ok > a.txt`], undefined)
  if (prep.code !== 0) throw new Error(`Couldn't set up ${repo} in ${distro}: ${prep.stderr}`)

  say('**Startup cost (ms)**')
  say()
  say('| Call | median | p90 |')
  say('|---|---|---|')
  const rows: [string, () => Promise<unknown>][] = [
    ['`wsl.exe -d X --exec true`', () => raw(['-d', distro, '--exec', 'true'])],
    ["`… --exec bash -lc 'exec \"$@\"' sldev true` (exec(), what sldev runs)", () => exec(target, ['true'], undefined)],
    ['`… git -C <repo> status --porcelain` (exec())', () => exec(target, ['git', '-C', repo, 'status', '--porcelain'], undefined)],
    ['local `git status --porcelain` through run(), for scale', () => run('git', ['status', '--porcelain'], process.cwd())]
  ]
  for (const [name, fn] of rows) {
    const t = await time(fn)
    say(`| ${name} | ${t.median} | ${t.p90} |`)
  }
  say()

  say('**Prompt matrix** (each prompt sent alone into `printf \'%s\\0\' "$@"`, compared byte for byte)')
  say()
  say('| Prompt | `--exec` (exec()) | `--` (default shell) | `--exec` through node-pty |')
  say('|---|---|---|---|')
  let allExec = true
  for (const p of NASTY_PROMPTS) {
    const viaExec = await exec(target, ['printf', '%s\\0', p], undefined)
    const execOk = viaExec.code === 0 && viaExec.stdout === `${p}\0`
    // the format is quoted for the shell, so only the prompt is at its mercy
    const dash = await raw(['-d', distro, '--', 'printf', "'%s\\0'", p])
    const dashOk = dash.code === 0 && dash.stdout.toString('utf8') === `${p}\0`
    const ptyOk = await throughPty(target, p)
    allExec &&= execOk && ptyOk
    const mark = (ok: boolean, detail = ''): string => (ok ? 'same' : `**differs**${detail}`)
    say(`| ${label(p)} | ${mark(execOk, execOk ? '' : ` (exit ${viaExec.code})`)} | ${mark(dashOk, dashOk ? '' : ` (exit ${dash.code})`)} | ${mark(ptyOk)} |`)
  }
  say()
  say(allExec ? '`--exec` kept every prompt byte-exact, also through node-pty.' : '`--exec` changed at least one prompt: W2 needs the prompt-in-a-file fallback (plan, Risks).')
  say()

  say('**A folder in `--cd`** (`\\\\wsl.localhost\\…` with a space and non-ASCII, mapped by toTarget)')
  say()
  const odd = '/tmp/sldev wsl probé'
  // the fake doesn't chroot: --cd lands under SLDEV_E2E_WSL_ROOT/<distro>, while a path in argv is the host's
  const inFake = fake ? join(process.env.SLDEV_E2E_WSL_ROOT ?? '', distro, odd) : odd
  if (fake) mkdirSync(inFake, { recursive: true })
  else await exec(target, ['mkdir', '-p', odd], undefined)
  const pwd = await exec(target, ['pwd'], toHost(target, odd))
  const pwdOk = pwd.code === 0 && pwd.stdout === `${inFake}\n`
  say(pwdOk ? `\`pwd\` in \`${toHost(target, odd)}\` gave \`${odd}\`: same.` : `**differs**: exit ${pwd.code}, \`${JSON.stringify(pwd.stdout)}\` ${pwd.stderr.trim()}`)
  say()

  say('**Typed command lines** (execShell: `printf \'%s\\0\' <prompt quoted for bash>` through `bash -lc`, in the folder above)')
  say()
  say('| Prompt | execShell |')
  say('|---|---|')
  let allShell = true
  for (const p of NASTY_PROMPTS) {
    const r = await execShell(target, `printf '%s\\0' ${bashQuote(p)}`, toHost(target, odd))
    const ok = !r.error && r.stdout === `${p}\0`
    allShell &&= ok
    say(`| ${label(p)} | ${ok ? 'same' : `**differs**${r.error ? ` (exit ${r.error.code})` : ''}`} |`)
  }
  say()
  say(allShell ? 'Every typed command line arrived as written.' : 'At least one typed command line changed on the way: check the quoting before W1 runs tasks in WSL.')
  say()

  say('**A timeout** (exec() with `timeout: 500` kills wsl.exe; does the program in the distro die too?)')
  say()
  const marker = '/tmp/sldev-wsl-probe/survived'
  await exec(target, ['rm', '-f', marker], undefined)
  const killed = await exec(target, ['sh', '-c', `sleep 5; touch ${marker}`], undefined, { timeout: 500 })
  await new Promise((r) => setTimeout(r, 7000))
  const survived = (await exec(target, ['test', '-e', marker], undefined)).code === 0
  say(
    `wsl.exe was ${killed.killed ? 'killed' : `**not killed** (exit ${killed.code})`}; ` +
      (survived
        ? '**the program in the distro kept running** (the marker appeared): W1 needs to kill it inside the distro (a git left running keeps index.lock).'
        : 'the program in the distro stopped with it (no marker after 7 s).')
  )
  say()

  say('**Login-shell PATH** (`bash -lc`, what sldev runs, against `bash -lic`, which also reads .bashrc)')
  say()
  say('| | `bash -lc` | `bash -lic` |')
  say('|---|---|---|')
  for (const bin of ['node', 'git', 'claude', 'codex']) {
    const lc = await exec(target, ['bash', '-lc', `command -v ${bin}`], undefined)
    const lic = await exec(target, ['bash', '-lic', `command -v ${bin}`], undefined)
    const show = (r: { code: number; stdout: string }): string => (r.code === 0 ? '`' + r.stdout.trim().split('\n').pop() + '`' : 'not found')
    say(`| ${bin} | ${show(lc)} | ${show(lic)} |`)
  }
  say()

  const text = out.join('\n')
  mkdirSync('.e2e-out', { recursive: true })
  writeFileSync(join('.e2e-out', 'wsl-probe.md'), text + '\n')
  console.log(`\n${text}\n\n(written to .e2e-out/wsl-probe.md)`)
})

async function defaultDistro(): Promise<string> {
  const r = await raw(['-l', '-q'])
  const name = parseDistroList(r.stdout)[0]
  if (!name) throw new Error('No WSL distro found (wsl.exe -l -q listed none). Install one, or set WSL_PROBE_DISTRO.')
  return name
}

/**
 * The prompt through ptyLaunch and node-pty, as missions start agents (on Windows node-pty takes a finished command
 * line, which wsl.exe parses again). The hex of the argument goes to a file in the distro, not the screen: ConPTY
 * redraws what it shows.
 */
async function throughPty(target: { kind: 'wsl'; distro: string }, prompt: string): Promise<boolean> {
  const file = '/tmp/sldev-wsl-probe/pty.hex'
  const env = { ...(process.env as Record<string, string>) }
  const script = 'printf %s "$1" | od -An -v -tx1 | tr -d " \\n" > "$0"'
  const l = ptyLaunch(target, { cols: 120, rows: 30, command: ['sh', '-c', script, file, prompt] }, env)
  const proc = ptySpawn(l.file, l.args, { name: 'xterm-256color', cols: 120, rows: 30, cwd: l.cwd, env })
  proc.onData(() => {})
  const code = await new Promise<number>((resolve) => proc.onExit(({ exitCode }) => resolve(exitCode)))
  if (code !== 0) return false
  const r = await exec(target, ['cat', file], undefined)
  return r.code === 0 && r.stdout.trim() === hex(prompt)
}
