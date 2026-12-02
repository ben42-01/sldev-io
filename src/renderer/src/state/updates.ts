import type { AppInfo, UpdateStatus } from '@shared/types'
import { downloadPlatform, installText, updateToast } from '@shared/updates'
import { toast } from '../components/Toast'
import { createStore } from './store'

export const updates = createStore<{ status: UpdateStatus | null; info: AppInfo | null }>({ status: null, info: null })

export const siteLink = (path: string): string => `${__SITE_URL__}${path}`

export async function initUpdates(): Promise<void> {
  window.api.update.onChanged((s) => {
    const before = updates.get().status
    updates.set({ status: s })
    const text = before?.state !== s.state || before?.version !== s.version ? updateToast(s) : null
    if (text) toast(text, 9000)
  })
  const [status, info] = await Promise.all([window.api.update.status(), window.api.app.info()])
  updates.set({ status, info })
}

export async function checkForUpdates(): Promise<void> {
  updates.set({ status: await window.api.update.check() })
}

/** Installs that can't update themselves (unsigned macOS, see installText): send the user to the new file. */
export function downloadUpdate(): void {
  const { status, info } = updates.get()
  void window.api.shell.openExternal(siteLink(`/download/${downloadPlatform(status?.install ?? 'mac', info?.arch ?? '')}`))
}

/** Plain-text block for support emails and bug reports. */
export function diagnostics(info: AppInfo, status: UpdateStatus | null): string {
  return [
    `${info.name} ${info.version} (${info.channel})`,
    `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}`,
    `${info.os} (${info.platform} ${info.arch})`,
    `Updates: ${status?.state ?? 'unknown'}${status?.version ? ` ${status.version}` : ''}${status?.error ? ` (${status.error})` : ''}` +
      (status ? ` · install: ${installText(status).label}${status.manual ? ', manual' : ''}` : ''),
    ...(info.stalls?.length ? ['Freezes this session:', ...info.stalls.map((s) => `  ${s}`)] : []),
    ...(info.errors?.length ? ['Errors this session:', ...info.errors.flatMap((e) => e.split('\n')).map((l) => `  ${l}`)] : []),
    ...(!info.stalls?.length && !info.errors?.length ? ['No errors or freezes noted this session.'] : [])
  ].join('\n')
}

/** Diagnostics as they are now: the info read at startup has none of this session's errors or freezes. */
export async function freshDiagnostics(): Promise<string> {
  const info = await window.api.app.info()
  updates.set({ info })
  return diagnostics(info, updates.get().status)
}

/** Uncaught errors and rejections in the window go to main's error log. */
export function watchWindowErrors(): void {
  window.addEventListener('error', (e) => window.api.app.logError('error', e.error instanceof Error ? (e.error.stack ?? e.error.message) : e.message))
  window.addEventListener('unhandledrejection', (e) => {
    const r: unknown = e.reason
    window.api.app.logError('unhandledrejection', r instanceof Error ? r.message : String(r))
  })
}

/** A new GitHub issue with a short template and the diagnostics filled in. */
export function feedbackUrl(info: AppInfo | null, status: UpdateStatus | null): string {
  const body = [
    '**What happened, or what would you like?**',
    '',
    '',
    '**Steps to reproduce (for a bug)**',
    '1. ',
    '',
    ...(info ? ['```text', diagnostics(info, status), '```'] : [])
  ].join('\n')
  return `${__SOURCE_URL__}/issues/new?${new URLSearchParams({ body })}`
}

export function reportBug(): void {
  void window.api.app.info().then(
    (info) => {
      updates.set({ info })
      void window.api.shell.openExternal(feedbackUrl(info, updates.get().status))
    },
    () => void window.api.shell.openExternal(feedbackUrl(updates.get().info, updates.get().status))
  )
}

/** sldev-io is free; GitHub Sponsors keeps it going. */
export function openSponsor(): void {
  void window.api.shell.openExternal(__SPONSOR_URL__)
}

export function openSource(): void {
  void window.api.shell.openExternal(__SOURCE_URL__)
}
