import { mdiHomeAssistant } from '@mdi/js'
import { ArrowRight, Check, LoaderCircle } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { isDark } from '../theme'
import { MdiIcon } from './controls/MdiIcon'
import { useHass } from './hass/connection'
import { ThemeSwitch } from './sketch/SettingsMenu'

/**
 * The full-screen brand screens, styled after pascal.app: a faint grid that stretches and
 * brightens under the pointer, Pascal's wordmark beside Home Assistant's. Black with white in dark
 * mode, paper with ink in light mode, switched from the sun and moon in the corner. The loader and
 * the sign-in share them, so one hands over to the other without a jump.
 *
 * Their colours are CSS variables set on the frame (`SPLASH_COLOURS`): `--ink` for the logos, text
 * and lines, `--paper` behind them, `--accent` the caption's green, each an `r g b` triple.
 */

/** Light or dark, as the page is now, following every change (the switch, or the system's). */
function useDarkMode(): boolean {
  const [dark, setDark] = useState(isDark)
  useEffect(() => {
    const sync = () => setDark(isDark())
    addEventListener('pascal-theme', sync)
    const system = matchMedia('(prefers-color-scheme: dark)')
    system.addEventListener('change', sync)
    return () => {
      removeEventListener('pascal-theme', sync)
      system.removeEventListener('change', sync)
    }
  }, [])
  return dark
}

/**
 * The screens' colours. The light caption's green is deeper than the dark one's: the same green on
 * paper would hardly read.
 */
const SPLASH_COLOURS = {
  dark: { ink: '255 255 255', paper: '0 0 0', accent: '61 220 151', glow: 'rgba(255,255,255,0.08)' },
  light: { ink: '24 24 27', paper: '242 241 236', accent: '18 150 96', glow: 'rgba(255,255,255,0.7)' },
}

