// A WSL project runs the distro's agents: a mission whose agent isn't installed there is refused before anything starts
// (Map project and the other one-click starts skip the form that says so), and lists say where it's missing.
import { describe, expect, it, vi } from 'vitest'

const api = window.api as unknown as Record<string, unknown>
const WSL = '\\\\wsl.localhost\\Ubuntu\\home\\ann\\shop'
const LOCAL = '/home/ann/shop'

async function load(found: { wsl: string[]; local: string[] }) {
  vi.resetModules()
  vi.doMock('../src/renderer/src/state/workspace', () => ({ workspace: { get: () => ({ customAgents: [] }) } }))
  const installed = vi.fn(async (_bins: string[], folder?: string): Promise<string[]> => (folder ? found.wsl : found.local))
  api.project = {
    target: vi.fn(async (f: string) => (f.startsWith('\\\\wsl') ? { kind: 'wsl', distro: 'Ubuntu', version: 2 } : { kind: 'local' })),
    targetPaths: vi.fn()
  }
  api.agents = { installed }
  const agents = await import('../src/renderer/src/state/agents')
  const { findAgent } = await import('@shared/agents')
  return { ...agents, installed, claude: findAgent('claude', []), codex: findAgent('codex', []) }
}

describe('requireInstalled', () => {
  it('refuses an agent the distro lacks, naming the distro, even when this computer has it', async () => {
    const { requireInstalled, claude, codex } = await load({ wsl: ['codex'], local: ['claude', 'codex'] })
    await expect(requireInstalled(claude, WSL)).rejects.toThrow("Claude Code isn't installed in the WSL distro Ubuntu, where this project runs. Install it there (`claude`), or pick another agent.")
    await expect(requireInstalled(codex, WSL)).resolves.toBeUndefined()
  })

  it('checks the distro once more before refusing, so an agent installed since is found', async () => {
    const found = { wsl: [] as string[], local: [] as string[] }
    const { requireInstalled, ensureInstalledAgents, installed, claude } = await load(found)
    await ensureInstalledAgents(WSL)
    found.wsl = ['claude']
    installed.mockClear()
    await expect(requireInstalled(claude, WSL)).resolves.toBeUndefined()
    expect(installed).toHaveBeenCalledTimes(1)
  })

  it('never refuses a local folder, or a distro whose check failed', async () => {
    const { requireInstalled, installed, claude } = await load({ wsl: [], local: [] })
    await expect(requireInstalled(claude, LOCAL)).resolves.toBeUndefined()
    installed.mockRejectedValue(new Error("Ubuntu didn't answer within 60 s"))
    await expect(requireInstalled(claude, WSL)).resolves.toBeUndefined()
    vi.doUnmock('../src/renderer/src/state/workspace')
  })
})
