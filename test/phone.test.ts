import { describe, expect, it } from 'vitest'
import { findAgent } from '../src/shared/agents'
import { defaultBoardSettings, type BoardItem } from '../src/shared/board'
import { type FactoryRun, parseRecipe } from '../src/shared/factory'
import { buildRecap } from '../src/shared/recap'
import type { Mission } from '../src/shared/types'
import {
  allows,
  cardLine,
  cardText,
  COMMANDS,
  DEFAULT_PHONE,
  eventOn,
  findAnswer,
  fingerprint,
  helpText,
  inQuiet,
  maskSecrets,
  menuCommands,
  missionText,
  pairCodeFrom,
  parseCommand,
  phoneCards,
  phoneSettings,
  plainText,
  quietSummary,
  recapRange,
  recapText,
  REQUEST_LEVEL,
  resolveRef,
  runsText,
  runsUnattended,
  screenLines,
  stagesLine,
  stillWaits,
  telegramText,
  waitingStages,
  YES_NO
} from '../src/shared/phone'

describe('phone: what leaves the machine', () => {
  it('masks things that look like keys and tokens', () => {
    expect(maskSecrets('export OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx')).not.toContain('abcdefghijklmnop')
    expect(maskSecrets('token ghp_0123456789abcdefghijABCDEFGHIJ')).toBe('token ••••')
    expect(maskSecrets('Authorization: Bearer abc.def.ghi-123456')).toBe('Authorization: Bearer ••••')
    expect(maskSecrets('password=hunter22')).toBe('password=••••')
    expect(maskSecrets('bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0')).toBe('bot ••••')
    expect(maskSecrets('AKIAIOSFODNN7EXAMPLE in the env')).toBe('•••• in the env')
  })

  it('keeps ordinary lines, paths and short words readable', () => {
    const path = '/home/me/develop/sldev-io/src/renderer/src/state/missions-and-more-things.ts'
    expect(maskSecrets(`edited ${path}`)).toBe(`edited ${path}`)
    expect(maskSecrets('$ npm test -- --run')).toBe('$ npm test -- --run')
  })

  it('takes the last non-empty lines of a screen, without escape codes, cut and masked', () => {
    const tail = `a\n\x1b[32mgreen\x1b[0m\n\n${'word '.repeat(40)}\nkey: sk-aaaaaaaaaaaaaaaaaaaaaaaa\n   \n`
    const lines = screenLines(tail, 3)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('green')
    expect(lines[1]).toHaveLength(160)
    expect(lines[2]).toBe('key: ••••')
  })

  it('escapes HTML for Telegram and puts the screen in a code block', () => {
    const t = telegramText({ kind: 'needs-you', title: 'Fix <b> & co', body: 'Run `rm -rf build`?', screen: ['$ a < b'] })
    expect(t).toContain('<b>Fix &lt;b&gt; &amp; co</b>')
    expect(t).toContain('<pre>$ a &lt; b</pre>')
    expect(plainText({ kind: 'finished', title: 't', body: 'done', screen: ['l1'] })).toBe('done\n\nl1')
  })
})

describe('phone: answering a prompt from afar', () => {
  const claude = findAgent('claude').answers ?? []
  const dialog = ['Bash command', '  npm install stripe', 'Do you want to proceed?', '❯ 1. Yes', '  2. Yes, and don\'t ask again for npm install', '  3. No, and tell Claude what to do differently (esc)']

  it("answers Claude's dialog only while Yes is the highlighted option", () => {
    expect(findAnswer(dialog, claude)?.approve).toBe('\r')
    const moved = dialog.map((l) => l.replace('❯ 1. Yes', '  1. Yes').replace('  3. No', '❯ 3. No'))
    expect(findAnswer(moved, claude)).toBeUndefined()
  })

  it('answers any agent\'s [y/N] question, and nothing else', () => {
    expect(findAnswer(['Allow command `rm -rf build`? [y/N]'], [])).toBe(YES_NO)
    expect(findAnswer(['Would you like to run the following command?', '> 1. Yes, proceed'], [])).toBeUndefined()
    // only near the bottom: an old question far up the screen doesn't count
    expect(findAnswer(['Overwrite? [y/N] y', ...Array(10).fill('working…')], [])).toBeUndefined()
  })

  it('tells prompts apart by their words, not by ticking numbers', () => {
    expect(fingerprint([...dialog, 'tokens: 1200'])).toBe(fingerprint([...dialog, 'tokens: 1350']))
    expect(fingerprint(dialog)).not.toBe(fingerprint(dialog.map((l) => l.replace('stripe', 'left-pad'))))
  })
})

