import { promises as fsp, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { StringDecoder } from 'string_decoder'
import type { McpRequest } from './mcp'

/**
 * The hook and MCP mailbox for agents in a container, which can't reach the loopback hook server (Decision 1 of the
 * docker spec). Each mission's relay appends its hook events to `<mission>.jsonl` in the project's mailbox folder
 * (`<main checkout>/.sldev/runs/hooks`, mounted in the container), and its MCP server writes `<mission>.<n>.req.json`
 * and waits for the `.res.json` written here. This reads only the bytes appended since the last poll (like usage.ts),
 * keeps an unfinished last line for the next one, and answers requests through the same handlers as the HTTP server.
 * Nothing listens on a network. No electron import.
 */

export interface MailboxDeps {
  /** a hook event as the HTTP relay posts it: the mission, the event name, the hook's stdin; `report` is the agent's last text, read by the relay where the transcript is */
  onHook: (mission: string, event: string, input: string, report?: string) => void
  onMcp: (r: McpRequest) => Promise<{ text?: string; error?: string }>
  /** the mission still exists: an unknown mission's files are removed once they're old */
  known: (mission: string) => boolean
}

interface Tail {
  /** the file read: one deleted and written again (the sweep removed it, then its mission resumed) is a new one */
  ino: number
  born: number
  offset: number
  decoder: StringDecoder
  partial: string
}

const EVENTS_FILE = /^([\w-]+)\.jsonl$/
const REQUEST = /^([\w-]+)\.[\w-]+\.req\.json$/
const MISSION_FILE = /^([\w-]+)(?:\.jsonl|\.brief\.md|\.[\w-]+\.(?:req\.json|res\.json|tmp|res\.tmp))$/
/** a line longer than this is dropped (the relay trims payloads far below it) */
const MAX_LINE = 2_000_000
const CHUNK = 1024 * 1024
/** an answer nobody picked up (the agent timed out or its container went away) */
const STALE_ANSWER_MS = 5 * 60_000
/** a deleted mission's files: kept this long, so a mission that starts before the store is saved keeps its events */
const ORPHAN_MS = 10 * 60_000

export class Mailbox {
  private dirs = new Map<string, Map<string, Tail>>()
  private answering = new Set<string>()
  private polling: Promise<void> | null = null
  private lastSweep = 0

  constructor(private deps: MailboxDeps) {}

  /**
   * Follow a mailbox folder. What its event files hold now is history (events from before the app started, already
   * seen or lost like the HTTP relay's while the app was closed): only what's appended from here on is read. A file
   * that appears later is read from its start. Synchronous, so a mission started right after can't slip in between.
   */
  watch(dir: string): void {
    if (this.dirs.has(dir)) return
    const tails = new Map<string, Tail>()
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      // not there yet: everything in it will be new
    }
    for (const name of names) {
      if (!EVENTS_FILE.test(name)) continue
      try {
        const st = statSync(join(dir, name))
        tails.set(name, { ino: st.ino, born: st.birthtimeMs, offset: st.size, decoder: new StringDecoder('utf8'), partial: '' })
      } catch {
        // gone again
      }
    }
    this.dirs.set(dir, tails)
  }

  watched(): string[] {
    return [...this.dirs.keys()]
  }

  /** One pass over every folder; a pass still running is joined, never run twice at once. */
  poll(now = Date.now()): Promise<void> {
    if (!this.polling) this.polling = this.pass(now).finally(() => (this.polling = null))
    return this.polling
  }

  private async pass(now: number): Promise<void> {
    const sweep = now - this.lastSweep > 60_000
    if (sweep) this.lastSweep = now
    for (const [dir, tails] of this.dirs) {
      const names = await fsp.readdir(dir).catch(() => [] as string[])
      for (const name of names) {
        if (EVENTS_FILE.test(name)) await this.readEvents(dir, name, tails)
        else if (REQUEST.test(name)) this.answer(dir, name)
      }
      if (sweep) await this.sweep(dir, names, tails, now)
    }
  }

  private async readEvents(dir: string, name: string, tails: Map<string, Tail>): Promise<void> {
    const file = join(dir, name)
    let fh: fsp.FileHandle | undefined
    try {
      fh = await fsp.open(file, 'r')
      const { size, ino, birthtimeMs: born } = await fh.stat()
      let t = tails.get(name)
      // a file that shrank or was made again (a reused inode has a new birth time) is read from its start
      if (!t || size < t.offset || ino !== t.ino || born !== t.born) tails.set(name, (t = { ino, born, offset: 0, decoder: new StringDecoder('utf8'), partial: '' }))
      if (size === t.offset) return
      const buf = Buffer.alloc(Math.min(CHUNK, size - t.offset))
      // up to the size seen now: what's appended meanwhile is the next poll's
      while (t.offset < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - t.offset), t.offset)
        if (!bytesRead) break
        t.offset += bytesRead
        const lines = (t.partial + t.decoder.write(buf.subarray(0, bytesRead))).split('\n')
        t.partial = lines.pop() ?? ''
        if (t.partial.length > MAX_LINE) t.partial = ''
        for (const line of lines) this.event(name, line)
      }
    } catch {
      // unreadable now; tried again next poll
    } finally {
      await fh?.close()
    }
  }

  private event(name: string, line: string): void {
    if (!line.trim() || line.length > MAX_LINE) return
    try {
      const { mission, event, input, report } = JSON.parse(line)
      // a line names the mission its file is for: another mission's id in it is ignored
      if (typeof mission !== 'string' || EVENTS_FILE.exec(name)?.[1] !== mission) return
      this.deps.onHook(mission, String(event), typeof input === 'string' ? input : '', typeof report === 'string' && report ? report : undefined)
    } catch {
      // a torn or foreign line
    }
  }

  /** Answer one request: taken (deleted) first so the next poll doesn't take it again, answered through a rename. */
  private answer(dir: string, name: string): void {
    const req = join(dir, name)
    if (this.answering.has(req)) return
    this.answering.add(req)
    const base = req.slice(0, -'.req.json'.length)
    void (async () => {
      try {
        const text = await fsp.readFile(req, 'utf8')
        await fsp.rm(req, { force: true })
        let reply: { text?: string; error?: string }
        try {
          const r = JSON.parse(text)
          reply = await this.deps.onMcp({ mission: String(r.mission ?? ''), tool: String(r.tool ?? ''), args: r.args && typeof r.args === 'object' ? r.args : {}, cwd: String(r.cwd ?? '') })
        } catch {
          reply = { error: 'Bad request' }
        }
        await fsp.writeFile(`${base}.res.tmp`, JSON.stringify(reply))
        await fsp.rename(`${base}.res.tmp`, `${base}.res.json`)
      } catch {
        // the request went away (the agent gave up) or the folder can't be written
      } finally {
        this.answering.delete(req)
      }
    })()
  }

  /** Remove a deleted mission's files (Decision 8: the folder doesn't grow for ever) and answers nobody took. */
  private async sweep(dir: string, names: string[], tails: Map<string, Tail>, now: number): Promise<void> {
    for (const name of names) {
      const m = MISSION_FILE.exec(name)
      if (!m) continue
      const file = join(dir, name)
      const st = await fsp.stat(file).catch(() => null)
      if (!st) continue
      const age = now - st.mtimeMs
      const orphan = age > ORPHAN_MS && !this.deps.known(m[1])
      const unclaimed = name.endsWith('.res.json') && age > STALE_ANSWER_MS
      if (!orphan && !unclaimed) continue
      await fsp.rm(file, { force: true })
      tails.delete(name)
    }
  }
}
