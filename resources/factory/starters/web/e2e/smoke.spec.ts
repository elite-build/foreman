import { expect, test } from '@playwright/test'

test('the home page loads', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('Factory web app')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})
