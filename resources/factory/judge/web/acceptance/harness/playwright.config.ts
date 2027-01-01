import { defineConfig } from '@playwright/test'

// The judge's config (Foreman's, never the app's): the runner is the image's, the app is another container at BASE_URL, and
// nothing is written under the read-only /work.
export default defineConfig({
  testDir: '..',
  testMatch: '**/*.test.ts',
  reporter: 'list',
  outputDir: '/tmp/judge-output',
  globalSetup: './ready.ts',
  use: { baseURL: process.env['BASE_URL'], trace: 'off' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }]
})
