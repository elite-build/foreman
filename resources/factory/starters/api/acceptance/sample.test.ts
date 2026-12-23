import { expect, test } from 'vitest'

const base = process.env['BASE_URL'] as string

// A sample scenario: S<k>.test.ts files take this shape, one title per scenario.
test('S0: the service says it is healthy', async () => {
  const res = await fetch(`${base}/health`)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ status: 'ok' })
})
