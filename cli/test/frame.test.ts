import { describe, expect, it } from 'vitest'
import { applySgr, Screen } from '../src/frame'
import { createTerm, type Term } from '../src/screen'

const COLS = 40
const ROWS = 12
const at = (x: number, y: number): string => `\x1b[${y + 1};${x + 1}H`

const write = (t: Term, s: string): Promise<void> => new Promise((r) => t.write(s, r))

/** every cell of a screen: its text, colours and attributes, so two screens can be compared exactly */
function cells(t: Term): string[] {
  const b = t.buffer.active
  const cell = b.getNullCell()
  const rows: string[] = []
  for (let y = 0; y < t.rows; y++) {
    const line = b.getLine(y)!
    let row = ''
    for (let x = 0; x < t.cols; x++) {
      const c = line.getCell(x, cell)!
      row += `${c.getChars() || (c.getWidth() ? ' ' : '')}|${c.getFgColorMode()}:${c.getFgColor()}/${c.getBgColorMode()}:${c.getBgColor()}/${c.isBold()}${c.isDim()}${c.isUnderline()}${c.isInverse()} `
    }
    rows.push(row)
  }
  return rows
}

/** frames drawn one after the other through Screen, against the last of them drawn alone on a fresh terminal */
async function check(frames: Array<{ s: string; over?: boolean }>): Promise<string[]> {
  const screen = new Screen(COLS, ROWS)
  const diffed = createTerm(COLS, ROWS)
  const written: string[] = []
  for (const f of frames) {
    const out = screen.frame(f.s, f.over)
    written.push(out)
    await write(diffed, out)
  }
  // the reference: everything drawn in full, as the TUI used to, on a fresh terminal
  const full = createTerm(COLS, ROWS)
  for (const f of frames) await write(full, (f.over ? '' : '\x1b[0m\x1b[2J') + f.s + '\x1b[0m')
  expect(cells(diffed)).toEqual(cells(full))
  return written
}

/** a screen-filling frame like the TUI's: a sidebar, a pane of numbered lines from `first`, a status line */
function tuiFrame(first: number, extra = ''): string {
  let s = ''
  for (let y = 0; y < ROWS - 1; y++) s += at(0, y) + '\x1b[48;2;17;17;17;38;5;245m' + 'sidebar '.padEnd(10) + '\x1b[0m\x1b[48;2;10;10;10m' + `line ${first + y}`.padEnd(COLS - 10) + '\x1b[0m'
  return s + at(0, ROWS - 1) + '\x1b[1;32m' + 'status'.padEnd(COLS) + '\x1b[0m' + extra
}

describe('the TUI screen', () => {
  it('writes nothing when a frame is the same as the last', async () => {
    const out = await check([{ s: tuiFrame(1) }, { s: tuiFrame(1) }])
    expect(out[0]).not.toBe('')
    expect(out[1]).toBe('')
  })

  it('writes only the rows that changed when a pane scrolls, a fraction of a full frame', async () => {
    const out = await check([{ s: tuiFrame(1) }, { s: tuiFrame(2) }])
    expect(out[1].length).toBeLessThan(out[0].length * 0.6)
    expect(out[1]).not.toContain('sidebar')
    expect(out[1]).not.toContain('status')
  })

  it('redraws one cell for a spinner drawn over the last frame', async () => {
    const spin = (ch: string): string => at(2, 0) + '\x1b[48;2;17;17;17;32m' + ch + '\x1b[0m'
    const out = await check([{ s: tuiFrame(1) }, { s: spin('⠋'), over: true }, { s: spin('⠙'), over: true }])
    expect(out[2]).toBe(`${at(2, 0)}\x1b[0;32;48:2:17:17:17m⠙\x1b[0m`.replace(/:/g, ';'))
  })

  it('writes a popup over a pane once, with its final cells, never the pane under it first', async () => {
    const popup = (sel: number): string => [0, 1, 2].map((i) => at(14, 3 + i) + (i === sel ? '\x1b[1;48;5;238m' : '\x1b[48;5;235m') + ` option ${i} `.padEnd(14) + '\x1b[0m').join('')
    const out = await check([{ s: tuiFrame(1, popup(0)) }, { s: tuiFrame(1, popup(1)) }])
    // moving the selection rewrites the two rows that changed, and no pane text under the popup
    expect(out[1]).not.toMatch(/line \d/)
    expect(out[1]).toContain('option 0')
    expect(out[1]).toContain('option 1')
    expect(out[1]).not.toContain('option 2')
  })

  it('keeps wide characters and combining marks right when they come and go', async () => {
    await check([
      { s: at(0, 0) + 'ab界cd' + at(0, 1) + 'é and e\u0301' },
      { s: at(0, 0) + 'a界bcd' + at(1, 1) + 'x' },
      { s: at(0, 0) + 'abcdef' + at(3, 0) + '界' }
    ])
  })

  it('puts what follows an emoji by position, so a terminal that draws it narrow keeps the rest of the row in place', async () => {
    const screen = new Screen(COLS, ROWS)
    // the test terminal draws 😀 one column wide; the TUI lays it out as two, as most terminals do
    const t = createTerm(COLS, ROWS)
    await write(t, screen.frame(at(0, 0) + 'old text here' + at(20, 0) + '│'))
    await write(t, screen.frame(at(0, 0) + 'a😀b' + at(20, 0) + '│'))
    const line = t.buffer.active.getLine(0)!.translateToString()
    expect([...line].indexOf('b')).toBe(3)
    expect([...line].indexOf('│')).toBe(20)
    expect(line).not.toContain('old')
  })

  it('writes everything again after a reset, as after a resize', async () => {
    const screen = new Screen(COLS, ROWS)
    screen.frame(tuiFrame(1))
    screen.reset(COLS, ROWS)
    expect(screen.frame(tuiFrame(1))).toContain('sidebar')
  })

  it.each([7, 42, 1234, 99991])('agrees with a terminal over many random frames (seed %i)', async (start) => {
    let seed = start
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n)
    const styles = ['0', '1', '2;33', '38;5;200', '48;2;20;30;40', '7', '0;4', '22', '39;49', '1;38;2;1;2;3;48;5;17']
    // (no emoji here: the test terminal measures them narrow, the TUI wide; that case has its own test)
    const words = ['hello', 'wide 界界', '⠋', 'é', ' ', '─────', 'x界']
    const frames = Array.from({ length: 60 }, () => {
      let s = ''
      // inside the row, as the TUI's strings are (each cut to its width); a terminal wraps what goes past the edge
      for (let k = 0; k < 25; k++) s += at(rnd(COLS - 10), rnd(ROWS)) + `\x1b[${styles[rnd(styles.length)]}m` + words[rnd(words.length)]
      return { s, over: rnd(3) === 0 }
    })
    await check(frames)
  })
})

describe('SGR as one pen', () => {
  it('folds a sequence into a canonical pen that starts from a reset', () => {
    expect(applySgr('0', '1;32')).toBe('0;1;32')
    expect(applySgr('0;1;32', '22;39')).toBe('0')
    expect(applySgr('0;32', '38;2;1;2;3')).toBe('0;38:2:1:2:3')
    expect(applySgr('0;1;38:2:1:2:3', '48;5;17')).toBe('0;1;38:2:1:2:3;48:5:17')
    expect(applySgr('0;1;4', '')).toBe('0')
  })
})
