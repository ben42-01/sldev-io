import { useEffect, useState } from 'react'
import { PHONE_EVENTS, PHONE_LEVELS, phoneSettings, validTime, eventOn, type PhoneChannel, type PhoneSettings } from '@shared/phone'
import type { PhoneStatus } from '@shared/types'
import { useStore } from '../state/store'
import { updateSettings, workspace } from '../state/workspace'
import { DocsLink } from './DocsLink'

const CHANNELS: { id: PhoneChannel; name: string; field: string; placeholder: string; hint: string }[] = [
  {
    id: 'telegram',
    name: 'Telegram',
    field: 'Bot token',
    placeholder: '123456789:AAH…',
    hint: 'Create a bot with @BotFather in Telegram (/newbot) and paste the token it gives you. It is your own bot: nobody else is in between.'
  },
  {
    id: 'ntfy',
    name: 'ntfy',
    field: 'Topic',
    placeholder: 'a-long-random-topic, or https://ntfy.example.com/topic',
    hint: 'Alerts only (no buttons). Subscribe to the same topic in the ntfy app; anyone who knows a topic on ntfy.sh can read it, so make it long and random.'
  },
  {
    id: 'webhook',
    name: 'Webhook',
    field: 'URL',
    placeholder: 'https://discord.com/api/webhooks/…',
    hint: 'Alerts only. Sends JSON with content (Discord), text (Slack), event, title and mission.'
  }
]

