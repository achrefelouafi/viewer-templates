import { Bug, Pause, Play, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { HassEntities, HassEntity } from '../entities'
import { useHass } from '../hass/connection'
import { WeatherConditionIcon } from '../weather/icons'
import { defaultWeatherId } from '../weather/weather'
import { aqiBand, pollutantName } from './air'
import { compassPoint, moonPhase, sunAt } from './sky'

/* Weather preview, a debug mode for showing the team every weather the home can show: it stands in
   for Home Assistant's weather (and the sun) on this page only, nothing is sent to Home Assistant.
   Pick a condition, set the time of day, the wind, the clouds and the temperature, or play every
   condition in turn. The 3D view, the TVs and the sky all read the stand-in while it is on. */

/** Every condition Home Assistant's weather entities report, with a fitting sky and wind for each. */
export const CONDITIONS: { state: string; label: string; cover: number; windMs: number; humidity: number; tempC: number }[] = [
  { state: 'sunny', label: 'Sunny', cover: 5, windMs: 2, humidity: 45, tempC: 26 },
  { state: 'clear-night', label: 'Clear night', cover: 0, windMs: 1, humidity: 60, tempC: 12 },
  { state: 'partlycloudy', label: 'Partly cloudy', cover: 45, windMs: 4, humidity: 55, tempC: 20 },
  { state: 'cloudy', label: 'Cloudy', cover: 95, windMs: 5, humidity: 75, tempC: 14 },
  { state: 'fog', label: 'Fog', cover: 100, windMs: 0.5, humidity: 98, tempC: 8 },
  { state: 'rainy', label: 'Rainy', cover: 90, windMs: 6, humidity: 88, tempC: 11 },
  { state: 'pouring', label: 'Pouring', cover: 100, windMs: 9, humidity: 96, tempC: 10 },
  { state: 'lightning', label: 'Lightning', cover: 85, windMs: 8, humidity: 80, tempC: 18 },
  { state: 'lightning-rainy', label: 'Thunderstorm', cover: 100, windMs: 12, humidity: 92, tempC: 17 },
  { state: 'snowy', label: 'Snowy', cover: 95, windMs: 3, humidity: 85, tempC: -2 },
  { state: 'snowy-rainy', label: 'Sleet', cover: 100, windMs: 5, humidity: 90, tempC: 1 },
  { state: 'hail', label: 'Hail', cover: 100, windMs: 10, humidity: 85, tempC: 6 },
  { state: 'windy', label: 'Windy', cover: 30, windMs: 16, humidity: 50, tempC: 15 },
  { state: 'windy-variant', label: 'Windy and cloudy', cover: 80, windMs: 14, humidity: 65, tempC: 12 },
  { state: 'exceptional', label: 'Exceptional', cover: 70, windMs: 22, humidity: 70, tempC: 20 },
]

type Preview = {
  /** The debug switch: shows the panel and the stand-in weather and air. */
  on: boolean
  condition: string
  /** Hour of the day, 0–24, for the sun. */
  hour: number
  windMs: number
  /** Where the wind comes from, degrees true. */
  windFrom: number
  cover: number
  humidity: number
  tempC: number
  /** The moon's phase, 0 new … 0.5 full; starts at today's. */
  moon: number
  /** TRIAL: the season shown, or `live` for Home Assistant's. */
  season: 'live' | 'spring' | 'summer' | 'autumn' | 'winter'
  /** The air outside, as an index 0–500 (US EPA), and the pollutant that drives it. */
  aqi: number
  pollutant: string
  playing: boolean
  set: (p: Partial<Omit<Preview, 'set' | 'pick'>>) => void
  /** A condition with its own sky and wind. */
  pick: (state: string) => void
}

const now = new Date()
export const useWeatherPreview = create<Preview>((set) => ({
  on: false,
  condition: 'sunny',
  hour: now.getHours() + now.getMinutes() / 60,
  windMs: 2,
  windFrom: 225,
  cover: 5,
  humidity: 45,
  tempC: 26,
  moon: moonPhase(now),
  season: 'live',
  aqi: 42,
  pollutant: 'pm25',
  playing: false,
  set: (p) => set(p),
  pick: (state) => {
    const c = CONDITIONS.find((x) => x.state === state)
    if (!c) return
    set((s) => ({
      condition: state,
      cover: c.cover,
      windMs: c.windMs,
      humidity: c.humidity,
      tempC: c.tempC,
      // a clear night shows at night, anything else by day unless the hour is already set to one
      hour: state === 'clear-night' ? 22 : s.hour < 7 || s.hour > 19 ? 13 : s.hour,
    }))
  },
}))

const toUnit = (ms: number, unit: string) => {
  const u = unit.toLowerCase()
  return u === 'mph' ? ms / 0.44704 : u === 'm/s' ? ms : u === 'kn' || u === 'kt' ? ms / 0.514444 : ms * 3.6
}

/** Opens or closes the debug popup; while it is open its weather and air stand in for the live ones. */
export function setDebug(on: boolean) {
  useWeatherPreview.getState().set(on ? { on } : { on, playing: false })
}

/** Home Assistant's entities with the preview standing in for the weather and the sun, while it is on. */
export function usePreviewEntities(entities: HassEntities): HassEntities {
  const p = useWeatherPreview()
  const active = p.on
  const unit = useHass((s) => s.temperatureUnit)
  const location = useHass((s) => s.location)
  return useMemo(() => {
    if (!active) return entities
    const id = defaultWeatherId(entities) ?? 'weather.preview'
    const real = entities[id]
    const windUnit = String(real?.attributes.wind_speed_unit ?? 'km/h')
    const f = /F$/.test(unit)
    const weather: HassEntity = {
      ...(real ?? { entity_id: id, last_changed: '', last_updated: '', context: { id: 'preview' } }),
      entity_id: id,
      state: p.condition,
      attributes: {
        ...(real?.attributes ?? { friendly_name: 'Weather preview' }),
        temperature: Math.round(f ? (p.tempC * 9) / 5 + 32 : p.tempC),
        temperature_unit: unit,
        humidity: p.humidity,
        cloud_coverage: p.cover,
        wind_bearing: p.windFrom,
        wind_speed: Math.round(toUnit(p.windMs, windUnit) * 10) / 10,
        wind_speed_unit: windUnit,
      },
    } as HassEntity
    // the sun at the chosen hour, today, where the home is (Paris when Home Assistant has no place)
    const day = new Date()
    day.setHours(0, 0, 0, 0)
    const at = new Date(day.getTime() + p.hour * 3_600_000)
    const s = sunAt(at, location?.latitude ?? 48.85, location?.longitude ?? 2.35)
    const realSun = entities['sun.sun']
    const sun = {
      ...(realSun ?? { entity_id: 'sun.sun', last_changed: '', last_updated: '', context: { id: 'preview' } }),
      entity_id: 'sun.sun',
      state: s.elevation > 0 ? 'above_horizon' : 'below_horizon',
      attributes: { ...(realSun?.attributes ?? {}), azimuth: s.azimuth, elevation: s.elevation },
    } as HassEntity
    return { ...entities, [id]: weather, 'sun.sun': sun }
  }, [entities, active, p.condition, p.hour, p.windMs, p.windFrom, p.cover, p.humidity, p.tempC, unit, location])
}

const POLLUTANT_KEYS = ['pm25', 'pm10', 'o3', 'no2', 'so2', 'co']

/** Seconds each condition shows while playing every one in turn. */
const PLAY_EACH = 4

/** A phase by name, as the moon is usually called. */
export function moonName(f: number) {
  const names = ['New', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full', 'Waning gibbous', 'Last quarter', 'Waning crescent']
  return names[Math.round(f * 8) % 8]!
}

const fmtHour = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`

/** The preview's panel, over the plan's bottom left while the debug mode is on; `over` lifts it above Easy access. */
export function WeatherPreviewPanel({ over = false }: { over?: boolean }) {
  const p = useWeatherPreview()
  const unit = useHass((s) => s.temperatureUnit)
  const windUnit = useHass((s) => s.unitSystem.wind_speed) || 'km/h'
  const f = /F$/.test(unit)
  const wind = (ms: number) => `${Math.round(toUnit(ms, windUnit))} ${windUnit}`

  // play every condition in turn
  useEffect(() => {
    if (!p.on || !p.playing) return
    const id = window.setInterval(() => {
      const s = useWeatherPreview.getState()
      const i = CONDITIONS.findIndex((c) => c.state === s.condition)
      s.pick(CONDITIONS[(i + 1) % CONDITIONS.length]!.state)
    }, PLAY_EACH * 1000)
    return () => window.clearInterval(id)
  }, [p.on, p.playing])

  if (!p.on) return null
  const current = CONDITIONS.find((c) => c.state === p.condition)
  const temp = Math.round(f ? (p.tempC * 9) / 5 + 32 : p.tempC)
  return (
    <section
      aria-label="Weather preview"
      data-label-avoid
      className={`corner-smooth pointer-events-auto bottom-[4.75rem] left-4 w-[min(21rem,calc(100%-2rem))] rounded-2xl border border-border/60 bg-background/95 p-3 text-foreground shadow-elevation-4 backdrop-blur-xl ${
        over ? 'fixed z-[45]' : 'absolute z-30'
      }`}
    >
      <header className="flex items-center gap-2">
        <Bug aria-hidden="true" className="size-4 text-amber-400" />
        <h2 className="flex-1 font-semibold text-sm">Weather preview</h2>
        <span className="rounded-full border border-amber-400/40 px-1.5 py-px font-mono font-semibold text-[10px] text-amber-400">Debug</span>
        <button
          aria-label="Close the weather preview and go back to the live weather"
          className="grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
          onClick={() => setDebug(false)}
          type="button"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </header>
      <p className="mt-1 text-muted-foreground text-xs">Only on this page; Home Assistant is not changed.</p>
      <div className="mt-3 grid grid-cols-5 gap-1" role="radiogroup" aria-label="Condition">
        {CONDITIONS.map((c) => (
          <button
            aria-checked={c.state === p.condition}
            aria-label={c.label}
            className={`grid place-items-center rounded-xl border p-1 transition-colors ${
              c.state === p.condition ? 'border-foreground/60 bg-foreground/10' : 'border-transparent hover:bg-foreground/[0.06]'
            }`}
            key={c.state}
            onClick={() => p.pick(c.state)}
            role="radio"
            title={c.label}
            type="button"
          >
            <WeatherConditionIcon state={c.state} nightTime={c.state === 'clear-night'} size={30} />
          </button>
        ))}
      </div>
      <p className="mt-2 flex items-baseline gap-2 text-sm">
        <b className="font-semibold">{current?.label}</b>
        <span className="font-mono text-muted-foreground text-xs tabular-nums">
          {temp}° · {compassPoint(p.windFrom)} {wind(p.windMs)} · {p.cover}% cloud
        </span>
      </p>

      <div className="mt-2 grid gap-2">
        <Slider label="Time of day" value={p.hour} min={0} max={24} step={0.25} show={fmtHour(p.hour)} onChange={(v) => p.set({ hour: v })} />
        <Slider label="Wind speed" value={p.windMs} min={0} max={25} step={0.5} show={wind(p.windMs)} onChange={(v) => p.set({ windMs: v })} />
        <Slider label="Wind from" value={p.windFrom} min={0} max={359} step={1} show={`${compassPoint(p.windFrom)} ${Math.round(p.windFrom)}°`} onChange={(v) => p.set({ windFrom: v })} />
        <Slider label="Cloud cover" value={p.cover} min={0} max={100} step={1} show={`${p.cover}%`} onChange={(v) => p.set({ cover: v })} />
        <Slider label="Moon" value={p.moon} min={0} max={0.99} step={0.01} show={moonName(p.moon)} onChange={(v) => p.set({ moon: v })} />
        {/* TRIAL: season */}
        <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2 text-xs">
          <span className="text-muted-foreground">Season</span>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Season">
            {(['live', 'spring', 'summer', 'autumn', 'winter'] as const).map((k) => (
              <button
                aria-checked={p.season === k}
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] capitalize transition-colors ${p.season === k ? 'border-foreground/60 bg-foreground/10' : 'border-border/60 text-muted-foreground hover:bg-foreground/[0.06]'}`}
                key={k}
                onClick={() => p.set({ season: k })}
                role="radio"
                type="button"
              >
                {k}
              </button>
            ))}
          </div>
        </div>
        <Slider label="Temperature" value={p.tempC} min={-20} max={40} step={1} show={`${temp}°`} onChange={(v) => p.set({ tempC: v })} />
        <Slider label="Air quality" value={p.aqi} min={0} max={400} step={1} show={`${p.aqi} ${aqiBand(p.aqi).short}`} onChange={(v) => p.set({ aqi: v })} />
        <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2 text-xs">
          <span className="text-muted-foreground">Mostly</span>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Main pollutant">
            {POLLUTANT_KEYS.map((k) => (
              <button
                aria-checked={p.pollutant === k}
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${p.pollutant === k ? 'border-foreground/60 bg-foreground/10' : 'border-border/60 text-muted-foreground hover:bg-foreground/[0.06]'}`}
                key={k}
                onClick={() => p.set({ pollutant: k })}
                role="radio"
                type="button"
              >
                {pollutantName(k)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <footer className="mt-3 flex gap-2">
        <button
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-foreground font-semibold text-background text-xs transition-opacity hover:opacity-90"
          onClick={() => p.set({ playing: !p.playing })}
          type="button"
        >
          {p.playing ? <Pause aria-hidden="true" className="size-3.5" /> : <Play aria-hidden="true" className="size-3.5" />}
          {p.playing ? 'Pause' : 'Play all'}
        </button>
        <button
          className="flex h-8 items-center justify-center gap-1.5 rounded-full border border-border/60 px-3 font-medium text-xs transition-colors hover:bg-foreground/[0.06]"
          onClick={() => setDebug(false)}
          type="button"
        >
          <RotateCcw aria-hidden="true" className="size-3.5" />
          Back to live
        </button>
      </footer>
    </section>
  )
}

function Slider({ label, value, min, max, step, show, onChange }: { label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <label className="grid grid-cols-[5.5rem_1fr_6.5rem] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input aria-label={label} className="accent-foreground" max={max} min={min} onChange={(e) => onChange(Number(e.target.value))} step={step} type="range" value={value} />
      <span className="text-right font-mono tabular-nums">{show}</span>
    </label>
  )
}