/** Pascal's wordmark (its three bars and "Pascal"), from pascal.app. */
export function PascalLogo({ height = 28, className }: { height?: number; className?: string }) {
  return (
    <svg aria-label="Pascal" className={className} fill="currentColor" height={height} role="img" viewBox="0 0 498 100" width={(height * 498) / 100}>
      <rect height="40" width="20" x="0" y="60" />
      <rect height="40" width="20" x="40" y="30" />
      <rect height="40" width="20" x="80" y="0" />
      <path d="M498 8V99.648H486.084V8H498Z" />
      <path d="M435.895 99.56C429.074 99.56 423.591 97.768 419.446 94.184C415.302 90.6 413.229 86.03 413.229 80.488C413.229 68.54 421.691 61.928 438.615 60.648L457.525 59.24V57.192C457.525 52.84 456.1 49.43 453.251 46.952C450.402 44.392 446.689 43.112 442.112 43.112H441.594C437.795 43.112 434.514 44.008 431.751 45.8C429.074 47.51 427.39 49.85 426.699 52.84H414.654C415.518 47.04 418.41 42.3 423.332 38.632C428.34 34.88 434.6 33 442.112 33C451.006 33 457.827 35.304 462.576 39.912C467.325 44.52 469.7 50.45 469.7 57.704V84.2C469.7 90.6 469.916 95.29 470.348 98.28H458.95C458.691 97 458.475 95.42 458.302 93.544C458.216 91.58 458.173 89.96 458.173 88.68C456.273 91.67 453.337 94.23 449.365 96.36C445.393 98.49 440.903 99.56 435.895 99.56ZM438.356 89.448C441.465 89.448 444.487 88.77 447.423 87.4C450.358 86.03 452.776 83.99 454.676 81.256C456.575 78.53 457.525 75.24 457.525 71.4V68.584L440.169 69.736C435.248 70.08 431.535 71.144 429.031 72.936C426.527 74.64 425.275 76.99 425.275 79.976C425.275 82.71 426.397 84.968 428.642 86.76C430.974 88.552 434.039 89.448 437.838 89.448H438.356Z" />
      <path d="M376.049 99.816C366.637 99.816 358.823 96.66 352.606 90.344C346.475 83.86 343.41 75.88 343.41 66.408C343.41 56.77 346.475 48.79 352.606 42.472C358.823 36.16 366.637 33 376.049 33C382.525 33 388.181 34.62 393.016 37.864C397.852 41.02 401.478 45.416 403.896 51.048L393.016 55.528C389.649 47.68 383.734 43.752 375.272 43.752C369.832 43.752 365.126 45.928 361.154 50.28C357.269 54.632 355.326 60.008 355.326 66.408C355.326 72.808 357.269 78.184 361.154 82.536C365.126 86.888 369.832 89.064 375.272 89.064C383.993 89.064 390.124 85.14 393.664 77.288L404.284 81.768C401.953 87.4 398.283 91.84 393.275 95.08C388.353 98.24 382.611 99.816 376.049 99.816Z" />
      <path d="M334.4 80.36C334.4 85.82 331.983 90.43 327.147 94.184C322.312 97.94 316.224 99.816 308.885 99.816C302.495 99.816 296.883 98.19 292.047 94.952C287.212 91.624 283.758 87.272 281.686 81.896L292.307 77.416C293.861 81.17 296.106 84.11 299.042 86.248C302.064 88.296 305.345 89.32 308.885 89.32C312.684 89.32 315.836 88.51 318.34 86.888C320.93 85.27 322.226 83.35 322.226 81.128C322.226 77.12 319.117 74.17 312.9 72.296L302.021 69.608C289.673 66.536 283.499 60.648 283.499 51.944C283.499 46.23 285.831 41.66 290.493 38.248C295.242 34.75 301.287 33 308.626 33C314.239 33 319.29 34.32 323.78 36.968C328.356 39.61 331.551 43.15 333.364 47.592L322.744 51.944C321.535 49.3 319.549 47.25 316.786 45.8C314.109 44.264 311.087 43.496 307.719 43.496C304.611 43.496 301.805 44.264 299.301 45.8C296.883 47.336 295.674 49.21 295.674 51.432C295.674 55.016 299.085 57.576 305.906 59.112L315.491 61.544C328.097 64.616 334.4 70.888 334.4 80.36Z" />
      <path d="M237.568 99.56C230.747 99.56 225.264 97.768 221.119 94.184C216.975 90.6 214.902 86.03 214.902 80.488C214.902 68.54 223.364 61.928 240.288 60.648L259.198 59.24V57.192C259.198 52.84 257.773 49.43 254.924 46.952C252.075 44.392 248.362 43.112 243.785 43.112H243.267C239.468 43.112 236.187 44.008 233.424 45.8C230.747 47.51 229.063 49.85 228.372 52.84H216.327C217.191 47.04 220.083 42.3 225.005 38.632C230.013 34.88 236.273 33 243.785 33C252.679 33 259.5 35.304 264.249 39.912C268.998 44.52 271.373 50.45 271.373 57.704V84.2C271.373 90.6 271.589 95.29 272.021 98.28H260.623C260.364 97 260.148 95.42 259.975 93.544C259.889 91.58 259.846 89.96 259.846 88.68C257.946 91.67 255.01 94.23 251.038 96.36C247.066 98.49 242.576 99.56 237.568 99.56ZM240.029 89.448C243.138 89.448 246.16 88.77 249.096 87.4C252.031 86.03 254.449 83.99 256.349 81.256C258.248 78.53 259.198 75.24 259.198 71.4V68.584L241.842 69.736C236.921 70.08 233.208 71.144 230.704 72.936C228.2 74.64 226.948 76.99 226.948 79.976C226.948 82.71 228.07 84.968 230.315 86.76C232.647 88.552 235.712 89.448 239.511 89.448H240.029Z" />
      <path d="M138 0H181.473C187.869 0 193.566 1.19 198.562 3.57C203.659 5.86 207.657 9.29 210.555 13.86C213.453 18.33 214.902 23.71 214.902 30C214.902 36.29 213.453 41.71 210.555 46.29C207.657 50.76 203.659 54.19 198.562 56.57C193.566 58.86 187.869 60 181.473 60H151.492V100H138V0ZM179.224 48.29C186.22 48.29 191.667 46.76 195.564 43.71C199.462 40.57 201.411 36 201.411 30C201.411 24 199.462 19.48 195.564 16.43C191.667 13.29 186.22 11.71 179.224 11.71H151.492V48.29H179.224Z" />
    </svg>
  )
}

/** Pascal × Home Assistant, both in the screen's ink. */
function Lockup() {
  return (
    <div className="flex items-center gap-4 text-[rgb(var(--ink))] sm:gap-6">
      <PascalLogo className="h-7 w-auto sm:h-10" height={40} />
      <span aria-hidden="true" className="font-light text-[rgb(var(--ink)/0.35)] text-xl sm:text-2xl">×</span>
      <span className="flex items-center gap-2">
        <MdiIcon className="size-9 sm:size-12" path={mdiHomeAssistant} size={48} />
        <span className="font-medium text-[1.6rem] leading-none tracking-tight sm:text-[2.3rem]">Home Assistant</span>
      </span>
    </div>
  )
}

