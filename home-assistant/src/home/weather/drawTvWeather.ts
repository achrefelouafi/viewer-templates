import { drawWeatherIcon } from './icons'
import type { ForecastItem } from './weather'

/*
 * A TV's weather screen, drawn into its canvas: the place and date with a clock across the top, the
 * condition's icon (Home Assistant's own illustrations) with the temperature, then the next hours and
 * the next days on panels, laid out for the screen's shape (wide, 4:3, or standing up). Everything
 * scales from the canvas size, so any TV reads the same.
 */

export type TvWeather = {
  /** Home Assistant's condition (`sunny`, `partlycloudy`, …) and its label in Home Assistant's language. */
  condition: string
  conditionLabel: string
  temperature: number | null
  unit: string
  humidity: number | null
  /** The sun is down (`sun.sun` below the horizon): the night icons. */
  night: boolean
  hourly: ForecastItem[]
  daily: ForecastItem[]
  /** The home's name in Home Assistant. */
  place: string
  /** The TV is off: the screen shows the weather dimmed, as an ambient screen. */
  dim: boolean
  now: Date
}

const FONT = '"Barlow", system-ui, sans-serif'
const MONO = '"Geist Mono Variable", ui-monospace, monospace'

/** A faint wash of the condition's colour behind everything, as Home Assistant's weather tiles tint. */
const TINT: Record<string, string> = {
  sunny: '#f6a723',
  'clear-night': '#4b5bd6',
  partlycloudy: '#5f8fd6',
  cloudy: '#6f8296',
  fog: '#8697a8',
  rainy: '#2f86d8',
  pouring: '#1f6fc4',
  hail: '#5c8db8',
  snowy: '#9fb3c8',
  'snowy-rainy': '#7fa2c4',
  lightning: '#7b5bd1',
  'lightning-rainy': '#6a55c4',
  windy: '#5aa3a0',
  'windy-variant': '#5aa3a0',
  exceptional: '#d4544a',
}

type Box = { x: number; y: number; w: number; h: number }