describe('phone: settings and quiet hours', () => {
  it('fills in fields an older settings file lacks', () => {
    expect(phoneSettings(undefined)).toEqual(DEFAULT_PHONE)
    expect(phoneSettings({ telegram: true }).level).toBe('notify')
  })

  it('has each event on or off by default until set', () => {
    expect(eventOn(DEFAULT_PHONE, 'needs-you')).toBe(true)
    expect(eventOn(DEFAULT_PHONE, 'automation')).toBe(false)
    expect(eventOn({ ...DEFAULT_PHONE, events: { 'needs-you': false } }, 'needs-you')).toBe(false)
  })

  it('knows quiet hours, also past midnight', () => {
    const at = (h: number, m = 0): Date => new Date(2026, 10, 28, h, m)
    const night = { from: '22:00', to: '07:00' }
    expect(inQuiet(at(23), night)).toBe(true)
    expect(inQuiet(at(6, 59), night)).toBe(true)
    expect(inQuiet(at(7), night)).toBe(false)
    expect(inQuiet(at(12), night)).toBe(false)
    expect(inQuiet(at(13), { from: '12:30', to: '14:00' })).toBe(true)
    expect(inQuiet(at(13), null)).toBe(false)
    expect(inQuiet(at(13), { from: 'noon', to: '14:00' })).toBe(false)
  })

  it('sums up what quiet hours held', () => {
    const s = quietSummary([
      { kind: 'finished', title: 'A finished', body: '' },
      { kind: 'needs-you', title: 'B needs you', body: '' }
    ])
    expect(s.title).toBe('While quiet hours were on: 2 alerts')
    expect(s.body).toBe('• A finished\n• B needs you')
    expect(s.kind).toBe('needs-you')
  })
})

describe('phone: commands', () => {
  it('reads commands, with a bot name and the rest of the text', () => {
    expect(parseCommand('/reply 2 run the tests\nthen lint')).toEqual({ cmd: 'reply', args: ['2', 'run', 'the', 'tests', 'then', 'lint'], rest: 'run the tests\nthen lint' })
    expect(parseCommand('/status@my_sldev_bot')?.cmd).toBe('status')
    expect(parseCommand('/followup 1 go')?.cmd).toBe('reply')
    expect(parseCommand('just text')).toBeNull()
  })

  it('lets each level do only its own commands and those below', () => {
    expect(allows('notify', COMMANDS.status.level)).toBe(true)
    expect(allows('notify', COMMANDS.reply.level)).toBe(false)
    expect(allows('respond', COMMANDS.reply.level)).toBe(true)
    expect(allows('respond', COMMANDS.launch.level)).toBe(false)
    expect(allows('operate', COMMANDS.stop.level)).toBe(true)
    expect(helpText('notify', false)).not.toContain('/reply')
    expect(helpText('operate', true)).toContain('(paused)')
  })

  it('has no command that pushes, merges, deletes or runs a shell', () => {
    expect(Object.keys(COMMANDS).sort()).toEqual(['board', 'continue', 'launch', 'missions', 'new', 'recap', 'reply', 'run', 'runs', 'saved', 'screen', 'show', 'spec', 'status', 'stop'])
  })

  it('finds a mission by list number or id prefix, never a guess', () => {
    const all = ['m-abc123', 'm-abd999', 'm-xyz']
    expect(resolveRef('2', ['m-xyz', 'm-abc123'], all)).toBe('m-abc123')
    expect(resolveRef('3', ['m-xyz'], all)).toBeNull()
    expect(resolveRef('m-abc1', [], all)).toBe('m-abc123')
    expect(resolveRef('m-ab', [], all)).toBeNull()
    expect(resolveRef('m-a', [], all)).toBeNull()
  })

  it('makes six-digit pairing codes', () => {
    expect(pairCodeFrom(42)).toBe('000042')
    expect(pairCodeFrom(1_234_567)).toBe('234567')
  })
})

describe('phone: what /show, /recap and /runs say', () => {
  const now = new Date(2026, 11, 24, 15).getTime()
  const mission = (o: Partial<Mission>): Mission => ({ id: 'm-1', title: 'Fix login', prompt: '', root: '/home/me/shop', cwd: '/home/me/shop', options: { agent: 'claude' }, status: 'ended', createdAt: now, updatedAt: now, ...o })
  const name = (): string => 'Claude Code'

  it('tells one mission with counts, never file names', () => {
    const m = mission({ stats: { files: 2, insertions: 10, deletions: 3 }, report: '## Summary\nFixed the redirect. More detail.' })
    expect(missionText(m, 'Claude Code', 'ended')).toBe('Fix login\nended · Claude Code · shop\n2 files changed, +10 −3\n\nFixed the redirect.')
    // a terminal screen kept as the report isn't what the agent said
    expect(missionText({ ...m, reportFrom: 'terminal' }, 'Claude Code', 'ended')).not.toContain('redirect')
  })

  it('puts what is blocked first in a recap, and caps it', () => {
    const list = [mission({}), mission({ id: 'm-2', title: 'Add cart', status: 'needs-input' })]
    const text = recapText(buildRecap(list, now - 1000, now), 'today', name)
    expect(text.indexOf('Add cart')).toBeLessThan(text.indexOf('Fix login'))
    const many = Array.from({ length: 20 }, (_, i) => mission({ id: `m-${i}`, title: `T${i}` }))
    expect(recapText(buildRecap(many, now - 1000, now), 'today', name)).toContain('…and 5 more')
    expect(recapText(buildRecap([], now - 1000, now), 'week', name)).toBe('This week: no missions.')
  })

  it('knows the recap ranges, and guesses none', () => {
    expect([recapRange(undefined), recapRange('Week'), recapRange('month')]).toEqual(['today', 'week', null])
  })

  it('says how far a run is and what waits at the desk', () => {
    const run = (status: string, ship: string): FactoryRun =>
      ({ id: 'r', intent: 'Rate limits', root: '/x', status, updatedAt: now, recipe: { name: 'Feature', nodes: [{ id: 'build', agents: [] }, { id: 'ship', agents: [] }] }, nodes: { build: { status: 'done' }, ship: { status: ship } } }) as unknown as FactoryRun
    expect(runsText([run('running', 'approval')])).toBe('• Rate limits\n  Feature · 1 of 2 stages done · waits for you: ship')
    expect(runsText([run('paused', 'pending')])).toContain('paused')
    expect(runsText([run('done', 'done')])).toBe('No factory runs are going.')
  })

  it("offers in Telegram's menu only what the level allows, in a form Telegram takes", () => {
    const names = (l: 'notify' | 'operate'): string[] => menuCommands(l).map((c) => c.command)
    expect(names('notify')).toContain('recap')
    expect(names('notify')).not.toContain('new')
    expect(names('operate')).toContain('new')
    for (const c of menuCommands('operate')) {
      expect(c.command).toMatch(/^[a-z0-9_]{1,32}$/)
      expect(c.description.length).toBeLessThanOrEqual(256)
    }
  })
})

