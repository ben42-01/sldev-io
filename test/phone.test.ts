import { describe, expect, it } from 'vitest'
import { findAgent } from '../src/shared/agents'
import {
  allows,
  COMMANDS,
  DEFAULT_PHONE,
  eventOn,
  findAnswer,
  fingerprint,
  helpText,
  inQuiet,
  maskSecrets,
  pairCodeFrom,
  parseCommand,
  phoneSettings,
  plainText,
  quietSummary,
  resolveRef,
  screenLines,
  telegramText,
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
    expect(Object.keys(COMMANDS).sort()).toEqual(['continue', 'launch', 'missions', 'reply', 'saved', 'screen', 'status', 'stop'])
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
