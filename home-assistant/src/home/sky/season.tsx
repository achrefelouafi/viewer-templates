import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { create } from 'zustand'
import { approach } from '../effects/common'
import type { HassEntities } from '../entities'
import { useHass } from '../hass/connection'
import { N, shader } from '../tsl'
import { useWeatherPreview } from './WeatherPreview'

const {
  abs, attribute, cameraProjectionMatrix, cameraViewMatrix, cos, float, fract, length, max, mix, oneMinus,
  positionGeometry, pow, sin, smoothstep, uniform, varying, vec3, vec4,
} = N

/* The season and the moon from Home Assistant (TRIAL: kept apart so it can be taken out whole).
   Season (`sensor.season`, the Season integration) drifts round the home in the sky's own ink:
   leaves falling in autumn, petals in spring, fireflies in summer, ice glints hanging in winter.
   Moon (`sensor.moon_phase`, the Moon integration) names the phase on the weather tag at night.
   The weather preview (debug) may stand in for both. */

export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const
export type Season = (typeof SEASONS)[number]

const MOON_NAMES: Record<string, string> = {
  new_moon: 'New moon',
  waxing_crescent: 'Waxing crescent',
  first_quarter: 'First quarter',
  waxing_gibbous: 'Waxing gibbous',
  full_moon: 'Full moon',
  waning_gibbous: 'Waning gibbous',
  last_quarter: 'Last quarter',
  waning_crescent: 'Waning crescent',
}

/** The Season integration's sensor: `sensor.season` if there, else any sensor whose options are the four seasons. */
function seasonFrom(entities: HassEntities): Season | null {
  const e =
    entities['sensor.season'] ??
    Object.values(entities).find((x) => x.entity_id.startsWith('sensor.') && Array.isArray(x.attributes.options) && (x.attributes.options as string[]).includes('autumn'))
  const s = e?.state
  return s && (SEASONS as readonly string[]).includes(s) ? (s as Season) : null
}

/** The Moon integration's sensor, by name: `sensor.moon_phase` if there, else any sensor reporting a phase. */
function moonFrom(entities: HassEntities): string | null {
  const e = entities['sensor.moon_phase'] ?? Object.values(entities).find((x) => x.entity_id.startsWith('sensor.') && x.state in MOON_NAMES)
  return e ? (MOON_NAMES[e.state] ?? null) : null
}

const SEASON_KEY = 'pascal-ha-season'
const readSeason = () => {
  try {
    const v = JSON.parse(localStorage.getItem(SEASON_KEY) ?? '{}') as { card?: boolean; sky?: boolean }
    return { card: v.card !== false, sky: v.sky !== false }
  } catch {
    return { card: true, sky: true }
  }
}
/** Where the season shows: its own card in Easy access (2D) and the drift round the home (3D). Both on
    unless turned off, kept in this browser. */
export const useSeasonLayer = create<{ card: boolean; sky: boolean; set: (p: Partial<{ card: boolean; sky: boolean }>) => void }>((set, get) => ({
  ...readSeason(),
  set: (p) => {
    set(p)
    try {
      const { card, sky } = get()
      localStorage.setItem(SEASON_KEY, JSON.stringify({ card, sky }))
    } catch {
      // not remembered; holds for this visit
    }
  },
}))

/** The season now, switches aside: the preview's when debug picks one, else Home Assistant's. */
export function useSeasonNow(): Season | null {
  const entities = useHass((s) => s.entities)
  const preview = useWeatherPreview((s) => (s.on && s.season !== 'live' ? s.season : null))
  return useMemo(() => (preview as Season | null) ?? seasonFrom(entities), [preview, entities])
}

/** The season the 3D view shows: the preview's when debug picks one (even with the 3D switch off, to
    try it), else Home Assistant's while the switch is on; null when none shows. */
export function useSeason(): Season | null {
  const now = useSeasonNow()
  const on = useSeasonLayer((s) => s.sky)
  const previewing = useWeatherPreview((s) => s.on && s.season !== 'live')
  return previewing || on ? now : null
}

const MOON_KEYS = ['new_moon', 'waxing_crescent', 'first_quarter', 'waxing_gibbous', 'full_moon', 'waning_gibbous', 'last_quarter', 'waning_crescent'] as const
export type MoonKey = (typeof MOON_KEYS)[number]
export const moonLabel = (k: MoonKey) => MOON_NAMES[k]!

/** The moon's phase as Home Assistant names it: the preview's while debug is on, else the Moon integration's. */
export function useMoonKey(): MoonKey | null {
  const entities = useHass((s) => s.entities)
  const preview = useWeatherPreview((s) => (s.on ? s.moon : null))
  return useMemo(() => {
    if (preview != null) return MOON_KEYS[Math.round(preview * 8) % 8]!
    const e = entities['sensor.moon_phase'] ?? Object.values(entities).find((x) => x.entity_id.startsWith('sensor.') && x.state in MOON_NAMES)
    return e && (MOON_KEYS as readonly string[]).includes(e.state) ? (e.state as MoonKey) : null
  }, [preview, entities])
}