/** Settings → Phone: alerts to Telegram, ntfy or a webhook, and commands from a paired Telegram chat. */
export function PhoneSettingsSection(): React.JSX.Element {
  // select the stored object itself: a selector that builds a new one each time re-renders forever
  const s = phoneSettings(useStore(workspace, (w) => w.phone))
  const [status, setStatus] = useState<PhoneStatus | null>(null)
  const set = (patch: Partial<PhoneSettings>): void => updateSettings({ phone: { ...s, ...patch } })

  useEffect(() => {
    let live = true
    const load = (): void => void window.api.phone.status().then((st) => live && setStatus(st))
    load()
    // pairing happens in Telegram: notice it without a reload
    const t = setInterval(load, 3000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])

  return (
    <>
      <p className="field-hint">
        Get mission alerts on your phone, and with Telegram answer agents from it. Every connection starts from this app and goes out: nothing
        listens on a port. Alerts carry a mission's title, its agent and a few lines of its screen, with anything that looks like a key masked;
        never diffs or files.
      </p>
      <div className="phone-row">
        <DocsLink page="phone" section="telegram" label="How to set it up" />
        <DocsLink page="phone" section="levels" label="Commands" />
        <DocsLink page="phone" section="trouble" label="Nothing arrives?" />
      </div>
      {CHANNELS.map((c) => (
        <Channel key={c.id} c={c} on={s[c.id]} status={status} onToggle={(on) => set({ [c.id]: on })} onStatus={setStatus} />
      ))}

      <div className="field">
        <span>Send</span>
        <div className="phone-events">
          {PHONE_EVENTS.map((e) => (
            <label key={e.kind} className="check">
              <input type="checkbox" checked={eventOn(s, e.kind)} onChange={(ev) => set({ events: { ...s.events, [e.kind]: ev.target.checked } })} />
              <span>{e.label}</span>
            </label>
          ))}
        </div>
      </div>

      <label className="field">
        <span>Only when I've been away for</span>
        <select value={s.awayMinutes} onChange={(e) => set({ awayMinutes: Number(e.target.value) })}>
          {[0, 1, 2, 5, 10, 30].map((m) => (
            <option key={m} value={m}>
              {m === 0 ? 'Right away (window in the background)' : `${m} minute${m === 1 ? '' : 's'}`}
            </option>
          ))}
        </select>
        <span className="field-hint">Nothing goes to the phone while this window is in front. An alert that's no longer true by then (you answered at the desk) is dropped.</span>
      </label>

      <QuietHours quiet={s.quiet} onChange={(quiet) => set({ quiet })} />

      <div className="field">
        <span>What the paired Telegram chat may do</span>
        <div className="phone-levels" role="radiogroup" aria-label="Phone control level">
          {PHONE_LEVELS.map((l) => (
            <label key={l.value} className="check">
              <input type="radio" name="phone-level" checked={s.level === l.value} onChange={() => set({ level: l.value })} />
              <span>
                <b>{l.label}</b>: {l.hint}
              </span>
            </label>
          ))}
        </div>
        <span className="field-hint">
          Whatever the level, nothing is pushed, merged or deleted from a phone, no shell command runs, and settings can't be changed. Approve is sent
          only while the agent still shows the question you were alerted about.
        </span>
      </div>
      <label className="check">
        <input type="checkbox" checked={s.unattended} disabled={s.level !== 'operate'} onChange={(e) => set({ unattended: e.target.checked })} />
        <span>
          <b>Work without permission prompts</b> (needs Operate): start factory runs, approve their stages, draft specs, and start cards that run a
          recipe or a Lead. These agents don't ask before running a command, so leave it off unless you trust your phone with that.
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={s.paused} onChange={(e) => set({ paused: e.target.checked })} />
        <span>Pause phone control: refuse every command (alerts still arrive). Also in the command palette.</span>
      </label>
    </>
  )
}

function Channel({
  c,
  on,
  status,
  onToggle,
  onStatus
}: {
  c: (typeof CHANNELS)[number]
  on: boolean
  status: PhoneStatus | null
  onToggle: (on: boolean) => void
  onStatus: (s: PhoneStatus) => void
}): React.JSX.Element {
  const [value, setValue] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const saved = status?.[c.id].set ?? false
  const tg = status?.telegram

  const run = async (what: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      await what()
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') })
    } finally {
      setBusy(false)
    }
  }
  const save = (v: string | null): Promise<void> =>
    run(async () => {
      onStatus(await window.api.phone.setSecret(c.id, v))
      setValue('')
      setCode(null)
      setNote({ ok: true, text: v ? 'Saved in the vault.' : 'Removed.' })
    })
  const test = (): Promise<void> =>
    run(async () => {
      const err = await window.api.phone.test(c.id)
      setNote(err ? { ok: false, text: err } : { ok: true, text: 'Sent. Check your phone.' })
    })

  return (
    <div className="phone-channel">
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} />
        <span>
          <b>{c.name}</b>
          {saved ? '' : ' (not set up)'}
        </span>
      </label>
      {on && (
        <div className="phone-channel-body">
          <label className="field">
            <span>{c.field}</span>
            <div className="phone-secret">
              <input
                className="mono"
                type={c.id === 'telegram' ? 'password' : 'text'}
                value={value}
                autoComplete="off"
                spellCheck={false}
                placeholder={saved ? 'Saved. Paste a new one to replace it' : c.placeholder}
                onChange={(e) => setValue(e.target.value)}
              />
              <button type="button" className="btn sm" disabled={busy || !value.trim()} onClick={() => void save(value)}>
                Save
              </button>
              {saved && (
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void save(null)}>
                  Remove
                </button>
              )}
            </div>
            <span className="field-hint">{c.hint} Kept encrypted in the vault; it can't be shown again here.</span>
          </label>

          {c.id === 'telegram' && saved && tg && (
            <div className="field">
              <span>Chat</span>
              {tg.paired ? (
                <div className="phone-row">
                  <span>
                    Paired with <b>{tg.paired}</b>
                    {tg.bot ? ` through ${tg.bot}` : ''}
                  </span>
                  <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void run(async () => onStatus(await window.api.phone.unpair()))}>
                    Unpair
                  </button>
                </div>
              ) : code ? (
                <div className="phone-row">
                  <span>
                    Send <code className="mono selectable">/pair {code}</code> to {tg.bot ?? 'your bot'} in Telegram within 10 minutes.
                  </span>
                </div>
              ) : (
                <div className="phone-row">
                  <button type="button" className="btn sm" disabled={busy || !tg.polling} onClick={() => void run(async () => setCode(await window.api.phone.pairCode()))}>
                    Pair a chat
                  </button>
                  <span className="field-hint">Only the chat you pair is ever answered.</span>
                </div>
              )}
              {tg.error && <span className="field-hint bad">Telegram: {tg.error}</span>}
              <span className="field-hint">Telegram bot messages aren't end-to-end encrypted: Telegram can read what the bot sends.</span>
            </div>
          )}

          <div className="phone-row">
            <button type="button" className="btn sm" disabled={busy || !saved || (c.id === 'telegram' && !tg?.paired)} onClick={() => void test()}>
              Send a test
            </button>
            {note && <span className={`field-hint ${note.ok ? 'ok' : 'bad'}`}>{note.text}</span>}
          </div>
        </div>
      )}
    </div>
  )
}

function QuietHours({ quiet, onChange }: { quiet: PhoneSettings['quiet']; onChange: (q: PhoneSettings['quiet']) => void }): React.JSX.Element {
  const [from, setFrom] = useState(quiet?.from ?? '22:00')
  const [to, setTo] = useState(quiet?.to ?? '07:00')
  const apply = (f: string, t: string): void => {
    if (quiet && validTime(f) && validTime(t)) onChange({ from: f, to: t })
  }
  return (
    <div className="field">
      <label className="check">
        <input type="checkbox" checked={!!quiet} onChange={(e) => onChange(e.target.checked ? { from, to } : null)} />
        <span>Quiet hours</span>
      </label>
      {quiet && (
        <div className="phone-row">
          <input type="time" value={from} aria-label="Quiet from" onChange={(e) => (setFrom(e.target.value), apply(e.target.value, to))} />
          <span>to</span>
          <input type="time" value={to} aria-label="Quiet until" onChange={(e) => (setTo(e.target.value), apply(from, e.target.value))} />
        </div>
      )}
      <span className="field-hint">Alerts in quiet hours are held and sent as one summary when they end.</span>
    </div>
  )
}
