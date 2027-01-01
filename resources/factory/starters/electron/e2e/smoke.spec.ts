import { expect, test } from '../acceptance/harness/launch'

test('the app opens a sandboxed window that reaches the main process', async ({ window }) => {
  await expect(window).toHaveTitle('Factory Electron app')
  await expect(window.getByTestId('version')).toHaveText(/^Version \d+\.\d+\.\d+/)
  // Context isolation and no Node in the page: the page sees only what the preload exposes.
  expect(await window.evaluate(() => typeof require)).toBe('undefined')
  expect(await window.evaluate(() => Object.keys((globalThis as unknown as { api: object }).api))).toEqual(['info'])
})