/** The moon's phase by name, from Home Assistant's Moon integration (null without it). */
export function useMoonName(): string | null {
  const entities = useHass((s) => s.entities)
  return useMemo(() => moonFrom(entities), [entities])
}

const SEASON_LABEL: Record<Season, string> = { spring: 'Spring', summer: 'Summer', autumn: 'Autumn', winter: 'Winter' }
const SEASON_DOT: Record<Season, string> = { spring: '#f9a8d4', summer: '#facc15', autumn: '#f97316', winter: '#7dd3fc' }

/** The season, and the moon by night, as small entries on the weather tag. */
export function SeasonMoonChips({ night, moonOverride }: { night: boolean; /** The preview's phase name, while debug is on. */ moonOverride?: string | null }) {
  const season = useSeason()
  const moon = useMoonName()
  const moonShown = moonOverride ?? moon
  return (
    <>
      {season && (
        <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <i aria-hidden="true" className="size-2 rounded-full" style={{ background: SEASON_DOT[season] }} />
          {SEASON_LABEL[season]}
        </span>
      )}
      {night && moonShown && <span className="font-mono text-[11px] text-muted-foreground">{moonShown}</span>}
    </>
  )
}

/* ---------------- what drifts round the home ---------------- */

const BITS = 260
const hash01 = (x: number) => { const v = Math.sin(x) * 43758.5453; return v - Math.floor(v) }

type Look = {
  /** Two colours each bit is mixed between, for the dark (additive) and the paper theme. */
  dark: [string, string]
  light: [string, string]
  /** 1: falls from over the roof to the ground; 0: hangs and wanders in the air. */
  falls: number
  /** Metres a second downward, when it falls. */
  speed: number
  /** Sideways sway, metres. */
  sway: number
  /** 0: a leaf or petal shape that tumbles; 1: a round glowing point. */
  round: number
  /** Size, metres. */
  size: number
  /** How much it twinkles, 0..1. */
  twinkle: number
  /** Share of the bits shown. */
  amount: number
}

const LOOKS: Record<Season, Look> = {
  autumn: { dark: ['#ff8a3d', '#ffc857'], light: ['#ea580c', '#dc2626'], falls: 1, speed: 0.75, sway: 0.9, round: 0, size: 0.3, twinkle: 0, amount: 0.6 },
  spring: { dark: ['#ffc2e2', '#fff0f6'], light: ['#f472b6', '#fbcfe8'], falls: 1, speed: 0.45, sway: 1.2, round: 0, size: 0.24, twinkle: 0, amount: 0.6 },
  summer: { dark: ['#e8ff8a', '#ffe066'], light: ['#a16207', '#65a30d'], falls: 0, speed: 0, sway: 0.6, round: 1, size: 0.32, twinkle: 1, amount: 0.75 },
  winter: { dark: ['#e0f2fe', '#ffffff'], light: ['#0369a1', '#64748b'], falls: 0, speed: 0, sway: 0.25, round: 1, size: 0.26, twinkle: 0.85, amount: 0.9 },
}

type Frame = { cx: number; cz: number; ring: number; box: [number, number, number, number] }

/** The season round the home: a few soft bits, all moved in the vertex shader from one time
    uniform, one draw call. Fireflies glow brighter at night; nothing shows inside the home. */
