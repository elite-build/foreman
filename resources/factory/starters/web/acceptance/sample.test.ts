import { expect, test } from '@playwright/test'

// A sample scenario: S<k>.test.ts files take this shape, one title per scenario.
test('S0: the home page names the app', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Factory web app')
})
