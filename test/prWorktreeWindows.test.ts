// A PR's review worktree on Windows: git for Windows prints `worktree list` paths with forward slashes
// (`C:/Users/…`), the app builds them with backslashes. Before W3 the two never compared equal, so a second checkout of
// the same PR found no worktree, tried `worktree add` again and failed with "already exists". Run on Linux by
// standing in for Windows: win32 paths, process.platform, git's answers and the folder checks.
import { EventEmitter } from 'events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('path', async () => {
  const p = await vi.importActual<typeof import('path')>('path')
  return { ...p.win32, default: p.win32 }
})
vi.mock('fs', async () => {
  const a = await vi.importActual<typeof import('fs')>('fs')
  const fake = { ...a, existsSync: () => true, mkdirSync: () => undefined }
  return { ...fake, default: fake }
})

const calls: string[][] = []
let prHead = 'b'.repeat(40)
let listedHead = 'b'.repeat(40)

/** git's answers, as git for Windows gives them */
function answer(argv: string[]): { code: number; stdout: string; stderr: string } {
  calls.push(argv)
  const a = argv.slice(1).join(' ')
  if (a.startsWith('worktree list')) {
    return { code: 0, stdout: `worktree C:/Users/ann/shop\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0worktree C:/Users/ann/.sldev-worktrees/shop/pr-7\0HEAD ${listedHead}\0detached\0\0`, stderr: '' }
  }
  if (a.startsWith('rev-parse --verify')) return { code: 0, stdout: `${prHead}\n`, stderr: '' }
  return { code: 0, stdout: '', stderr: '' }
}

vi.mock('../src/main/exec', () => ({
  targetFor: () => ({ kind: 'local' }),
  targetPath: (_t: unknown, p: string) => p,
  hostPath: (_t: unknown, p: string) => p,
  pathOptions: () => ({}),
  exec: async (_t: unknown, argv: string[]) => ({ ...answer(argv), killed: false, overflow: false, error: null }),
  spawnProcess: (_t: unknown, argv: string[]) => {
    const r = answer(argv)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true })
    setTimeout(() => child.emit('close', r.code), 0)
    return child
  }
}))

const { findPrWorktree, prWorktree, removePrWorktree } = await import('../src/main/git')

describe('PR worktrees with git for Windows paths', () => {
  const platform = process.platform
  beforeAll(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
  afterAll(() => Object.defineProperty(process, 'platform', { value: platform }))
  beforeEach(() => {
    calls.length = 0
    prHead = 'b'.repeat(40)
    listedHead = 'b'.repeat(40)
  })

  const added = (): boolean => calls.some((c) => c[1] === 'worktree' && c[2] === 'add')

  it('reuses the worktree git lists with forward slashes, at the same head', async () => {
    const r = await prWorktree('C:\\Users\\ann\\shop', 7)
    expect(r).toMatchObject({ action: 'reused', path: 'C:\\Users\\ann\\.sldev-worktrees\\shop\\pr-7', repo: 'C:\\Users\\ann\\shop' })
    expect(added()).toBe(false)
  })

  it('moves it when the PR has new commits', async () => {
    prHead = 'c'.repeat(40)
    const r = await prWorktree('C:\\Users\\ann\\shop', 7)
    expect(r.action).toBe('moved')
    expect(added()).toBe(false)
    expect(calls.some((c) => c[1] === 'checkout' && c.includes(prHead))).toBe(true)
  })

  it('finds and removes it by the same comparison', async () => {
    expect(await findPrWorktree('C:\\Users\\ann\\shop', 7)).toEqual({ path: 'C:\\Users\\ann\\.sldev-worktrees\\shop\\pr-7', head: listedHead })
    await removePrWorktree('C:\\Users\\ann\\shop', 7)
    expect(calls.some((c) => c[1] === 'worktree' && c[2] === 'remove')).toBe(true)
  })
})