/** The small capitals over the content, as pascal.app's "Preparing the physical world for AI". */
function Eyebrow({ children, green = false }: { children: ReactNode; green?: boolean }) {
  return (
    <span className={`flex items-center gap-2 font-mono text-[11px] ${green ? 'text-[rgb(var(--accent))]' : 'text-[rgb(var(--ink)/0.55)]'} uppercase tracking-[0.22em]`}>
      <i className={`splash-dot size-1.5 rounded-full ${green ? 'bg-[rgb(var(--accent))] shadow-[0_0_6px_rgb(var(--accent))]' : 'bg-[rgb(var(--ink)/0.8)]'}`} />
      {children}
    </span>
  )
}

/**
 * The grid: faint lines that, around the pointer, push out from it (a lens) and brighten. Drawn
 * on a canvas, only while something moves.
 */
function GridBackdrop({ ink }: { ink: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    // the lines' colour, as canvas reads it: the screen's ink
    const rgb = ink.split(' ').join(',')
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const SPACING = 44 // px between lines
    const RADIUS = 260 // px the pointer reaches
    const PUSH = 22 // px the lines move out at most
    const STEP = 6 // px between a bent line's points
    const BASE = 0.07 // the lines' opacity away from the pointer
    const LIT = 0.5 // and under it
    let w = 0
    let h = 0
    let raf = 0
    const target = { x: 0, y: 0, a: 0 }
    const cur = { x: 0, y: 0, a: 0 }

    // where a grid point is drawn: moved out from the pointer by a smooth falloff
    const warp = (x: number, y: number): [number, number] => {
      if (cur.a < 0.001) return [x, y]
      const dx = x - cur.x
      const dy = y - cur.y
      const d = Math.hypot(dx, dy)
      if (d >= RADIUS || d < 0.001) return [x, y]
      const f = 1 - d / RADIUS
      const push = PUSH * f * f * (3 - 2 * f) * cur.a
      return [x + (dx / d) * push, y + (dy / d) * push]
    }

    // one line, from a to b: straight where the pointer is far, bent point by point where it is near
    const line = (path: Path2D, horizontal: boolean, at: number, length: number) => {
      const near = cur.a > 0.001 && Math.abs(at - (horizontal ? cur.y : cur.x)) < RADIUS
      const point = (t: number) => (horizontal ? warp(t, at) : warp(at, t))
      if (!near) {
        const [x0, y0] = point(0)
        const [x1, y1] = point(length)
        path.moveTo(x0, y0)
        path.lineTo(x1, y1)
        return
      }
      const c = horizontal ? cur.x : cur.y
      const from = Math.max(0, c - RADIUS)
      const to = Math.min(length, c + RADIUS)
      const [x0, y0] = point(0)
      path.moveTo(x0, y0)
      for (let t = from; t <= to; t += STEP) {
        const [x, y] = point(t)
        path.lineTo(x, y)
      }
      const [x1, y1] = point(length)
      path.lineTo(x1, y1)
    }

    const draw = () => {
      ctx.clearRect(0, 0, w, h)
      const path = new Path2D()
      const ox = (w % SPACING) / 2
      const oy = (h % SPACING) / 2
      for (let x = ox; x <= w; x += SPACING) line(path, false, x, h)
      for (let y = oy; y <= h; y += SPACING) line(path, true, y, w)
      ctx.lineWidth = 1
      ctx.strokeStyle = `rgba(${rgb},${BASE})`
      ctx.stroke(path)
      if (cur.a > 0.001) {
        // the same lines again, lit by a glow centred on the pointer
        const glow = ctx.createRadialGradient(cur.x, cur.y, 0, cur.x, cur.y, RADIUS)
        glow.addColorStop(0, `rgba(${rgb},${(LIT - BASE) * cur.a})`)
        glow.addColorStop(0.55, `rgba(${rgb},${(LIT - BASE) * 0.35 * cur.a})`)
        glow.addColorStop(1, `rgba(${rgb},0)`)
        ctx.strokeStyle = glow
        ctx.stroke(path)
      }
    }

    const tick = () => {
      const k = still ? 1 : 0.16
      cur.x += (target.x - cur.x) * k
      cur.y += (target.y - cur.y) * k
      cur.a += (target.a - cur.a) * (still ? 1 : 0.1)
      draw()
      const settled = Math.abs(target.x - cur.x) < 0.2 && Math.abs(target.y - cur.y) < 0.2 && Math.abs(target.a - cur.a) < 0.002
      raf = settled ? 0 : requestAnimationFrame(tick)
    }
    const wake = () => {
      if (!raf) raf = requestAnimationFrame(tick)
    }

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw()
    }
    const move = (ev: PointerEvent) => {
      const r = canvas.getBoundingClientRect()
      target.x = ev.clientX - r.left
      target.y = ev.clientY - r.top
      // the first move: the glow starts where the pointer is, not sliding in from a corner
      if (cur.a < 0.001) {
        cur.x = target.x
        cur.y = target.y
      }
      target.a = 1
      wake()
    }
    const leave = () => {
      target.a = 0
      wake()
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    window.addEventListener('pointermove', move)
    document.documentElement.addEventListener('pointerleave', leave)
    window.addEventListener('blur', leave)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      window.removeEventListener('blur', leave)
    }
  }, [ink])
  return <canvas aria-hidden="true" className="splash-grid pointer-events-none absolute inset-0 size-full" ref={ref} />
}

