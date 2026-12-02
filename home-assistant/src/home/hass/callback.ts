/* Home Assistant's sign-in comes back to the viewer as `?auth_callback=1&code=…&state=…`. The
   Pascal sign-in (src/pascal/handoff.ts) takes any `code` and `state` in the address for its own
   and removes them, so this runs first: it keeps Home Assistant's and clears them from the
   address before Pascal looks. No React, no three.js: main.tsx calls it before anything renders.

   The sign-in normally runs in a small window (connection.ts opens it), so the viewer and its
   project stay as they are. That window comes back here too, marked `ha_popup=1`: it hands the
   code to the viewer that opened it and closes, without starting a viewer of its own. */

export type HassCallback = { code: string; state: string }

/** Marks the address a sign-in window comes back to. */
export const POPUP_FLAG = 'ha_popup'
/** What a sign-in window says to the viewer that opened it. */
export const SIGNIN_MESSAGE = 'pascal-ha-signin'

export type SignInMessage = { type: typeof SIGNIN_MESSAGE } & HassCallback

export function isSignInMessage(data: unknown): data is SignInMessage {
  const m = data as Partial<SignInMessage> | null
  return !!m && m.type === SIGNIN_MESSAGE && typeof m.code === 'string' && typeof m.state === 'string'
}

let callback: HassCallback | null = null

/**
 * Keeps a sign-in that came back. Returns true in a sign-in window, which has handed the code on
 * and must not start the app.
 */
export function captureHassCallback(): boolean {
  const url = new URL(location.href)
  if (!url.searchParams.has('auth_callback')) return false
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (url.searchParams.has(POPUP_FLAG)) {
    handBack(code && state ? { code, state } : null)
    return true
  }
  if (code && state) callback = { code, state }
  for (const name of ['auth_callback', 'code', 'state']) url.searchParams.delete(name)
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  return false
}

/** In the sign-in window: give the code to the viewer, by both ways a browser may allow, then close. */
function handBack(back: HassCallback | null) {
  history.replaceState(null, '', location.pathname)
  if (back) {
    const message: SignInMessage = { type: SIGNIN_MESSAGE, ...back }
    // the opener, when the login page kept it; a channel, when it did not (same origin, same browser)
    try { window.opener?.postMessage(message, location.origin) } catch { /* opener gone */ }
    try {
      const channel = new BroadcastChannel(SIGNIN_MESSAGE)
      channel.postMessage(message)
      channel.close()
    } catch { /* no BroadcastChannel */ }
  }
  window.close()
  // still open (a browser that will not close it): say what to do
  document.body.style.cssText = 'font: 14px system-ui, sans-serif; display: grid; place-items: center; height: 100vh; margin: 0'
  document.body.textContent = back ? 'Signed in. You can close this window.' : 'Sign-in did not finish. Close this window and try again.'
}

/** The sign-in that just came back, once: whoever finishes it takes it. */
export function takeHassCallback(): HassCallback | null {
  const taken = callback
  callback = null
  return taken
}
