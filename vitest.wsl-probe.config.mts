import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// `npm run wsl:probe` only: the real-Windows WSL probe (test/wsl.probe.ts), never part of `npm test`
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: { environment: 'node', include: ['test/wsl.probe.ts'], testTimeout: 15 * 60_000 }
})
