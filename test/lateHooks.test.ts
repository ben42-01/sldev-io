// A container's hooks come through a polled mailbox (src/main/mailbox.ts), so a print-mode mission's Stop can be read
// after its process exited. A late event keeps what it says but never brings an ended mission back to life: a Lead's
// worker left "waiting" made sldev_wait wait for ever (found by scripts/e2e/scenarios/docker-flows.cjs).
import { describe, expect, it, vi } from 'vitest'
import type { HookEvent } from '@shared/types'

describe('hook events read after the agent exited', () => {
  it('keep the report and session, never the status', async () => {
    vi.resetModules()
    vi.doMock('../src/renderer/src/state/workspace', () => ({ workspace: { get: () => ({ customAgents: [], cheapModels: {}, notifications: false }) } }))
    vi.doMock('../src/renderer/src/dock/dockApi', () => ({ closePanel: vi.fn(), focusPanel: vi.fn(), getDockApi: vi.fn(), openPanel: vi.fn(), openTerminal: vi.fn() }))
    vi.doMock('../src/renderer/src/lib/terminals', () => ({ onTerminalEvent: vi.fn(), restartTerminal: vi.fn(), stopTerminal: vi.fn(), terminalCursor: vi.fn(), terminalStatus: vi.fn(), terminalTail: vi.fn() }))
    vi.doMock('../src/renderer/src/lib/sound', () => ({ playChime: vi.fn() }))
    vi.doMock('../src/renderer/src/state/phone', () => ({ phoneMissionAlert: vi.fn() }))
    vi.doMock('../src/renderer/src/state/worktreeRemovals', () => ({ removeWorktree: vi.fn() }))
    vi.doMock('../src/renderer/src/state/profiles', () => ({ getProfile: vi.fn(), profilesFor: vi.fn(), roleFor: vi.fn() }))
    vi.doMock('../src/renderer/src/state/missionKinds', () => ({ allKinds: () => [], getKind: vi.fn() }))
    // notify() asks whether the window has focus
    vi.stubGlobal('document', { hasFocus: () => true })
    const api = window.api as unknown as Record<string, unknown>
    let fire: (e: HookEvent) => void = () => undefined
    const base = { prompt: 'p', root: '/w', cwd: '/w', options: { agent: 'claude' }, createdAt: 1, updatedAt: 1 }
    const stored = [
      { ...base, id: 'm-ended', title: 'Worker', status: 'ended' },
      { ...base, id: 'm-live', title: 'Live', status: 'working' }
    ]
    api.project = { target: vi.fn(async () => ({ kind: 'local' })), targetPaths: vi.fn() }
    api.agents = { installed: vi.fn(async () => ['claude']) }
    api.missions = { hookInfo: vi.fn(async () => null), lastReply: vi.fn(async () => null), onHook: vi.fn((cb: (e: HookEvent) => void) => (fire = cb)), onMcp: vi.fn() }
    api.usage = { tokens: vi.fn(async () => ({})) }
    api.store = { get: vi.fn(async () => ({ missions: stored })), set: vi.fn(async () => undefined) }
    const { getMission, loadMissions, update } = await import('../src/renderer/src/state/missions')
    await loadMissions()
    // loading ends what was live at the last close: make this one live again, as a running mission is
    update('m-live', { status: 'working' })

    fire({ mission: 'm-ended', type: 'stop', text: 'Noted the change in CHANGES.md.', sessionId: 'sess-9' } as HookEvent)
    fire({ mission: 'm-ended', type: 'tool', text: 'Edit' } as HookEvent)
    fire({ mission: 'm-ended', type: 'notification', text: 'Claude needs your permission' } as HookEvent)
    const ended = getMission('m-ended')
    expect(ended?.status).toBe('ended')
    expect(ended?.report).toBe('Noted the change in CHANGES.md.')
    expect(ended?.sessionId).toBe('sess-9')
    expect(ended?.notification).toBeUndefined()

    // a live mission still follows its hooks
    fire({ mission: 'm-live', type: 'stop', text: 'Done.' } as HookEvent)
    expect(getMission('m-live')?.status).toBe('waiting')
    fire({ mission: 'm-live', type: 'prompt', text: 'more' } as HookEvent)
    expect(getMission('m-live')?.status).toBe('working')
    vi.doUnmock('../src/renderer/src/state/workspace')
    vi.unstubAllGlobals()
  })
})
