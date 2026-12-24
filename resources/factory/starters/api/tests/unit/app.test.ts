import { expect, test } from 'vitest'
import { createApp } from '../../src/app.js'
import { createTestDb } from '../../src/db/client.js'

test('notes come back in the order they were added', async () => {
  const app = createApp(await createTestDb())
  for (const body of ['first', 'second']) {
    const res = await app.request('/notes', { method: 'POST', body: JSON.stringify({ body }), headers: { 'content-type': 'application/json' } })
    expect(res.status).toBe(201)
  }
  const res = await app.request('/notes')
  expect(await res.json()).toEqual({ notes: ['first', 'second'] })
})

test('a note without a body is refused', async () => {
  const app = createApp(await createTestDb())
  const res = await app.request('/notes', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
  expect(res.status).toBe(400)
})
