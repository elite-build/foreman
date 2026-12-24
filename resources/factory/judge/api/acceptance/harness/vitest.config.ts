import { defineConfig } from 'vitest/config'

// The judge's config (Foreman's, never the app's): the runner is the image's, the service is another container at BASE_URL, and
// nothing is written under the read-only /work.
export default defineConfig({
  cacheDir: '/tmp/judge-cache',
  test: { include: ['acceptance/**/*.test.ts'], globalSetup: ['acceptance/harness/ready.ts'], env: { BASE_URL: process.env['BASE_URL'] ?? '' }, testTimeout: 30000 }
})
