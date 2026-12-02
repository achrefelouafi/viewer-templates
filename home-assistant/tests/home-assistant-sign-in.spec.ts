import { expect, type Route, test } from '@playwright/test'
import { liveScene, mockPascal, PROJECT } from './pascal-mocks'

// The full viewer is slow under software rendering.
test.setTimeout(90_000)

const HASS = 'https://ha.test'

/**
 * Connecting signs in to Home Assistant in a window of its own: the viewer stays as it was (no
 * reload, the scene read once), and connects once the window hands the code back and closes.
 */
test('Home Assistant sign-in opens in a window and the project stays loaded', async ({ context, page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const calls = await mockPascal(page, () => ({ body: liveScene() }))

  // A stand-in Home Assistant: PKCE metadata, a login page, the token exchange and the websocket.
  let verifier: string | null = null
  let challenge: string | null = null
  const token = { code: '', verifier: '' }
  const fakeHass = async (route: Route) => {
    const url = new URL(route.request().url())
    const cors = { 'access-control-allow-origin': '*' }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return route.fulfill({ json: { code_challenge_methods_supported: ['S256'] }, headers: cors })
    }
    if (url.pathname === '/auth/authorize') {
      challenge = url.searchParams.get('code_challenge')
      const back = new URL(url.searchParams.get('redirect_uri')!)
      back.searchParams.set('code', 'the-code')
      back.searchParams.set('state', url.searchParams.get('state')!)
      return route.fulfill({
        contentType: 'text/html',
        body: `<button onclick="location.href=${JSON.stringify(back.href).replace(/"/g, '&quot;')}">Log in</button>`,
      })
    }
    if (url.pathname === '/auth/token') {
      const body = new URLSearchParams(route.request().postData() ?? '')
      token.code = body.get('code') ?? ''
      token.verifier = verifier = body.get('code_verifier') ?? ''
      return route.fulfill({
        json: { access_token: 'access', refresh_token: 'refresh', expires_in: 1800, token_type: 'Bearer' },
        headers: cors,
      })
    }
    return route.fulfill({ status: 404, headers: cors })
  }
  // on the page too: its Pascal mock refuses every other https address
  await context.route(`${HASS}/**`, fakeHass)
  await page.route(`${HASS}/**`, fakeHass)
  await context.routeWebSocket(`wss://ha.test/api/websocket`, (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }))
    ws.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as { id?: number; type: string }
      if (message.type === 'auth') return ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }))
      const results: Record<string, unknown> = {
        get_config: { language: 'en', unit_system: { temperature: '°C' } },
        'config/area_registry/list': [],
        'config/device_registry/list': [],
        'config/entity_registry/list': [],
        'frontend/get_translations': { resources: {} },
        'frontend/get_icons': { resources: {} },
      }
      ws.send(JSON.stringify({ id: message.id, type: 'result', success: true, result: results[message.type] ?? null }))
      if (message.type === 'subscribe_entities') {
        ws.send(JSON.stringify({ id: message.id, type: 'event', event: { a: {} } }))
      }
    })
  })

  await page.goto(`/?project=${PROJECT}`)
  await expect(page.locator('main[data-state=ready]')).toBeVisible({ timeout: 60_000 })
  // survives only if this document is never replaced
  await page.evaluate(() => { (window as unknown as { stayed: boolean }).stayed = true })

  await page.getByLabel('Home Assistant address').fill(HASS)
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Sign in' }).click(),
  ])
  await expect(page.getByRole('button', { name: 'Signing in…' })).toBeVisible()
  await popup.getByRole('button', { name: 'Log in' }).click()
  await popup.waitForEvent('close')

  await expect(page.getByText('Home Assistant', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
  expect(page.url()).not.toContain('auth_callback')
  expect(calls.scene).toBe(1)
  expect(token.code).toBe('the-code')
  expect(verifier).toBeTruthy()
  expect(challenge).toBeTruthy()
  expect(errors).toEqual([])
})

/** A window closed before signing in brings the form back, ready to try again. */
test('closing the sign-in window brings the form back', async ({ context, page }) => {
  await mockPascal(page, () => ({ body: liveScene() }))
  await context.route(`${HASS}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<p>Log in</p>', status: 200 }))
  await page.goto(`/?project=${PROJECT}`)
  await expect(page.locator('main[data-state=ready]')).toBeVisible({ timeout: 60_000 })
  await page.getByLabel('Home Assistant address').fill(HASS)
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Sign in' }).click(),
  ])
  await popup.waitForURL(/auth\/authorize/)
  await popup.close()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 5_000 })
})