/** How long a splash screen takes to fade out (`.splash-out`). */
export const SPLASH_FADE_MS = 700
const STALL_MS = 150
const QUIET_MS = 600
const MAX_HOLD_MS = 10000

/**
 * Keeps a splash screen up after `show` turns false, then fades it out. The fade starts only once
 * the 3D behind has settled: showing the scene or connecting Home Assistant builds effects and
 * compiles their shaders, which stalls the page (and Chrome's GPU process, so even a CSS fade
 * stops drawing). A fade played through that would look like a cut. Settled means no stalled frame
 * (over `STALL_MS`) for `QUIET_MS`, judged on stalls rather than speed, since a heavy scene's
 * ordinary frames can already take 50–60 ms. `MAX_HOLD_MS` caps the wait.
 */
export function useSplashFade(show: boolean) {
  const [phase, setPhase] = useState<'shown' | 'holding' | 'leaving' | 'gone'>(show ? 'shown' : 'gone')
  // set while rendering, so no frame goes by with the screen already gone
  const [was, setWas] = useState(show)
  if (was !== show) {
    setWas(show)
    setPhase(show ? 'shown' : 'holding')
  }
  useEffect(() => {
    if (phase === 'holding') {
      const start = performance.now()
      let last = start
      let quietSince = start
      let frames = 0
      let raf = requestAnimationFrame(function step(now) {
        if (now - last > STALL_MS) quietSince = now
        last = now
        frames++
        if ((frames >= 10 && now - quietSince >= QUIET_MS) || now - start > MAX_HOLD_MS) setPhase('leaving')
        else raf = requestAnimationFrame(step)
      })
      return () => cancelAnimationFrame(raf)
    }
    if (phase === 'leaving') {
      const timer = setTimeout(() => setPhase('gone'), SPLASH_FADE_MS)
      return () => clearTimeout(timer)
    }
  }, [phase])
  return { mounted: phase !== 'gone', leaving: phase === 'leaving' }
}

/**
 * The screen itself: paper, the grid, the content in the middle, and light or dark in the bottom
 * right corner. The loaders follow one another without a fade; the sign-in fades in over the 3D.
 */