export function SeasonDrift({ frame, roof, night, additive, blend }: { frame: Frame; roof: { current: number }; night: boolean; additive: boolean; blend: THREE.Blending }) {
  const season = useSeason()
  const k = useRef(0)
  // leaves and petals are solid things, drawn plainly so they keep their colour over a light ground;
  // only the glowing points (fireflies, ice) add light on the dark plan
  const solid = season === 'autumn' || season === 'spring'
  const blending = solid ? THREE.NormalBlending : blend
  const { mesh, mat } = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1)
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = plane.index
    geo.setAttribute('position', plane.getAttribute('position'))
    const a = new Float32Array(BITS * 4)
    const b = new Float32Array(BITS * 2)
    for (let i = 0; i < BITS; i++) {
      const r = Math.sqrt(hash01(i * 12.9898 + 2.1))
      const t = hash01(i * 78.233 + 6.3) * Math.PI * 2
      a.set([Math.cos(t) * r, Math.sin(t) * r, hash01(i * 37.719 + 1.7), hash01(i * 91.17 + 3.9)], i * 4)
      b.set([hash01(i * 53.11 + 8.3), 0.7 + hash01(i * 17.31 + 2.5) * 0.6], i * 2)
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(a, 4))
    geo.setAttribute('aMore', new THREE.InstancedBufferAttribute(b, 2))
    geo.instanceCount = BITS
    const u = {
      uC1: uniform(new THREE.Color()),
      uC2: uniform(new THREE.Color()),
      uCentre: uniform(new THREE.Vector3(frame.cx, 0, frame.cz)),
      uRadius: uniform(frame.ring + 1),
      uBox: uniform(new THREE.Vector4(...frame.box)),
      uTop: uniform(8),
      uFalls: uniform(1),
      uSpeed: uniform(0.7),
      uSway: uniform(0.8),
      uRound: uniform(0),
      uSize: uniform(0.2),
      uTwinkle: uniform(0),
      uAmount: uniform(0),
      uT: uniform(0),
      uA: uniform(0),
    }
    const mat = shader(
      u,
      (u) => {
        const s = attribute('aSeed', 'vec4')
        const m = attribute('aMore', 'vec2')
        const q = positionGeometry.xy
        // falling: from over the roof to the ground, round and round; hanging: low, wandering
        const speed = u.uSpeed.mul(m.y)
        const life = fract(s.z.add(u.uT.mul(speed).div(u.uTop)))
        const fallY = u.uTop.mul(oneMinus(life))
        const hangY = pow(s.z, float(1.4)).mul(u.uTop.mul(0.55)).add(0.35).add(sin(u.uT.mul(0.45).add(s.w.mul(31))).mul(0.45))
        const y = mix(hangY, fallY, u.uFalls)
        const sway = vec3(sin(u.uT.mul(0.9).add(s.z.mul(40))), 0, cos(u.uT.mul(0.7).add(s.w.mul(30)))).mul(u.uSway)
        const at = u.uCentre.add(vec3(s.x, 0, s.y).mul(u.uRadius)).add(vec3(0, y, 0)).add(sway)
        // a leaf tumbles: it turns in its plane and flips, so it narrows and widens as it falls
        const spin = u.uT.mul(m.y.mul(1.6)).add(s.w.mul(40))
        const flip = mix(abs(sin(u.uT.mul(m.y.mul(1.3)).add(s.z.mul(20)))).mul(0.7).add(0.3), float(1), u.uRound)
        const sq = N.vec2(q.x.mul(flip), q.y)
        const rq = N.vec2(sq.x.mul(cos(spin)).sub(sq.y.mul(sin(spin))), sq.x.mul(sin(spin)).add(sq.y.mul(cos(spin))))
        const corner = mix(rq, q, u.uRound).mul(u.uSize.mul(m.y))
        const mv = cameraViewMatrix.mul(vec4(at, 1)).add(vec4(corner, 0, 0))
        // nothing inside the home: its rooms are open to the view, not to the sky
        const outside = oneMinus(N.step(u.uBox.x, at.x).mul(N.step(at.x, u.uBox.z)).mul(N.step(u.uBox.y, at.z)).mul(N.step(at.z, u.uBox.w)))
        const vShow = varying(N.step(m.x, u.uAmount).mul(outside))
        const vLife = varying(mix(float(0.5), life, u.uFalls))
        const vMix = varying(s.w)
        const vTw = varying(mix(float(1), pow(sin(u.uT.mul(m.y.mul(2.2)).add(s.x.mul(60))).mul(0.5).add(0.5), float(2)), u.uTwinkle))
        const vQ = varying(q)
        // a leaf: pointed at both ends, widest in the middle; a point: a soft glow with a bright core
        const half = oneMinus(vQ.y.mul(2).mul(vQ.y.mul(2))).mul(0.3)
        const leaf = smoothstep(0.04, 0, abs(vQ.x).sub(half)).mul(smoothstep(0.5, 0.44, abs(vQ.y)))
        const r = length(vQ)
        const dot = max(oneMinus(smoothstep(0.05, 0.14, r)), pow(oneMinus(smoothstep(0, 0.5, r)), float(2)).mul(0.6))
        const ends = smoothstep(0, 0.06, vLife).mul(oneMinus(smoothstep(0.94, 1, vLife)))
        return {
          vertex: cameraProjectionMatrix.mul(mv),
          color: mix(u.uC1, u.uC2, vMix),
          opacity: mix(leaf, dot, u.uRound).mul(ends).mul(vShow).mul(vTw).mul(u.uA),
        }
      },
      { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending },
    )
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = 8
    return { mesh, mat }
  }, [frame, blending])
  useEffect(() => () => {
    mesh.geometry.dispose()
    mat.dispose()
  }, [mesh, mat])

  useFrame((st, dt) => {
    const u = mat.uniforms
    const look = season ? LOOKS[season] : null
    k.current = approach(k.current, look ? 1 : 0, dt, 1)
    mesh.visible = k.current > 0.005
    if (!look) return
    const [c1, c2] = additive && !solid ? look.dark : look.light
    u.uC1.value.set(c1)
    u.uC2.value.set(c2)
    u.uFalls.value = look.falls
    u.uSpeed.value = look.speed
    u.uSway.value = look.sway
    u.uRound.value = look.round
    u.uSize.value = look.size
    u.uTwinkle.value = look.twinkle
    u.uAmount.value = approach(u.uAmount.value as number, look.amount, dt, 1.5)
    u.uT.value = st.clock.elapsedTime
    u.uTop.value = approach(u.uTop.value as number, roof.current + 2.5, dt, 2)
    // fireflies and ice glints glow at night, faint by day
    const glow = look.round ? (night ? 1 : 0.7) : 1
    u.uA.value = k.current * glow * (additive ? 0.9 : 0.85)
  })
  return <primitive object={mesh} />
}
