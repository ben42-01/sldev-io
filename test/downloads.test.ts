import { describe, expect, it } from 'vitest'
import type { AppInfo } from '@shared/types'
import { isPlatform, pickAsset } from '../website/api/download'
import { summarize } from '../website/api/stats'
import { detectPlatform, recommendedDownload } from '../website/src/lib/download'
import { diagnostics } from '@renderer/state/updates'

const asset = (name: string, downloads = 0) => ({ name, browser_download_url: `https://dl/${name}`, download_count: downloads })
const release = (version: string, names: string[], draft = false, downloads = 0) => ({
  tag_name: `v${version}`,
  draft,
  published_at: draft ? null : '2026-10-01T00:00:00Z',
  assets: names.map((n) => asset(`sldev-io-${version}${n}`, downloads))
})

describe('website /download/<platform>', () => {
  const releases = [
    release('0.1.0-beta.4', ['-arm64.dmg'], true),
    release('0.1.0-beta.3', ['-setup.exe', '-setup.exe.blockmap', '-arm64.dmg', '-x64.dmg', '-arm64-mac.zip', '_amd64.deb', '-x86_64.AppImage', '-latest-linux.yml']),
    release('0.1.0-beta.2', ['.Setup.exe', '-arm64.dmg', '.dmg', '_amd64.deb'])
  ]

  it('picks the installer for each platform from the newest published release', () => {
    expect(pickAsset(releases, 'windows')).toBe('https://dl/sldev-io-0.1.0-beta.3-setup.exe')
    expect(pickAsset(releases, 'mac')).toBe('https://dl/sldev-io-0.1.0-beta.3-arm64.dmg')
    expect(pickAsset(releases, 'mac-intel')).toBe('https://dl/sldev-io-0.1.0-beta.3-x64.dmg')
    expect(pickAsset(releases, 'linux')).toBe('https://dl/sldev-io-0.1.0-beta.3_amd64.deb')
    expect(pickAsset(releases, 'linux-appimage')).toBe('https://dl/sldev-io-0.1.0-beta.3-x86_64.AppImage')
  })

  it('understands the older file names and falls back to older releases', () => {
    const old = releases.slice(2)
    expect(pickAsset(old, 'mac-intel')).toBe('https://dl/sldev-io-0.1.0-beta.2.dmg')
    expect(pickAsset([release('1.0.0', ['-setup.exe']), ...old], 'linux')).toBe('https://dl/sldev-io-0.1.0-beta.2_amd64.deb')
    expect(pickAsset([], 'linux')).toBeNull()
  })

  it('accepts only known platforms', () => {
    expect(isPlatform('mac-intel')).toBe(true)
    expect(isPlatform('linux-appimage')).toBe(true)
    expect(isPlatform('toString')).toBe(false)
    expect(isPlatform(null)).toBe(false)
  })

  it('detects the platform from the user agent', () => {
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows')
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac')
    expect(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux')
    // Linux visitors get the AppImage, which updates itself without a password
    expect(recommendedDownload('linux')).toBe('linux-appimage')
    expect(recommendedDownload('mac')).toBe('mac')
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14)')).toBeNull()
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBeNull()
  })
})

describe('website /api/stats', () => {
  it('counts installer downloads per platform and release, skipping drafts and update files', () => {
    const stats = summarize([
      release('0.2.0', ['-setup.exe'], true, 99),
      release('0.1.0', ['-setup.exe', '-setup.exe.blockmap', '-arm64.dmg', '-x64.dmg', '-arm64-mac.zip', '_amd64.deb', '-x86_64.AppImage', '-latest-linux.yml'], false, 10),
      release('0.1.0-beta.2', ['.Setup.exe', '_amd64.deb'], false, 3)
    ])
    expect(stats.platforms).toEqual({ windows: 13, mac: 20, linux: 23 })
    expect(stats.total).toBe(56)
    expect(stats.releases).toEqual([
      { version: '0.1.0', publishedAt: '2026-10-01T00:00:00Z', downloads: 50 },
      { version: '0.1.0-beta.2', publishedAt: '2026-10-01T00:00:00Z', downloads: 6 }
    ])
  })
})

describe('About diagnostics', () => {
  it('summarises versions and update state for support', () => {
    const info: AppInfo = { name: 'sldev-io', version: '0.1.0-beta.3', channel: 'beta', electron: '45.0.0', chrome: '156', node: '24', platform: 'linux', arch: 'x64', os: 'Linux 6.8' }
    expect(diagnostics(info, { state: 'error', version: null, percent: null, manual: false, install: 'deb', error: 'offline', checkedAt: null })).toBe(
      'sldev-io 0.1.0-beta.3 (beta)\nElectron 45.0.0 · Chromium 156 · Node 24\nLinux 6.8 (linux x64)\nUpdates: error (offline) · install: Debian package (.deb)\nNo errors or freezes noted this session.'
    )
  })
  it('lists this session’s errors under the versions', () => {
    const info: AppInfo = { name: 'sldev-io', version: '1.0.5', channel: 'stable', electron: '45', chrome: '156', node: '24', platform: 'linux', arch: 'x64', os: 'Linux', errors: ['t ipc git:prWorktree: boom\n    more'] }
    expect(diagnostics(info, null).split('\n').slice(-3)).toEqual(['Errors this session:', '  t ipc git:prWorktree: boom', '      more'])
  })
})
