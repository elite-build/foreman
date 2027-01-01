import { defineConfig } from '@playwright/test'
import { baseURL, webServer } from './server'

// Scenario tests: acceptance/**/*.test.ts. Run with
// npx playwright test --config acceptance/harness/playwright.config.ts --reporter=json
export default defineConfig({
  testDir: '..',
  testMatch: '**/*.test.ts',
  reporter: 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer
})
