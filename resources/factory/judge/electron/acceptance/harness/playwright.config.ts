import { defineConfig } from '@playwright/test'

// The judge's config (Foreman's, never the app's): the runner is the image's, the app is another container, reached over
// DevTools by launch.ts, and nothing is written under the read-only /work.
export default defineConfig({
  testDir: '..',
  testMatch: '**/*.test.ts',
  reporter: 'list',
  workers: 1,
  timeout: 60_000,
  outputDir: '/tmp/judge-output'
})
