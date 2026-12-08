import { useMemo } from 'react'
import { create } from 'zustand'
import type { HassEntities } from '../entities'
import { useHass } from '../hass/connection'
import { useWeatherPreview } from './WeatherPreview'

/* The air outside, from the World Air Quality Index integration (`waqi`) in Home Assistant: the
   index (US EPA scale, 0–500) at the nearest station, and which pollutant drives it. Any other
   outdoor index (a sensor of class `aqi` in no area) does too. The weather preview may stand in. */

export type Air = {
  /** The index, 0–500 (US EPA). */
  aqi: number
  /** What drives it: `pm25`, `pm10`, `o3`, `no2`, `so2`, `co` or `neph`; null when not given. */
  dominant: string | null
  /** The station's name, when known. */
  station: string | null
}

/** The US EPA bands: up to `max`, its name, a short name and its colour. */
export const AQI_BANDS = [
  { max: 50, label: 'Good', short: 'Good', color: '#22c55e' },
  { max: 100, label: 'Moderate', short: 'Moderate', color: '#eab308' },
  { max: 150, label: 'Unhealthy for sensitive groups', short: 'Sensitive', color: '#f97316' },
  { max: 200, label: 'Unhealthy', short: 'Unhealthy', color: '#ef4444' },
  { max: 300, label: 'Very unhealthy', short: 'Very unhealthy', color: '#a855f7' },
  { max: Infinity, label: 'Hazardous', short: 'Hazardous', color: '#be123c' },
] as const

export const aqiBand = (aqi: number) => AQI_BANDS.find((b) => aqi <= b.max) ?? AQI_BANDS[AQI_BANDS.length - 1]!

/** 0..1: how thick the air is, for the haze: a trace when good, full when very unhealthy. */
export const aqiDensity = (aqi: number) => Math.max(0.25, Math.min(1, aqi / 220))

const POLLUTANTS: Record<string, string> = { pm25: 'PM2.5', pm10: 'PM10', o3: 'Ozone', no2: 'NO₂', so2: 'SO₂', co: 'CO', neph: 'Haze' }
export const pollutantName = (p: string | null) => (p ? (POLLUTANTS[p] ?? p.toUpperCase()) : null)

/** The air quality index sensor to read: WAQI's own first, else any index in no area (outdoors). */
function findAir(entities: HassEntities, registry: Record<string, { platform: string; device_id?: string | null }>, areaOf: Record<string, string>): Air | null {
  const indexes = Object.values(entities).filter((e) => e.entity_id.startsWith('sensor.') && e.attributes.device_class === 'aqi' && Number.isFinite(Number(e.state)))
  const pick = indexes.find((e) => registry[e.entity_id]?.platform === 'waqi') ?? indexes.find((e) => !areaOf[e.entity_id])
  if (!pick) return null
  // the dominant pollutant: a sibling enum sensor of the same device (WAQI's), else an attribute
  const device = registry[pick.entity_id]?.device_id
  const sibling = device
    ? Object.values(entities).find((e) => e !== pick && registry[e.entity_id]?.device_id === device && e.attributes.device_class === 'enum' && typeof e.state === 'string' && e.state in POLLUTANTS)
    : undefined
  const attr = pick.attributes.dominant_pollutant ?? pick.attributes.dominentpol
  const dominant = sibling?.state ?? (typeof attr === 'string' ? attr : null)
  const name = pick.attributes.friendly_name
  return { aqi: Number(pick.state), dominant, station: typeof name === 'string' ? name.replace(/\s*air quality index$/i, '') : null }
}

/** The air outside now, or null when Home Assistant has no outdoor index; the preview's while it is on. */
export function useAir(entities: HassEntities): Air | null {
  const registry = useHass((s) => s.registryOf)
  const areaOf = useHass((s) => s.areaOf)
  const active = useWeatherPreview((s) => s.on)
  const aqi = useWeatherPreview((s) => s.aqi)
  const dom = useWeatherPreview((s) => s.pollutant)
  const pAqi = active ? aqi : null
  const pDom = active ? dom : null
  const live = useMemo(() => findAir(entities, registry, areaOf), [entities, registry, areaOf])
  return useMemo(() => (pAqi != null ? { aqi: pAqi, dominant: pDom, station: live?.station ?? 'Preview' } : live), [pAqi, pDom, live])
}

const AIR_KEY = 'pascal-ha-air'
const readAir = (): { card: boolean; sky: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(AIR_KEY) ?? '{}') as { card?: boolean; sky?: boolean }
    return { card: v.card !== false, sky: v.sky !== false }
  } catch {
    return { card: true, sky: true }
  }
}
/** Where the air quality shows, apart from the weather: its own card in Easy access (2D) and the haze
    round the home (3D). Both on unless turned off, kept in this browser. */
export const useAirWidget = create<{ card: boolean; sky: boolean; set: (p: Partial<{ card: boolean; sky: boolean }>) => void }>((set, get) => ({
  ...readAir(),
  set: (p) => {
    set(p)
    try {
      const { card, sky } = get()
      localStorage.setItem(AIR_KEY, JSON.stringify({ card, sky }))
    } catch {
      // not remembered; holds for this visit
    }
  },
}))
