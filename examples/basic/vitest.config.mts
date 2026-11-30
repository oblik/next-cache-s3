import { defineConfig } from 'vitest/config'

// Only for the e2e tests, which need a build first: `pnpm check:e2e` from the
// repo root.
export default defineConfig({
  test: {
    include: ['e2e/**/*.test.ts'],
    globalSetup: ['e2e/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