describe('phone: factory runs, the board and unattended work', () => {
  const recipe = parseRecipe(`name: Ship it
stages:
  - id: spec
    agent: claude
    prompt: Spec {intent}
    gate: approve
  - id: race
    agent: [claude, codex]
    prompt: Build {intent}
  - id: pr
    pr: { title: "{intent}" }
`).recipe!
  const run = (waits: string, o: Partial<FactoryRun> = {}): FactoryRun =>
    ({ id: 'r1', intent: 'Rate limits', root: '/x', status: 'running', updatedAt: 1, recipe, nodes: Object.fromEntries(recipe.nodes.map((n) => [n.id, { status: n.id === waits ? 'approval' : 'pending', attempts: 1, missionIds: [] }])), ...o }) as unknown as FactoryRun
  const card = (o: Partial<BoardItem>): BoardItem => ({ id: 'c1', root: '/x', key: 1, title: 'Add a page', body: 'With a form', column: 'proposed', labels: [], priority: 'normal', createdAt: 1, updatedAt: 1, order: 1, ...o })

  it('never lets a phone open a pull request or pick a bake-off winner', () => {
    expect(waitingStages([run('spec')])).toEqual([{ run: 'r1', node: 'spec', attempt: 1 }])
    expect(waitingStages([run('pr')])).toEqual([])
    expect(waitingStages([run('race')])).toEqual([])
    expect(runsText([run('pr')])).toContain('waits for you at the desk: pr')
    expect(stagesLine(recipe)).toBe('spec (waits for you) → race (waits for you) → pr (at the desk)')
  })

  it('approves only the try that was asked about, while its run is going', () => {
    const s = { run: 'r1', node: 'spec', attempt: 1 }
    expect(stillWaits([run('spec')], s)).toBe(true)
    expect(stillWaits([run('spec')], { ...s, attempt: 2 })).toBe(false)
    expect(stillWaits([run('spec', { status: 'paused' })], s)).toBe(false)
    expect(stillWaits([], s)).toBe(false)
  })

  it('knows which cards start work without permission prompts', () => {
    expect(runsUnattended(defaultBoardSettings('/x').work)).toBe(false)
    expect(runsUnattended({ type: 'recipe', recipe: 'Feature', intent: '' })).toBe(true)
    expect(runsUnattended({ type: 'mission', kind: 'lead', brief: '' })).toBe(true)
  })

  it('has that off until it is turned on, also for settings saved before it existed', () => {
    expect(DEFAULT_PHONE.unattended).toBe(false)
    expect(phoneSettings({ level: 'operate' }).unattended).toBe(false)
  })

  it('needs Operate for everything that starts or approves work', () => {
    for (const a of ['start', 'new', 'recipe', 'draft-run', 'draft-spec', 'approve-card', 'start-card', 'approve-stage', 'launch', 'stop'] as const) expect(REQUEST_LEVEL[a]).toBe('operate')
    expect(REQUEST_LEVEL.board).toBe('notify')
  })

  it("lists this project's cards, those to approve first", () => {
    const cards = [card({ id: 'a', key: 1, column: 'ready' }), card({ id: 'b', key: 2 }), card({ id: 'c', key: 3, column: 'done' }), card({ id: 'd', key: 4, root: '/other' })]
    expect(phoneCards(cards, '/x').map((c) => c.id)).toEqual(['b', 'a'])
    expect(cardLine(cards[0])).toBe('#1 Add a page · Agent ready')
    expect(cardText(card({ by: 'Claude Code', body: 'x'.repeat(5000) })).length).toBeLessThan(1700)
  })
})
