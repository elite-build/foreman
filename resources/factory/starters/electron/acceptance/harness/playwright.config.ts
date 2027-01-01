import { defineConfig } from '@playwright/test'

// Scenario tests: acceptance/**/*.test.ts. Run (under xvfb-run, after npm run build) with
// npx playwright test --config acceptance/harness/playwright.config.ts --reporter=json
export default defineConfig({
  testDir: '..',
  testMatch: '**/*.test.ts',
  reporter: 'list',
  workers: 1,
  timeout: 60_000,
  outputDir: '../../test-results'
})
