import { Hono } from 'hono'
import type { Db } from './db/client.js'
import { addNote, listNotes } from './db/notes.js'

/** The service's routes. They take the database, so a test builds the app on an in-process one. */
export function createApp(db: Db): Hono {
  const app = new Hono()

  app.get('/health', (c) => c.json({ status: 'ok' }))

  app.get('/notes', async (c) => c.json({ notes: await listNotes(db) }))

  app.post('/notes', async (c) => {
    const input = (await c.req.json().catch(() => null)) as { body?: unknown } | null
    if (typeof input?.body !== 'string' || !input.body.trim()) return c.json({ error: 'body must be a non-empty string' }, 400)
    await addNote(db, input.body)
    return c.json({ ok: true }, 201)
  })

  return app
}
