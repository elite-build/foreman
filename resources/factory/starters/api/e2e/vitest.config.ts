import { defineConfig } from 'vitest/config'
import { baseURL } from '../acceptance/harness/server.js'

// The smoke test: it runs against the built service on 127.0.0.1. Scenario tests live in acceptance/.
export default defineConfig({
  test: { include: ['e2e/**/*.test.ts'], globalSetup: ['acceptance/harness/server.ts'], env: { BASE_URL: baseURL }, testTimeout: 30000 }
})
