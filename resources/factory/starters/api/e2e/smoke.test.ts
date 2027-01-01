import { expect, test } from 'vitest'

const base = process.env['BASE_URL'] as string

test('the built service stores and lists a note', async () => {
  const made = await fetch(`${base}/notes`, { method: 'POST', body: JSON.stringify({ body: 'hello' }), headers: { 'content-type': 'application/json' } })
  expect(made.status).toBe(201)
  expect(await (await fetch(`${base}/notes`)).json()).toEqual({ notes: ['hello'] })
})
