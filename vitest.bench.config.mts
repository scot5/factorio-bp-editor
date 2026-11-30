import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** The simulator benchmark (`pnpm bench`): timing runs, not in CI or `pnpm test`. */
export default defineConfig({
  resolve: {
    alias: {
      '@core': resolve('src/core'),
      '@renderer': resolve('src/renderer')
    }
  },
  test: {
    include: ['tests/bench/**/*.bench.test.ts'],
    environment: 'node',
    testTimeout: 600_000
  }
})
