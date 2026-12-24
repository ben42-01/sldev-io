import { describe, expect, it } from 'vitest'
import { agentCommand, findAgent, withoutInternals } from '@shared/agents'

describe('withoutInternals', () => {
  const mcp = { command: 'node', args: ['mcp.cjs'], env: {} }
  it("leaves out sldev-io's own hooks file and MCP server, and nothing else", () => {
    const claude = agentCommand(findAgent('claude'), { agent: 'claude', model: 'opus' }, undefined, 'T', { settingsPath: '/d/claude-hooks.json', resume: 's1', mcp })
    expect(withoutInternals(claude)).toEqual(['claude', '--resume', 's1', '--model', 'opus'])
    expect(withoutInternals(agentCommand(findAgent('codex'), { agent: 'codex' }, 'go', undefined, { mcp }))).toEqual(['codex', 'go'])
    const own = ['claude', '--settings', 'mine.json', '--mcp-config', 'mine.json', '-c', 'x=1']
    expect(withoutInternals(own)).toEqual(own)
  })
})