function SplashFrame({ children, translucent = false, leaving = false }: { children: ReactNode; translucent?: boolean; leaving?: boolean }) {
  const colours = SPLASH_COLOURS[useDarkMode() ? 'dark' : 'light']
  return (
    <div
      className={`splash-frame fixed inset-0 z-100 flex items-center justify-center overflow-hidden text-[rgb(var(--ink))] transition-colors duration-300 ${translucent ? 'bg-[rgb(var(--paper)/0.92)]' : 'bg-[rgb(var(--paper))]'} ${leaving ? 'splash-out pointer-events-none' : translucent ? 'splash' : ''}`}
      style={{ '--ink': colours.ink, '--paper': colours.paper, '--accent': colours.accent } as CSSProperties}
    >
      <GridBackdrop ink={colours.ink} />
      {/* a soft light from above, as on pascal.app */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(ellipse 60% 45% at 50% 0%, ${colours.glow}, transparent 70%)` }} />
      <div className="relative flex w-full max-w-2xl flex-col items-center gap-9 px-6">{children}</div>
      {/* light or dark, before going in: the same switch as over the plan */}
      <div className="absolute right-4 bottom-4 sm:right-6 sm:bottom-6">
        <ThemeSwitch />
      </div>
    </div>
  )
}

/** The full-screen loader while the project is read and its 3D scene prepared. */
export function HomeLoader({ progress = null, leaving = false }: { progress?: number | null; leaving?: boolean }) {
  return (
    <SplashFrame leaving={leaving}>
      <Lockup />
      <div className="flex w-56 flex-col items-center gap-3">
        <div className="relative h-px w-full overflow-hidden bg-[rgb(var(--ink)/0.12)]">
          {progress == null
            ? <span className="splash-bar absolute inset-y-0 w-1/3 bg-[rgb(var(--ink)/0.8)]" />
            : <span className="absolute inset-y-0 left-0 bg-[rgb(var(--ink)/0.8)] transition-[width] duration-300" style={{ width: `${Math.round(progress * 100)}%` }} />}
        </div>
        <Eyebrow>{progress == null ? 'Preparing your home' : `Loading 3D · ${Math.round(progress * 100)}%`}</Eyebrow>
      </div>
    </SplashFrame>
  )
}

/**
 * Until Home Assistant is connected: the whole screen, the logos, and the address with an arrow
 * to go. The 3D waits behind it, dimmed.
 */
export function HomeSignIn({ leaving = false }: { leaving?: boolean }) {
  const { status, error, hassUrl, signIn } = useHass()
  const [address, setAddress] = useState(hassUrl)
  useEffect(() => setAddress(hassUrl), [hassUrl])
  // connected: the screen waits for the 3D to settle, then fades (`useSplashFade`)
  const done = status === 'connected'
  const busy = status === 'redirecting' || status === 'connecting' || done
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!busy && !leaving) inputRef.current?.focus()
  }, [busy, leaving])

  return (
    <SplashFrame leaving={leaving} translucent>
      <Lockup />
      <form
        className="flex w-full max-w-md flex-col items-center gap-3"
        onSubmit={(ev) => {
          ev.preventDefault()
          if (address.trim()) void signIn(address)
        }}
      >
        <Eyebrow green>{done ? 'Connected' : status === 'redirecting' ? 'Signing in to Home Assistant' : status === 'connecting' ? 'Connecting' : 'Connect your Home Assistant'}</Eyebrow>
        <div className="splash-field group flex h-14 w-full items-center gap-2 rounded-full border border-[rgb(var(--ink)/0.15)] bg-[rgb(var(--ink)/0.04)] pr-1.5 pl-6 transition-colors focus-within:border-[rgb(var(--ink)/0.4)] focus-within:bg-[rgb(var(--ink)/0.07)] hover:border-[rgb(var(--ink)/0.25)]">
          <input
            aria-label="Home Assistant address"
            autoComplete="url"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-[rgb(var(--ink))] outline-none placeholder:text-[rgb(var(--ink)/0.35)] disabled:opacity-60"
            disabled={busy}
            inputMode="url"
            onChange={(ev) => setAddress(ev.target.value)}
            placeholder="https://myhome.duckdns.org"
            ref={inputRef}
            spellCheck={false}
            value={address}
          />
          <button
            aria-label="Connect"
            className={`grid size-11 shrink-0 place-items-center rounded-full bg-[rgb(var(--ink))] text-[rgb(var(--paper))] transition-[transform,opacity] hover:scale-105 active:scale-95 disabled:pointer-events-none ${done ? '' : 'disabled:opacity-30'}`}
            disabled={busy || !address.trim()}
            type="submit"
          >
            {done ? <Check className="size-5" /> : busy ? <LoaderCircle className="size-5 animate-spin" /> : <ArrowRight className="size-5 transition-transform group-focus-within:translate-x-0.5" />}
          </button>
        </div>
        <p aria-live="polite" className="min-h-4 text-center text-[#ff6b6b] text-xs" role="alert">{error}</p>
        <span className="max-w-sm text-center text-[rgb(var(--ink)/0.4)] text-xs leading-relaxed">
          Its address, as you open it in this browser. You sign in on Home Assistant's own page, in a window that opens.
        </span>
      </form>
    </SplashFrame>
  )
}
