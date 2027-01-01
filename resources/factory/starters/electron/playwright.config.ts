import { defineConfig } from '@playwright/test'

// The smoke test: it launches the built app (npm run build first) under Playwright's _electron.
// Scenario tests live in acceptance/ and run with acceptance/harness/playwright.config.ts.
export default defineConfig({
  testDir: 'e2e',
  reporter: 'list',
  workers: 1,
  timeout: 60_000
})
