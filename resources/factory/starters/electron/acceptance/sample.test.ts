import { expect, test } from './harness/launch'

// A sample scenario: S<k>.test.ts files take this shape, one title per scenario.
test('S0: the window names the app', async ({ window }, info) => {
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Factory Electron app')
  await window.screenshot({ path: info.outputPath('S0.png') })
})
