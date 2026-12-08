import { create } from 'zustand'
import type { HassEntity } from '../entities'

/* The sky round the home, as symbols: where the sun stands and the path it takes today, and which
   way the wind blows. Headings are true compass bearings (degrees, clockwise from north); the plan's
   own north is `northRotation` (radians, clockwise from plan −z, as Pascal's site keeps it). */

const RAD = Math.PI / 180

/** A true heading as a direction on the plan (x, z): north is plan −z turned by the site's north. */
export function planDir(headingDeg: number, northRotation = 0): [number, number] {
  const a = headingDeg * RAD + northRotation
  return [Math.sin(a), -Math.cos(a)]
}

/** The sun's position seen from (lat, lon) at `when`: azimuth (true, clockwise from north) and
    elevation, in degrees. A short solar ephemeris, good to a fraction of a degree. */
export function sunAt(when: Date, latitude: number, longitude: number): { azimuth: number; elevation: number } {
  const d = when.getTime() / 86_400_000 + 2440587.5 - 2451545
  const g = (357.529 + 0.98560028 * d) * RAD
  const q = 280.459 + 0.98564736 * d
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
  const e = (23.439 - 0.00000036 * d) * RAD
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l))
  const dec = Math.asin(Math.sin(e) * Math.sin(l))
  const gmst = (18.697374558 + 24.06570982441908 * d) * 15
  const h = (gmst + longitude) * RAD - ra
  const lat = latitude * RAD
  const elevation = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h))
  const azimuth = Math.atan2(-Math.sin(h), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(h))
  return { azimuth: ((azimuth / RAD) % 360 + 360) % 360, elevation: elevation / RAD }
}

/** Today's path of the sun while it is up (every 10 minutes), each point marked past or still to come. */
export function sunPath(now: Date, latitude: number, longitude: number): { azimuth: number; elevation: number; past: boolean }[] {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const out: { azimuth: number; elevation: number; past: boolean }[] = []
  for (let m = 0; m < 24 * 60; m += 10) {
    const t = new Date(day.getTime() + m * 60_000)
    const s = sunAt(t, latitude, longitude)
    if (s.elevation > -0.5) out.push({ ...s, past: t < now })
  }
  return out
}

/** Wind speed in metres per second, from the weather entity's own unit. */
export function windMs(weather: HassEntity): number {
  const v = Number(weather.attributes.wind_speed)
  if (!Number.isFinite(v)) return 0
  const unit = String(weather.attributes.wind_speed_unit ?? 'km/h').toLowerCase()
  if (unit === 'mph') return v * 0.44704
  if (unit === 'm/s') return v
  if (unit === 'kn' || unit === 'kt') return v * 0.514444
  if (unit === 'ft/s') return v * 0.3048
  return v / 3.6
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
/** A bearing as a compass point (16 of them): 218° reads "SW". */
export const compassPoint = (deg: number) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]!

const SKY_KEY = 'pascal-ha-sky'
const readSkyOn = () => {
  try {
    return localStorage.getItem(SKY_KEY) !== 'off'
  } catch {
    return true
  }
}
/** Whether the 3D view shows the sky round the home (sun, wind, clouds); on unless turned off, kept in this browser. */
export const useSkyLayer = create<{ on: boolean; setOn: (on: boolean) => void }>((set) => ({
  on: readSkyOn(),
  setOn: (on) => {
    try {
      localStorage.setItem(SKY_KEY, on ? 'on' : 'off')
    } catch {
      // not remembered; holds for this visit
    }
    set({ on })
  },
}))

/** The moon's phase at `when`: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter (from a known
    new moon, 6 Jan 2000 18:14 UTC, and the mean synodic month; within about a day). */
export function moonPhase(when: Date): number {
  const days = (when.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86_400_000
  const f = (days / 29.530588853) % 1
  return f < 0 ? f + 1 : f
}