const deg = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)}°` : '–')

/** Forecast items from the current hour on. */
function upcoming(items: ForecastItem[], now: Date): ForecastItem[] {
  const from = now.getTime() - 60 * 60 * 1000
  return items.filter((i) => !i.datetime || new Date(i.datetime).getTime() >= from)
}

/** The days of a forecast: a twice-daily one gives a day and a night per date, the day is kept. */
function days(items: ForecastItem[], now: Date): ForecastItem[] {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  return items.filter((i) => i.is_daytime !== false && (!i.datetime || new Date(i.datetime).getTime() >= start.getTime()))
}

function roundRect(g: CanvasRenderingContext2D, b: Box, r: number) {
  g.beginPath()
  g.roundRect(b.x, b.y, b.w, b.h, r)
}

function panel(g: CanvasRenderingContext2D, b: Box, s: number) {
  roundRect(g, b, s * 2.2)
  g.fillStyle = 'rgba(255,255,255,0.07)'
  g.fill()
  g.strokeStyle = 'rgba(255,255,255,0.10)'
  g.lineWidth = Math.max(1, s * 0.12)
  g.stroke()
}

function text(g: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, opts: { weight?: number; color?: string; align?: CanvasTextAlign; font?: string; maxWidth?: number } = {}) {
  g.font = `${opts.weight ?? 500} ${Math.round(size)}px ${opts.font ?? FONT}`
  g.fillStyle = opts.color ?? '#fff'
  g.textAlign = opts.align ?? 'left'
  g.fillText(value, x, y, opts.maxWidth)
}

/** A row of forecast slots across a panel: a label, the icon, then the temperature (and the low). */
function slots(g: CanvasRenderingContext2D, b: Box, s: number, items: ForecastItem[], label: (i: ForecastItem) => string, nightOf: (i: ForecastItem) => boolean, title: string) {
  panel(g, b, s)
  const pad = s * 2
  text(g, title, b.x + pad, b.y + pad + s * 2.2, s * 2.4, { weight: 600, color: 'rgba(255,255,255,0.6)' })
  const top = b.y + pad + s * 4.2
  const inner = { x: b.x + pad * 0.5, w: b.w - pad, h: b.y + b.h - top - pad * 0.6 }
  const n = items.length
  if (!n) return
  const cell = inner.w / n
  const icon = Math.min(cell * 0.55, inner.h * 0.42)
  for (let k = 0; k < n; k++) {
    const item = items[k]!
    const cx = inner.x + cell * (k + 0.5)
    const labelY = top + inner.h * 0.16
    text(g, label(item), cx, labelY, Math.min(s * 2.6, cell * 0.26), { weight: 500, color: 'rgba(255,255,255,0.75)', align: 'center' })
    if (item.condition) drawWeatherIcon(g, item.condition, cx - icon / 2, labelY + inner.h * 0.06, icon, nightOf(item))
    const tempY = labelY + inner.h * 0.06 + icon + inner.h * 0.2
    const high = deg(item.temperature)
    if (typeof item.templow === 'number') {
      text(g, high, cx, tempY, Math.min(s * 3, cell * 0.3), { weight: 600, align: 'center' })
      text(g, deg(item.templow), cx, tempY + s * 3.2, Math.min(s * 2.4, cell * 0.24), { weight: 500, color: 'rgba(255,255,255,0.55)', align: 'center' })
    } else {
      text(g, high, cx, tempY, Math.min(s * 3, cell * 0.3), { weight: 600, align: 'center' })
    }
  }
}

export function drawTvWeather(c: HTMLCanvasElement, w: TvWeather) {
  const g = c.getContext('2d')!
  const { width: W, height: H } = c
  const aspect = W / H
  const wide = aspect >= 1.3
  // one unit of type and spacing: a hundredth of a 16:9 screen's height; a screen standing up scales from its width
  const s = wide ? Math.min(W / 1.78, H) / 100 : Math.min(W, H / 1.4) / 62
  const pad = s * 6

  // the ground: Home Assistant's dark card colour, washed with the condition's
  g.fillStyle = '#0f1216'
  g.fillRect(0, 0, W, H)
  const tint = TINT[w.condition] ?? '#5f8fd6'
  const wash = g.createRadialGradient(W * 0.18, H * 0.2, 0, W * 0.18, H * 0.2, Math.max(W, H) * 0.9)
  wash.addColorStop(0, `${tint}66`)
  wash.addColorStop(0.55, `${tint}1f`)
  wash.addColorStop(1, '#0f121600')
  g.fillStyle = wash
  g.fillRect(0, 0, W, H)
  g.textBaseline = 'alphabetic'

  // the place and date, and the clock
  const date = w.now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
  const clock = w.now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const headTop = pad + s * 4.5
  if (wide) {
    text(g, w.place || 'Home', pad, headTop, s * 4.6, { weight: 700, maxWidth: W * 0.55 })
    text(g, date, pad, headTop + s * 4.6, s * 3, { color: 'rgba(255,255,255,0.65)' })
    text(g, clock, W - pad, headTop + s * 2.6, s * 9, { weight: 600, align: 'right', font: MONO })
  } else {
    text(g, clock, W / 2, headTop + s * 6, s * 11, { weight: 600, align: 'center', font: MONO })
    text(g, w.place || 'Home', W / 2, headTop + s * 11.5, s * 4.2, { weight: 700, align: 'center', maxWidth: W - pad * 2 })
    text(g, date, W / 2, headTop + s * 16, s * 3, { color: 'rgba(255,255,255,0.65)', align: 'center' })
  }

  const hourly = upcoming(w.hourly, w.now).slice(0, aspect >= 2 ? 7 : wide ? 5 : 4)
  const daily = days(w.daily, w.now).slice(0, aspect >= 2 ? 7 : wide ? 5 : 4)
  const hourLabel = (i: ForecastItem) => (i.datetime ? new Date(i.datetime).toLocaleTimeString(undefined, { hour: 'numeric' }) : '')
  const dayLabel = (i: ForecastItem) => (i.datetime ? new Date(i.datetime).toLocaleDateString(undefined, { weekday: 'short' }) : '')
  const hourNight = (i: ForecastItem) => i.is_daytime === false || (i.is_daytime === undefined && !!i.datetime && isNightHour(new Date(i.datetime)))

  // the hero: the icon, the temperature, the condition and the humidity
  const heroTop = wide ? H * 0.2 : headTop + s * 22
  const heroH = wide ? (daily.length ? H * 0.4 : H * 0.7) : H * 0.2
  const heroW = wide && hourly.length ? W * 0.47 : W - pad * 2
  const icon = Math.min(heroH * 0.85, heroW * 0.38)
  const heroX = wide ? pad : (W - (icon + s * 30)) / 2
  drawWeatherIcon(g, w.condition, heroX, heroTop + (heroH - icon) / 2, icon, w.night)
  const tx = heroX + icon + s * 3
  const mid = heroTop + heroH / 2
  text(g, `${w.temperature === null ? '–' : Math.round(w.temperature)}${w.unit || '°'}`, tx, mid + s * 3, s * 15, { weight: 600, maxWidth: heroW - icon - s * 3 })
  text(g, w.conditionLabel, tx, mid + s * 9, s * 3.6, { weight: 600, maxWidth: heroW - icon - s * 3 })
  const today = daily[0]
  const extra = [
    today && typeof today.temperature === 'number' ? `H ${deg(today.temperature)}` : '',
    today && typeof today.templow === 'number' ? `L ${deg(today.templow)}` : '',
    w.humidity !== null ? `${Math.round(w.humidity)}% humidity` : '',
  ].filter(Boolean).join('  ·  ')
  if (extra) text(g, extra, tx, mid + s * 13.6, s * 2.6, { color: 'rgba(255,255,255,0.65)', maxWidth: heroW - icon - s * 3 })

  // the next hours and the next days, each on a panel; a missing forecast leaves no empty panel
  const gap = s * 3
  if (wide) {
    if (hourly.length) slots(g, { x: W * 0.52, y: heroTop, w: W * 0.48 - pad, h: heroH }, s, hourly, hourLabel, hourNight, 'Next hours')
    if (daily.length) {
      const y = heroTop + heroH + gap
      slots(g, { x: pad, y, w: W - pad * 2, h: H - y - pad }, s, daily, dayLabel, () => false, 'Next days')
    }
  } else {
    let y = heroTop + heroH + gap
    const rows = (hourly.length ? 1 : 0) + (daily.length ? 1 : 0)
    const rowH = rows ? (H - y - pad - gap * (rows - 1)) / rows : 0
    if (hourly.length) {
      slots(g, { x: pad, y, w: W - pad * 2, h: rowH }, s, hourly, hourLabel, hourNight, 'Next hours')
      y += rowH + gap
    }
    if (daily.length) slots(g, { x: pad, y, w: W - pad * 2, h: rowH }, s, daily, dayLabel, () => false, 'Next days')
  }

  // off: the same screen, dimmed, as a TV's ambient mode
  if (w.dim) {
    g.fillStyle = 'rgba(0,0,0,0.55)'
    g.fillRect(0, 0, W, H)
  }
}

/** Without Home Assistant's day flag on an hourly item: night from 19:00 to 06:00. */
const isNightHour = (d: Date) => d.getHours() >= 19 || d.getHours() < 6
