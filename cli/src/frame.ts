import { isWide } from './render'

/**
 * The TUI's screen as cells, so each frame writes only what changed since the last one.
 *
 * A frame is still drawn as one string of cursor moves, colours and text (the chrome, the panes, popups on top),
 * but it is laid onto a grid of cells first and compared with what the terminal already shows. Writing the whole
 * screen 30 times a second while an agent prints, with popups drawn over panes, made Windows terminals flicker:
 * they show part of a big write before the rest arrives (ConPTY doesn't keep synchronized output), so the panes
 * under a popup, or a row half redrawn, showed through. Now every cell is written once, with its final content.
 */

/** A cell: its text (a character, maybe with combining marks; '' for the right half of a wide one) and its SGR. */
interface Cell {
  ch: string
  st: string
}

const BLANK = '0'
/** a combining mark, a joiner or a variation selector: part of the character before it */
const JOINS = /^[\p{M}\u200d\ufe0e\ufe0f]$/u
/** cursor moves, SGR and private modes; an OSC; or text up to the next escape */
const TOKEN = /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.|[^\x1b]+/g

/** The pen after an SGR sequence, as one canonical string (it starts with 0, so it never depends on the last one). */
export function applySgr(pen: string, params: string): string {
  const attrs = new Set<string>()
  let fg = ''
  let bg = ''
  for (const p of pen.split(';').slice(1)) {
    if (/^(38|39|3\d|9\d)\b/.test(p)) fg = p
    else if (/^(48|49|4\d|10\d)\b/.test(p)) bg = p
    else if (p) attrs.add(p)
  }
  const n = params === '' ? ['0'] : params.split(';')
  for (let i = 0; i < n.length; i++) {
    const v = Number(n[i] || '0')
    if (v === 38 || v === 48 || v === 58) {
      const len = n[i + 1] === '5' ? 2 : n[i + 1] === '2' ? 4 : 0
      const color = n.slice(i, i + 1 + len).join(':')
      i += len
      if (v === 38) fg = color
      else if (v === 48) bg = color
    } else if (v === 0) {
      attrs.clear()
      fg = ''
      bg = ''
    } else if (v === 39) fg = ''
    else if (v === 49) bg = ''
    else if ((v >= 30 && v <= 37) || (v >= 90 && v <= 97)) fg = String(v)
    else if ((v >= 40 && v <= 47) || (v >= 100 && v <= 107)) bg = String(v)
    else if (v === 22) (attrs.delete('1'), attrs.delete('2'))
    else if (v >= 23 && v <= 29) attrs.delete(String(v - 20))
    else if (v >= 1 && v <= 9) attrs.add(String(v))
  }
  return [BLANK, ...[...attrs].sort(), fg, bg].filter(Boolean).join(';')
}

const sgrOut = (pen: string): string => `\x1b[${pen.replace(/:/g, ';')}m`

export class Screen {
  private grid: Cell[][] = []
  /** what the terminal shows now; null when unknown (first frame, a resize), so the next frame writes every cell */
  private shown: Cell[][] | null = null

  constructor(
    private cols: number,
    private rows: number
  ) {
    this.grid = this.blank()
  }

  /** The terminal changed size or was cleared: start over and write everything next time. */
  reset(cols = this.cols, rows = this.rows): void {
    this.cols = Math.max(1, cols)
    this.rows = Math.max(1, rows)
    this.grid = this.blank()
    this.shown = null
  }

  /**
   * Lays `s` onto the screen and returns what to write for the cells that changed ('' when none did).
   * `over`: draw on top of the last frame (the spinner redraws only the chrome), else on a blank screen.
   */
  frame(s: string, over = false): string {
    if (!over) this.grid = this.blank()
    this.lay(s)
    const out = this.diff()
    this.shown = this.grid.map((row) => row.slice())
    return out
  }

  private blank(): Cell[][] {
    return Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => ({ ch: ' ', st: BLANK })))
  }

  private lay(s: string): void {
    let x = 0
    let y = 0
    let pen = BLANK
    let last: Cell | null = null
    for (const m of s.matchAll(TOKEN)) {
      const tok = m[0]
      if (tok[0] !== '\x1b') {
        for (const ch of tok) {
          if (JOINS.test(ch)) {
            if (last) last.ch += ch
            continue
          }
          const code = ch.codePointAt(0) ?? 0
          if (code < 0x20 || code === 0x7f) {
            last = null
            continue
          }
          const w = isWide(ch) ? 2 : 1
          // past the right edge nothing is drawn: a frame never relies on wrapping
          if (x + w > this.cols || y >= this.rows) {
            x += w
            last = null
            continue
          }
          const row = this.grid[y]
          // a wide character half covered is gone from both its cells
          if (row[x].ch === '' && x > 0) row[x - 1] = { ch: ' ', st: pen }
          if (w === 1 && x + 1 < this.cols && row[x + 1].ch === '' && isWide(row[x].ch)) row[x + 1] = { ch: ' ', st: pen }
          last = row[x] = { ch, st: pen }
          if (w === 2) {
            if (x + 2 < this.cols && row[x + 2].ch === '') row[x + 2] = { ch: ' ', st: pen }
            row[x + 1] = { ch: '', st: pen }
          }
          x += w
        }
        continue
      }
      last = null
      if (m[2] === 'H') {
        const [r, c] = (m[1] || '').split(';')
        y = Math.max(0, (Number(r) || 1) - 1)
        x = Math.max(0, (Number(c) || 1) - 1)
      } else if (m[2] === 'm' && !m[1].startsWith('?')) pen = applySgr(pen, m[1])
      // anything else (modes, OSC) doesn't draw
    }
  }

  private diff(): string {
    let out = ''
    let pen: string | null = null
    for (let y = 0; y < this.rows; y++) {
      const next = this.grid[y]
      const was = this.shown?.[y]
      if (was && same(was, next)) continue
      const runs: Array<[number, number]> = []
      if (!was) runs.push([0, this.cols])
      else {
        for (let x = 0; x < this.cols; x++) {
          if (eq(was[x], next[x])) continue
          let end = x + 1
          // short gaps of unchanged cells are cheaper to write again than to jump over
          for (let k = end; k < this.cols; k++) {
            if (!eq(was[k], next[k])) end = k + 1
            else if (k - end >= 6) break
          }
          // a run never starts on the right half of a wide character, or ends on its left half
          runs.push([x > 0 && next[x].ch === '' ? x - 1 : x, end < this.cols && next[end].ch === '' ? end + 1 : end])
          x = end
        }
      }
      for (const [from, to] of runs) {
        out += `\x1b[${y + 1};${from + 1}H`
        for (let x = from; x < to; x++) {
          const c = next[x]
          if (c.ch === '') continue
          if (c.st !== pen) {
            out += sgrOut(c.st)
            pen = c.st
          }
          if (x + 1 < this.cols && next[x + 1].ch === '') {
            // terminals don't all agree on how wide an emoji is: blank both columns first, and put the cursor
            // after it by position, so one that draws it narrow leaves no stale cell and doesn't shift the rest
            out += `  \x1b[${y + 1};${x + 1}H${c.ch}\x1b[${y + 1};${x + 3}H`
          } else out += c.ch
        }
      }
    }
    return out ? out + '\x1b[0m' : ''
  }
}

const eq = (a: Cell, b: Cell): boolean => a.ch === b.ch && a.st === b.st

function same(a: Cell[], b: Cell[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!eq(a[i], b[i])) return false
  return true
}
