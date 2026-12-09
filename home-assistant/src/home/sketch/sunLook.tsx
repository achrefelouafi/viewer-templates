import { create } from 'zustand'

/*
 * The picture's look for where the sun is, after Pascal's daylight look (`skyPhase`: night below −6°,
 * blue hour to 0°, golden hour to 10°, then day) but on this template's own light rig: Pascal builds
 * its white balance, vignette and bloom only with its daylight lighting on. Here the exposure goes to
 * Pascal's tone mapping (the scene theme's `toneMappingExposure`), the white balance into the light's
 * colours, and the vignette, Pascal's own curve, onto the screen (`SunVignette`). No bloom: Pascal
 * keeps it to its daylight lighting.
 */

export type SunLook = {
  /** Tone-mapping exposure. */
  exposure: number
  /** Vignette strength, as Pascal's `DAYLIGHT_GRADE.vignette` (0.12 by day). */
  vignette: number
  /** The cast the key light and the ambient carry (multiplied into their colours). */
  key: string
  ambient: string
}

/** Each phase's look, at the sun elevation (degrees) where it is fullest; between two, they blend. */
const PHASES: { elevation: number; look: SunLook }[] = [
  { elevation: -8, look: { exposure: 0.85, vignette: 0.22, key: '#cfd9ff', ambient: '#c7d0ea' } }, // night
  { elevation: -3, look: { exposure: 0.9, vignette: 0.18, key: '#b8c6ff', ambient: '#ced8f2' } }, // blue hour
  { elevation: 4, look: { exposure: 0.97, vignette: 0.15, key: '#ffc995', ambient: '#ffe9d8' } }, // golden hour
  { elevation: 12, look: { exposure: 1, vignette: 0.12, key: '#ffffff', ambient: '#ffffff' } }, // day
]

const DAY = PHASES[PHASES.length - 1]!.look

function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16)
  const pb = parseInt(b.slice(1), 16)
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t)
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`
}

/** The look for a sun at `elevation` degrees; the day's without a sun. */
export function sunLook(elevation: number | null): SunLook {
  if (elevation === null) return DAY
  if (elevation <= PHASES[0]!.elevation) return PHASES[0]!.look
  for (let i = 1; i < PHASES.length; i++) {
    const lo = PHASES[i - 1]!
    const hi = PHASES[i]!
    if (elevation > hi.elevation) continue
    const t = (elevation - lo.elevation) / (hi.elevation - lo.elevation)
    return {
      exposure: lo.look.exposure + (hi.look.exposure - lo.look.exposure) * t,
      vignette: lo.look.vignette + (hi.look.vignette - lo.look.vignette) * t,
      key: mixHex(lo.look.key, hi.look.key, t),
      ambient: mixHex(lo.look.ambient, hi.look.ambient, t),
    }
  }
  return DAY
}

/** The vignette's strength now, set with the light rig (`HomeNoir`), drawn over the canvas (`SunVignette`). */
export const useSunVignette = create<{ strength: number }>(() => ({ strength: DAY.vignette }))

/** Pascal's display-space vignette, `rgb × (1 − (|uv − ½| · 1.35)^2.5 · strength)`, as a gradient over
    the 3D view: a "farthest-corner" ellipse runs in the screen's own proportions, as `screenUV` does. */
export function SunVignette() {
  const strength = useSunVignette((s) => s.strength)
  const stops: string[] = []
  for (let i = 0; i <= 10; i++) {
    const t = i / 10
    const d = t * Math.SQRT1_2
    const a = Math.min(1, (d * 1.35) ** 2.5 * strength)
    stops.push(`rgba(0,0,0,${a.toFixed(4)}) ${t * 100}%`)
  }
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0"
      style={{ background: `radial-gradient(ellipse farthest-corner at 50% 50%, ${stops.join(', ')})` }}
    />
  )
}
