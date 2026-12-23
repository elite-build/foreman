import { defineConfig } from '@playwright/test'
import { baseURL, webServer } from './acceptance/harness/server'

// The smoke test. Scenario tests live in acceptance/ and run with acceptance/harness/playwright.config.ts.
export default defineConfig({
  testDir: 'e2e',
  reporter: 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer
})
