import { defineConfig } from 'vitest/config'
import { baseURL } from './server.js'

// Scenario tests: acceptance/**/*.test.ts, against the built service. Run (after npm run build) with
// npx vitest run --config acceptance/harness/vitest.config.ts --reporter=json
export default defineConfig({
  test: { include: ['acceptance/**/*.test.ts'], globalSetup: ['acceptance/harness/server.ts'], env: { BASE_URL: baseURL }, testTimeout: 30000 }
})
