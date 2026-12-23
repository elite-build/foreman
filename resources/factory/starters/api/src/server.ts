import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { createTestDb } from './db/client.js'

// The service on 127.0.0.1. It runs on an in-process database until the app has a real one.
const port = Number(process.env['PORT'] ?? 3200)
const app = createApp(await createTestDb())

serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
  console.log(`Listening on http://127.0.0.1:${info.port}`)
})
