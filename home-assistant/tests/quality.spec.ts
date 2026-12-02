import { expect, test } from '@playwright/test'
import { liveScene, mockPascal, PROJECT } from './pascal-mocks'

test.setTimeout(90_000)
// a 2x screen, so each tier's pixel-ratio cap (low 1, medium 1.25, high 1.5) shows in the canvas
test.use({ deviceScaleFactor: 2 })

/** Settings offers Pascal's quality tiers, as the immersive viewer does; a pick is applied and kept. */
test('the settings pick the render quality: Auto, Low, Medium or High', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await mockPascal(page, () => ({ body: liveScene() }))
  await page.goto(`/?project=${PROJECT}`)
  await expect(page.locator('main[data-state=ready]')).toBeVisible({ timeout: 60_000 })

  await page.getByRole('button', { name: 'Settings' }).click()
  const quality = page.getByRole('group', { name: /Quality/ })
  await expect(quality.getByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true')
  await expect(quality).toContainText(/Auto \((low|medium|high)\)/)

  const ratio = () => page.locator('canvas').first().evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth)
  await quality.getByRole('button', { name: 'High' }).click()
  await expect(quality.getByRole('button', { name: 'High' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(ratio).toBeCloseTo(1.5, 1)
  await quality.getByRole('button', { name: 'Low' }).click()
  await expect.poll(ratio).toBeCloseTo(1, 1)

  // kept for the next visit
  await page.reload()
  await expect(page.locator('main[data-state=ready]')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('group', { name: /Quality/ }).getByRole('button', { name: 'Low' })).toHaveAttribute('aria-pressed', 'true')
})
