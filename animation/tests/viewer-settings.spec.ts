import { expect, type Page, test } from '@playwright/test'
import type { ViewerSettings } from '../src/pascal'
import { cors, ISSUER, liveScene, mockPascal, PROJECT, TOKEN, VIEWER } from './pascal-mocks'

// The full viewer is slow under software rendering. The shared client's handoff (scope=configure,
// renewal, refusals) is tested in listing; these cover the Blueprint paper colour animation saves.
test.setTimeout(90_000)

const READY = 'main[data-scene-ready=true]'
const configureEntry = `/?project=${PROJECT}&viewer=${VIEWER}&access=session&configure=1`

const settings = (data: ViewerSettings['data'], options: { revision?: number; canConfigure?: boolean } = {}): ViewerSettings => {
  const { revision = 3, canConfigure = false } = options
  return { viewerId: VIEWER, revision, data, canConfigure, configureAvailable: canConfigure }
}
const withSettings = (value: ViewerSettings) => ({ ...liveScene(), settings: value })

async function seedConfigureCredential(page: Page) {
  await page.addInitScript(({ issuer, project, viewer, token }) => {
    if (sessionStorage.getItem('fixture:seeded')) return
    sessionStorage.setItem('fixture:seeded', '1')
    sessionStorage.setItem(`pascal:credential:${JSON.stringify([issuer, viewer, project, location.origin])}`,
      JSON.stringify({ issuer, project_id: project, viewer_id: viewer, origin: location.origin, access: 'session',
        configure: true, access_token: token, renewalAttempted: false,
        expires_at: new Date(Date.now() + 3_600_000).toISOString() }))
  }, { issuer: ISSUER, project: PROJECT, viewer: VIEWER, token: TOKEN })
  await page.route('**/api/viewers/resolve?*', (route) => route.fulfill({ headers: cors, json: {
    viewer_id: VIEWER, redirect_uri: new URL(route.request().url()).searchParams.get('origin') + '/', availability: 'available',
  } }))
}

/** Answers PUT /viewer-settings with the next revision and records the bodies. */
async function settingsWrites(page: Page) {
  const writes: { revision: number; data: Record<string, unknown> }[] = []
  await page.route('**/api/projects/*/viewer-settings', (route) => {
    const headers = { ...cors, 'access-control-allow-methods': 'PUT, OPTIONS' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    writes.push(body)
    return route.fulfill({ headers, json: { settings: settings(body.data, { revision: body.revision + 1, canConfigure: true }) } })
  })
  return writes
}

/** Switches the stage to the 2D plan through the mode dock's layout menu. */
async function show2d(page: Page) {
  await page.getByRole('button', { name: /^Viewer layout: / }).click()
  await page.getByRole('menuitemradio', { name: '2D' }).click()
  await expect(page.locator('svg[data-floorplan-preview]')).toBeVisible()
}

test('a visitor gets the saved blue Blueprint paper, the 2D plan stays as it is, and no Customize', async ({ page }) => {
  await mockPascal(page, () => ({ body: withSettings(settings({ v: 1, blueprint: { paper: 'blue' } })) }))
  await page.goto(`/?project=${PROJECT}`)
  const main = page.locator(READY)
  await expect(main).toBeVisible({ timeout: 60_000 })
  await expect(main).toHaveAttribute('data-blueprint-paper', 'blue')
  await expect(page.getByRole('region', { name: 'Customize' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Customize/ })).toHaveCount(0)
  // The 2D view is Pascal's own, untouched by the paper colour.
  await show2d(page)
  const sheet = await page.evaluate(() => getComputedStyle(document.querySelector('svg[data-floorplan-preview]')!.parentElement!).backgroundColor)
  expect(sheet).not.toBe('rgb(29, 79, 145)')
})

test('nothing saved, an unknown colour, or an earlier floorplan key keeps the white paper', async ({ page }) => {
  for (const data of [null, { v: 1, blueprint: { paper: 'neon' } }, { v: 1, floorplan: { style: 'blueprint' } }]) {
    await mockPascal(page, () => ({ body: withSettings(settings(data)) }))
    await page.goto(`/?project=${PROJECT}`)
    const main = page.locator(READY)
    await expect(main).toBeVisible({ timeout: 60_000 })
    await expect(main).toHaveAttribute('data-blueprint-paper', 'white')
  }
})

test('a manager picks the blue paper in Customize: Save keeps exactly that, and white clears it', async ({ page }) => {
  await mockPascal(page, () => ({ body: withSettings(settings({ v: 1, other: true, floorplan: { style: 'blueprint' } }, { canConfigure: true })) }))
  await seedConfigureCredential(page)
  const writes = await settingsWrites(page)
  await page.goto(configureEntry)
  const main = page.locator(READY)
  await expect(main).toBeVisible({ timeout: 60_000 })
  const panel = page.getByRole('region', { name: 'Customize' })
  await expect(panel).toBeVisible()
  const paper = panel.getByRole('radiogroup', { name: 'Blueprint paper' })
  await expect(paper.getByRole('radio', { name: 'White' })).toHaveAttribute('aria-checked', 'true')

  await paper.getByRole('radio', { name: 'Blue' }).click()
  await expect(main).toHaveAttribute('data-blueprint-paper', 'blue')
  await expect(panel.getByRole('status')).toHaveText('Unsaved changes')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(panel.getByRole('status')).toHaveText('Saved')
  // The earlier build's 2D key is dropped on the way.
  expect(writes[0]).toEqual({ revision: 3, data: { v: 1, other: true, blueprint: { paper: 'blue' } } })

  await paper.getByRole('radio', { name: 'White' }).click()
  await expect(main).toHaveAttribute('data-blueprint-paper', 'white')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(panel.getByRole('status')).toHaveText('Saved')
  expect(writes[1]).toEqual({ revision: 4, data: { v: 1, other: true } })
})
