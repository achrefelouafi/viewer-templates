import { Html } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { isDark } from '../../theme'
import type { Area, HassEntity } from '../entities'
import { approach } from '../effects/common'
import { N, type Node, pointCoord, pointQuad, quadPoints, shader } from '../tsl'
import { WeatherConditionIcon } from '../weather/icons'
import { type Air, aqiBand, aqiDensity } from './air'
import { compassPoint, moonPhase, planDir, sunAt, sunPath, windMs } from './sky'
import { useWeatherPreview } from './WeatherPreview'

const {
  abs, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, cross, float, floor, fract, length,
  max, min, mix, modelViewMatrix, normalize, oneMinus, positionGeometry, pow, sin, smoothstep, uniform, uv, varying, vec3, vec4,
} = N

/* The sky round the home, as symbols in the plan's own ink rather than a change of lighting: a sun
   disc where the sun really stands, with the dotted path it takes today; wind as streaks running the
   way it blows, as fast as it blows; clouds drifting with it, as many as the sky has; a compass ring
   on the ground (north, the wind's quarter); and a weather tag over the home.

   Built to cost next to nothing: every motion runs in the GPU from one time uniform, so a frame only
   writes a few numbers (no buffer is rewritten); five meshes, five draw calls; no lights, no shadows.
   The geometry changes only when the home, the weather or the minute does. */

const TAU = Math.PI * 2
/** A steady pseudo-random 0..1 from a number, for the streaks' and clouds' seeds. */
const hash01 = (x: number) => { const v = Math.sin(x) * 43758.5453; return v - Math.floor(v) }

/** Ink by theme: additive light on the dark plan; solid, deeper colours on the paper one. */
function palette(dark: boolean) {
  return dark
    ? { rain: '#a9ccff', snow: '#ffffff', moon: '#e4ecff', sun: '#fff4c2', glow: '#ffb547', low: '#ff7a3d', path: '#ffd88a', wind: '#cfe6ff', cloud: '#d9e2ec', ring: '#e7eef6', mark: '#ffd27a', blend: THREE.AdditiveBlending }
    : { rain: '#3b6ea8', snow: '#64748b', moon: '#475569', sun: '#f59e0b', glow: '#fbbf24', low: '#ea580c', path: '#d97706', wind: '#334155', cloud: '#94a3b8', ring: '#1e293b', mark: '#d97706', blend: THREE.NormalBlending }
}

/** The theme as it stands, following the switch. */
function useDark() {
  const [dark, setDark] = useState(isDark)
  useEffect(() => {
    const on = () => setDark(isDark())
    addEventListener('pascal-theme', on)
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', on)
    return () => {
      removeEventListener('pascal-theme', on)
      mq.removeEventListener('change', on)
    }
  }, [])
  return dark
}

/** The minute, as a number that changes once a minute: the sun's place and path follow it. */
function useMinute() {
  const [m, setM] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    const id = window.setInterval(() => setM(Math.floor(Date.now() / 60_000)), 15_000)
    return () => window.clearInterval(id)
  }, [])
  return m
}

/** −π..π: an angle brought round to the nearest turn. */
const wrap = (x: Node) => x.sub(floor(x.add(Math.PI).div(TAU)).mul(TAU))

/** How high the home stands right now (m): the top of every floor shown, roof included. Read from
    the scene every 1.5 s (a floor picked or stepping aside changes it), never per frame. */
function useRoofHeight(levels: () => THREE.Object3D[], fallback: number) {
  const roof = useRef(fallback)
  const last = useRef(-Infinity)
  const box = useMemo(() => new THREE.Box3(), [])
  const part = useMemo(() => new THREE.Box3(), [])
  useFrame((st) => {
    const t = st.clock.elapsedTime
    if (t - last.current < 1.5) return
    last.current = t
    box.makeEmpty()
    for (const level of levels()) {
      let shown = true
      for (let o: THREE.Object3D | null = level; o; o = o.parent) if (!o.visible) shown = false
      if (!shown) continue
      level.traverseVisible((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh || !m.geometry) return
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
        part.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld)
        box.union(part)
      })
    }
    if (!box.isEmpty()) roof.current = box.max.y
  })
  return roof
}

export function OutdoorSky({ areas, weather, sun, northRotation, location, levels, air = null, sky = true }: {
  areas: Area[]
  weather: HassEntity | undefined
  /** `sun.sun`: where the sun is now, when Home Assistant has it. */
  sun: HassEntity | undefined
  /** True north's turn from plan −z (radians, clockwise), from Pascal's site. */
  northRotation: number
  /** The home's latitude and longitude, for today's path; without it, only the sun itself shows. */
  location: { latitude: number; longitude: number } | null
  /** The floors' objects in the scene, to keep the clouds and the tag over the roof. */
  levels: () => THREE.Object3D[]
  /** The air outside (World Air Quality Index), drawn as a haze in its band's colour; null for none. */
  air?: Air | null
  /** The sky itself (sun, moon, wind, clouds, compass, the weather on the tag); off, only the air shows. */
  sky?: boolean
}) {
  const dark = useDark()
  const minute = useMinute()
  const roof = useRoofHeight(levels, 6)
  // the weather preview (debug) may set the moon's phase; otherwise it is today's
  const previewMoon = useWeatherPreview((s) => (s.on ? s.moon : null))
  const phase = previewMoon ?? moonPhase(new Date(minute * 60_000))
  const ink = palette(dark)

  // the home's footprint: the centre everything turns round, and how far out the sky sits
  const frame = useMemo(() => {
    const x0 = Math.min(...areas.map((a) => a.bounds[0]))
    const z0 = Math.min(...areas.map((a) => a.bounds[1]))
    const x1 = Math.max(...areas.map((a) => a.bounds[2]))
    const z1 = Math.max(...areas.map((a) => a.bounds[3]))
    const span = Math.max(x1 - x0, z1 - z0, 6)
    const ring = span * 0.72 + 1.5
    // the sky stays close: the sun just past the ring, clouds a storey or two over the roofline
    return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, span, ring, dome: ring * 1.25, top: ring * 0.5, clouds: ring * 0.6 + 4, box: [x0, z0, x1, z1] as [number, number, number, number] }
  }, [areas])

  // the sun now: Home Assistant's own numbers when it has them, else worked out here
  const now = useMemo(() => {
    const a = sun?.attributes
    if (typeof a?.azimuth === 'number' && typeof a?.elevation === 'number') return { azimuth: a.azimuth, elevation: a.elevation }
    return location ? sunAt(new Date(minute * 60_000), location.latitude, location.longitude) : null
  }, [sun, location, minute])
  const path = useMemo(() => (location ? sunPath(new Date(minute * 60_000), location.latitude, location.longitude) : []), [location, minute])

  // the wind: where it blows from (true), and how hard
  const wind = useMemo(() => {
    const bearing = Number(weather?.attributes.wind_bearing)
    const ms = weather ? windMs(weather) : 0
    return Number.isFinite(bearing) ? { from: bearing, ms } : null
  }, [weather])
  const cover = useMemo(() => {
    const c = Number(weather?.attributes.cloud_coverage)
    if (Number.isFinite(c)) return Math.max(0, Math.min(1, c / 100))
    const s = weather?.state ?? ''
    return s === 'cloudy' ? 0.9 : s === 'partlycloudy' ? 0.45 : s === 'sunny' || s === 'clear-night' ? 0.05 : /rain|pour|snow|lightning|hail|fog/.test(s) ? 0.8 : 0.3
  }, [weather])

  // world placement of a true heading at a distance and height
  const at = (heading: number, elevation: number, r: number): [number, number, number] => {
    const [dx, dz] = planDir(heading, northRotation)
    const e = (elevation * Math.PI) / 180
    return [frame.cx + dx * r * Math.cos(e), Math.max(0.4, r * Math.sin(e)), frame.cz + dz * r * Math.cos(e)]
  }

  const up = now ? now.elevation > -1 : false
  return (
    <group key={dark ? 'dark' : 'light'}>
      {sky && (
        <>
      <Compass frame={frame} ink={ink} northRotation={northRotation} windFrom={wind?.from ?? null} />
      {path.length > 1 && <SunPath points={path.map((p) => ({ at: at(p.azimuth, p.elevation, frame.dome), past: p.past }))} ink={ink} />}
      {/* at night the moon rises opposite the sun, as high as the sun is low, in today's phase */}
      {now && (
        <MoonDisc
          at={at(now.azimuth + 180, Math.min(60, Math.max(14, -now.elevation)), frame.dome)}
          size={frame.dome * 0.07}
          phase={phase}
          visible={now.elevation < -1}
          veil={cover}
          ink={ink}
        />
      )}
      {now && <SunDisc at={at(now.azimuth, Math.max(now.elevation, 0), frame.dome)} size={frame.dome * 0.085} low={Math.max(0, 1 - now.elevation / 18)} visible={up} veil={cover} ink={ink} />}
      {wind && <WindStreaks frame={frame} roof={roof} dir={planDir(wind.from + 180, northRotation)} ms={wind.ms} ink={ink} />}
      {weather && <Clouds frame={frame} roof={roof} dir={wind ? planDir(wind.from + 180, northRotation) : [1, 0]} ms={wind?.ms ?? 1} cover={cover} ink={ink} />}
      {weather && <Precipitation frame={frame} roof={roof} condition={weather.state} dir={wind ? planDir(wind.from + 180, northRotation) : [1, 0]} ms={wind?.ms ?? 0} ink={ink} />}
      <Html position={at(0, 0, frame.ring + 1.1)} center zIndexRange={[14, 0]} pointerEvents="none">
        <span className="pointer-events-none select-none font-mono font-semibold text-[11px] text-foreground/70">N</span>
      </Html>
        </>
      )}
      {air && <AirHaze frame={frame} roof={roof} aqi={air.aqi} dir={wind ? planDir(wind.from + 180, northRotation) : [1, 0]} ms={wind?.ms ?? 1} ink={ink} />}
      {((sky && weather) || air) && <WeatherTag frame={frame} roof={roof} weather={sky ? weather : undefined} air={air} night={!up} />}
    </group>
  )
}

type Ink = ReturnType<typeof palette>
type Roof = { current: number }
type Frame = { cx: number; cz: number; span: number; ring: number; dome: number; top: number; clouds: number; /** The home's footprint (x0, z0, x1, z1). */ box: [number, number, number, number] }

/* ---------------- the sun ---------------- */

/** A disc with a ring and slowly turning rays, always facing the camera; warmer low in the sky. */
function SunDisc({ at, size, low, visible, veil, ink }: { at: [number, number, number]; size: number; low: number; visible: boolean; /** Cloud cover 0..1: an overcast sun shows faint. */ veil: number; ink: Ink }) {
  const mesh = useRef<THREE.Mesh>(null)
  const k = useRef(0)
  const mat = useMemo(
    () =>
      shader(
        { uCore: uniform(new THREE.Color(ink.sun)), uGlow: uniform(new THREE.Color(ink.glow)), uLow: uniform(new THREE.Color(ink.low)), uWarm: uniform(0), uA: uniform(0), uT: uniform(0) },
        (u) => {
          const p = uv().sub(0.5).mul(2)
          const r = length(p)
          const a = atan(p.y, p.x)
          const core = oneMinus(smoothstep(0.2, 0.225, r))
          const ring = smoothstep(0.29, 0.305, r).mul(oneMinus(smoothstep(0.325, 0.34, r)))
          const spokes = smoothstep(0.82, 0.97, cos(a.mul(12).add(u.uT.mul(0.18))))
          const rays = spokes.mul(smoothstep(0.4, 0.46, r)).mul(oneMinus(smoothstep(0.6, 0.74, r)))
          const halo = pow(oneMinus(clamp(r, 0, 1)), float(3)).mul(0.32)
          const glow = mix(u.uGlow, u.uLow, u.uWarm)
          return { color: mix(glow, u.uCore, core), opacity: max(core, max(ring.mul(0.85), max(rays.mul(0.75), halo))).mul(u.uA) }
        },
        { transparent: true, depthWrite: false, blending: ink.blend },
      ),
    [ink],
  )
  useFrame((st, dt) => {
    k.current = approach(k.current, visible ? 1 - veil * 0.7 : 0, dt, 1.5)
    const u = mat.uniforms
    u.uA.value = k.current
    u.uT.value = st.clock.elapsedTime
    u.uWarm.value = low
    mesh.current?.quaternion.copy(st.camera.quaternion)
  })
  return (
    <mesh ref={mesh} position={at} material={mat} renderOrder={9} frustumCulled={false}>
      <planeGeometry args={[size * 2, size * 2]} />
    </mesh>
  )
}

/** Today's path as a dotted arc: brighter where the sun has been, fainter where it is going. */
function SunPath({ points, ink }: { points: { at: [number, number, number]; past: boolean }[]; ink: Ink }) {
  const mesh = useMemo(() => {
    const n = points.length
    const geo = quadPoints(n, {
      iPos: new THREE.InstancedBufferAttribute(Float32Array.from(points.flatMap((p) => p.at)), 3),
      aA: new THREE.InstancedBufferAttribute(Float32Array.from(points.map((p) => (p.past ? 0.9 : 0.4))), 1),
    })
    const mat = shader(
      { uColor: uniform(new THREE.Color(ink.path)), uSize: uniform(5) },
      (u) => {
        const clip = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(attribute('iPos', 'vec3'), 1)))
        const vA = varying(attribute('aA', 'float'))
        return { vertex: pointQuad(clip, u.uSize), color: u.uColor, opacity: oneMinus(smoothstep(0.25, 0.5, length(pointCoord()))).mul(vA) }
      },
      { transparent: true, depthWrite: false, blending: ink.blend },
    )
    const m = new THREE.Mesh(geo, mat)
    m.frustumCulled = false
    m.renderOrder = 8
    return m
  }, [points, ink])
  useEffect(() => () => {
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
  }, [mesh])
  return <primitive object={mesh} />
}

/* ---------------- the moon ---------------- */

/** The moon as a symbol: its lit part in today's phase (lit on the right while it waxes, on the left
    while it wanes), the rest a faint earthshine, a thin rim and a soft cool halo. Faces the camera. */
function MoonDisc({ at, size, phase, visible, veil, ink }: {
  at: [number, number, number]
  size: number
  /** 0 new, 0.5 full (`moonPhase`). */
  phase: number
  visible: boolean
  /** Cloud cover 0..1: an overcast moon shows faint. */
  veil: number
  ink: Ink
}) {
  const mesh = useRef<THREE.Mesh>(null)
  const k = useRef(0)
  const mat = useMemo(
    () =>
      shader(
        { uColor: uniform(new THREE.Color(ink.moon)), uTerm: uniform(1), uWax: uniform(1), uA: uniform(0) },
        (u) => {
          // the disc, in units of its own radius
          const p = uv().sub(0.5).mul(2).div(0.5)
          const r = length(p)
          const disc = oneMinus(smoothstep(0.96, 1, r))
          // the terminator: an ellipse across the disc; lit beyond it on the waxing side
          const edge = u.uTerm.mul(N.sqrt(max(oneMinus(p.y.mul(p.y)), 0)))
          const side = p.x.mul(u.uWax)
          const lit = smoothstep(-0.04, 0.04, side.sub(edge)).mul(disc)
          const rim = smoothstep(0.9, 0.96, r).mul(oneMinus(smoothstep(1, 1.05, r)))
          const halo = pow(oneMinus(clamp(r.div(2), 0, 1)), float(3)).mul(0.22)
          return { color: u.uColor, opacity: max(lit, max(disc.mul(0.1), max(rim.mul(0.45), halo))).mul(u.uA) }
        },
        { transparent: true, depthWrite: false, blending: ink.blend },
      ),
    [ink],
  )
  useFrame((st, dt) => {
    k.current = approach(k.current, visible ? 1 - veil * 0.6 : 0, dt, 1.5)
    const u = mat.uniforms
    u.uA.value = k.current
    // with w the disc's half-width at that height and c = cos(2π·phase): waxing (phase < 0.5) is lit
    // where x > c·w, waning where −x > c·w. New: c = 1, nothing; quarters: c = 0, a half; full: c = −1, all
    u.uWax.value = phase < 0.5 ? 1 : -1
    u.uTerm.value = Math.cos(phase * Math.PI * 2)
    if (mesh.current) mesh.current.quaternion.copy(st.camera.quaternion)
  })
  return (
    <mesh ref={mesh} position={at} material={mat} renderOrder={9} frustumCulled={false}>
      <planeGeometry args={[size * 2, size * 2]} />
    </mesh>
  )
}

/* ---------------- the wind ---------------- */

const STREAKS = 26

/** Thin streaks crossing the home the way the wind blows, faster in a stronger wind, a gentle
    sway across their path; none in a calm. Each streak's place is worked out in the vertex shader. */
function WindStreaks({ frame, roof, dir, ms, ink }: { frame: Frame; roof: Roof; dir: [number, number]; ms: number; ink: Ink }) {
  const k = useRef(0)
  const { mesh, mat } = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1, 10, 1)
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = plane.index
    geo.setAttribute('position', plane.getAttribute('position'))
    geo.setAttribute('uv', plane.getAttribute('uv'))
    const seeds = new Float32Array(STREAKS * 4)
    for (let i = 0; i < STREAKS; i++) {
      const h = (n: number) => hash01((i + 1) * n)
      seeds.set([h(12.9898) * 2 - 1, h(78.233), h(37.719), 0.6 + h(4.1414) * 0.8], i * 4)
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4))
    geo.instanceCount = STREAKS
    const mat = shader(
      {
        uColor: uniform(new THREE.Color(ink.wind)),
        uCentre: uniform(new THREE.Vector3(frame.cx, 0, frame.cz)),
        uDir: uniform(new THREE.Vector3(dir[0], 0, dir[1])),
        uHalf: uniform(frame.ring * 1.1),
        uWide: uniform(frame.ring * 0.85),
        uHigh: uniform(frame.top),
        uLen: uniform(2.4),
        uRun: uniform(0),
        uT: uniform(0),
        uA: uniform(0),
      },
      (u) => {
        const s = attribute('aSeed', 'vec4')
        const q = uv()
        const side = normalize(vec3(u.uDir.z.negate(), 0, u.uDir.x))
        // where along the crossing this streak is: wrapping round, staggered by its seed
        const f = fract(s.z.add(u.uRun.div(u.uHalf.mul(2)).mul(s.w.mul(0.35).add(0.8))))
        const along = f.mul(2).sub(1).mul(u.uHalf).add(q.x.sub(0.5).mul(u.uLen).mul(s.w))
        const sway = sin(u.uT.mul(0.7).add(s.z.mul(40)).add(q.x.mul(2.2))).mul(0.35)
        const mid = u.uCentre
          .add(u.uDir.mul(along))
          .add(side.mul(s.x.mul(u.uWide).add(sway)))
          .add(vec3(0, s.y.mul(u.uHigh).add(0.4).add(sin(u.uT.mul(0.5).add(s.z.mul(17)).add(q.x.mul(3))).mul(0.12)), 0))
        // a ribbon turned to the camera, so it reads from any side
        const across = normalize(cross(u.uDir, cameraPosition.sub(mid))).mul(q.y.sub(0.5).mul(0.035))
        const vF = varying(f)
        // bright head, fading tail; in and out at the ends of the crossing
        const body = pow(q.x, float(1.6)).mul(oneMinus(abs(q.y.sub(0.5)).mul(2)))
        const ends = smoothstep(0, 0.18, vF).mul(oneMinus(smoothstep(0.82, 1, vF)))
        return { position: mid.add(across), color: u.uColor, opacity: body.mul(ends).mul(u.uA) }
      },
      { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: ink.blend },
    )
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = 8
    return { mesh, mat }
    // the frame and ink rebuild it; direction and speed are uniforms
  }, [frame, ink])
  useEffect(() => () => {
    mesh.geometry.dispose()
    mat.dispose()
  }, [mesh, mat])

  // a calm shows nothing; a breeze a few soft streaks; a gale every streak, quick and bright
  const want = ms < 0.5 ? 0 : Math.min(1, 0.35 + ms / 14)
  const speed = 1.2 + Math.min(ms, 20) * 0.55
  const run = useRef(0)
  useFrame((st, dt) => {
    k.current = approach(k.current, want, dt, 1.2)
    run.current += dt * speed
    const u = mat.uniforms
    u.uDir.value.set(dir[0], 0, dir[1])
    u.uT.value = st.clock.elapsedTime
    u.uRun.value = run.current
    u.uA.value = k.current * (ink.blend === THREE.AdditiveBlending ? 0.42 : 0.95)
    u.uLen.value = 1.6 + Math.min(ms, 15) * 0.18
    // the streaks blow round the home's height, from the ground to just over the roof
    u.uHigh.value = approach(u.uHigh.value as number, Math.max(2, roof.current + 0.5), dt, 2)
  })
  return <primitive object={mesh} />
}

/* ---------------- rain, snow and hail ---------------- */

const DROPS = 900

/** How much falls, and what: the share of drops shown, the share of them that are snow, and hail. */
function fallOf(condition: string): { amount: number; snow: number; hail: number } {
  switch (condition) {
    case 'rainy': return { amount: 0.45, snow: 0, hail: 0 }
    case 'pouring': return { amount: 1, snow: 0, hail: 0 }
    case 'lightning-rainy': return { amount: 0.8, snow: 0, hail: 0 }
    case 'snowy': return { amount: 0.75, snow: 1, hail: 0 }
    case 'snowy-rainy': return { amount: 0.7, snow: 0.5, hail: 0 }
    case 'hail': return { amount: 0.55, snow: 1, hail: 1 }
    default: return { amount: 0, snow: 0, hail: 0 }
  }
}

/** Rain as short streaks slanting with the wind; snow as soft round flakes of a few sizes, swaying
    and drifting with it; hail as small bright pellets falling fast. They fall from the clouds over
    the roof to the ground, round the home. Each drop is placed in the vertex shader from its own
    random seeds and the time, so nothing is written per frame but a few uniforms. */
function Precipitation({ frame, roof, condition, dir, ms, ink }: { frame: Frame; roof: Roof; condition: string; dir: [number, number]; ms: number; ink: Ink }) {
  const fall = fallOf(condition)
  const k = useRef(0)
  const { mesh, mat } = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1)
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = plane.index
    geo.setAttribute('position', plane.getAttribute('position'))
    const a = new Float32Array(DROPS * 4)
    const b = new Float32Array(DROPS * 2)
    for (let i = 0; i < DROPS; i++) {
      // a point in the disc round the home (uniform by area), its moment in the fall, what it is,
      // whether it shows at this amount, and its size
      const r = Math.sqrt(hash01(i * 12.9898 + 1.3))
      const t = hash01(i * 78.233 + 4.1) * TAU
      a.set([Math.cos(t) * r, Math.sin(t) * r, hash01(i * 37.719 + 2.7), hash01(i * 91.17 + 7.9)], i * 4)
      b.set([hash01(i * 53.11 + 3.3), 0.6 + hash01(i * 17.31 + 5.5) * 0.8], i * 2)
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(a, 4))
    geo.setAttribute('aMore', new THREE.InstancedBufferAttribute(b, 2))
    geo.instanceCount = DROPS
    const mat = shader(
      {
        uRain: uniform(new THREE.Color(ink.rain)),
        uSnowC: uniform(new THREE.Color(ink.snow)),
        uCentre: uniform(new THREE.Vector3(frame.cx, 0, frame.cz)),
        uRadius: uniform(frame.ring + 1),
        uTop: uniform(8),
        uBox: uniform(new THREE.Vector4(...frame.box)),
        uWind: uniform(new THREE.Vector3()),
        uAmount: uniform(0),
        uSnow: uniform(0),
        uHail: uniform(0),
        uT: uniform(0),
        uA: uniform(0),
      },
      (u) => {
        const s = attribute('aSeed', 'vec4')
        const m = attribute('aMore', 'vec2')
        const q = positionGeometry.xy
        const isSnow = N.step(s.w, u.uSnow)
        const isHail = isSnow.mul(u.uHail)
        const flake = isSnow.mul(oneMinus(isHail))
        // metres a second: rain falls fast, hail nearly as fast, snow slowly
        const speed = mix(mix(float(8.5), float(1.1), flake), float(6.5), isHail).mul(m.y.mul(0.25).add(0.85))
        const life = fract(s.z.add(u.uT.mul(speed).div(u.uTop)))
        const drop = life.mul(u.uTop)
        // the wind carries what falls: rain slants, snow drifts far and sways
        const carry = mix(float(0.18), float(0.75), flake)
        const sway = vec3(sin(u.uT.mul(1.3).add(s.z.mul(40))), 0, cos(u.uT.mul(1.1).add(s.w.mul(30)))).mul(flake.mul(0.3))
        const at = u.uCentre
          .add(vec3(s.x, 0, s.y).mul(u.uRadius))
          .add(vec3(0, u.uTop.sub(drop), 0))
          // carried from upwind, so the fall is centred on the home whatever the wind
          .add(u.uWind.mul(drop.sub(u.uTop.mul(0.5)).div(speed)).mul(carry))
          .add(sway)
        // a rain streak lies along its fall, turned to the camera; a flake or a pellet faces it
        const vel = normalize(vec3(0, speed.negate(), 0).add(u.uWind.mul(carry)))
        const across = normalize(cross(vel, cameraPosition.sub(at)))
        const streak = at.add(vel.mul(q.y.mul(0.55))).add(across.mul(q.x.mul(0.022)))
        const size = mix(float(0.09), float(0.055), isHail).mul(m.y)
        const mvRain = cameraViewMatrix.mul(vec4(streak, 1))
        const mvFlake = cameraViewMatrix.mul(vec4(at, 1)).add(vec4(q.mul(size), 0, 0))
        const mv = mix(mvRain, mvFlake, isSnow)
        const vSnow = varying(isSnow)
        const vLife = varying(life)
        // none falls inside the home: its rooms are open to the view, not to the sky
        const outside = oneMinus(N.step(u.uBox.x, at.x).mul(N.step(at.x, u.uBox.z)).mul(N.step(u.uBox.y, at.z)).mul(N.step(at.z, u.uBox.w)))
        const vShow = varying(N.step(m.x, u.uAmount).mul(outside))
        const vQ = varying(q)
        // a streak: thin, brighter at its head; a flake: a soft round dot
        const rainA = oneMinus(abs(vQ.x).mul(2)).mul(smoothstep(-0.5, 0.35, vQ.y)).mul(0.55)
        const flakeA = oneMinus(smoothstep(0.18, 0.5, length(vQ)))
        const ends = smoothstep(0, 0.08, vLife).mul(oneMinus(smoothstep(0.92, 1, vLife)))
        return {
          vertex: cameraProjectionMatrix.mul(mv),
          color: mix(u.uRain, u.uSnowC, vSnow),
          opacity: mix(rainA, flakeA, vSnow).mul(ends).mul(vShow).mul(u.uA),
        }
      },
      { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: ink.blend },
    )
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = 8
    return { mesh, mat }
  }, [frame, ink])
  useEffect(() => () => {
    mesh.geometry.dispose()
    mat.dispose()
  }, [mesh, mat])
  useFrame((st, dt) => {
    const u = mat.uniforms
    k.current = approach(k.current, fall.amount > 0 ? 1 : 0, dt, 1.2)
    u.uA.value = k.current * (ink.blend === THREE.AdditiveBlending ? 0.85 : 0.9)
    u.uT.value = st.clock.elapsedTime
    // from the clouds' base over the roof
    u.uTop.value = approach(u.uTop.value as number, roof.current + 3, dt, 2)
    if (fall.amount > 0) {
      u.uAmount.value = approach(u.uAmount.value as number, fall.amount, dt, 1.5)
      u.uSnow.value = fall.snow
      u.uHail.value = fall.hail
    }
    u.uWind.value.set(dir[0] * ms, 0, dir[1] * ms)
    mesh.visible = k.current > 0.005
  })
  return <primitive object={mesh} />
}

/* ---------------- clouds ---------------- */

const PUFFS = 9

/** Clouds over the home as outlined symbols, in the compass's ink, drifting with the wind: as many
    as the sky's cover. Each is a few round lobes on a flat base, drawn as a rim and a faint fill. */
function Clouds({ frame, roof, dir, ms, cover, ink }: { frame: Frame; roof: Roof; dir: [number, number]; ms: number; cover: number; ink: Ink }) {
  const k = useRef(0)
  const run = useRef(0)
  const { mesh, mat } = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1)
    const geo = new THREE.InstancedBufferGeometry()
    geo.index = plane.index
    geo.setAttribute('position', plane.getAttribute('position'))
    geo.setAttribute('uv', plane.getAttribute('uv'))
    const seeds = new Float32Array(PUFFS * 4)
    for (let i = 0; i < PUFFS; i++) {
      const h = (n: number) => hash01((i + 3) * n + 0.5)
      // x: across the wind; y: phase along it; z: size; w: the cover from which it shows
      seeds.set([h(12.9898) * 2 - 1, h(78.233), 0.7 + h(37.719) * 0.6, (i + 1) / (PUFFS + 1)], i * 4)
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4))
    geo.instanceCount = PUFFS
    const mat = shader(
      {
        uColor: uniform(new THREE.Color(ink.cloud)),
        uCentre: uniform(new THREE.Vector3(frame.cx, frame.clouds, frame.cz)),
        uDir: uniform(new THREE.Vector3(dir[0], 0, dir[1])),
        uHalf: uniform(frame.ring + 6),
        uWide: uniform(frame.ring + 2),
        uSize: uniform(Math.max(2.2, frame.span * 0.24)),
        uRun: uniform(0),
        uCover: uniform(0),
        uA: uniform(0),
      },
      (u) => {
        const s = attribute('aSeed', 'vec4')
        const side = vec3(u.uDir.z.negate(), 0, u.uDir.x)
        const f = fract(s.y.add(u.uRun.div(u.uHalf.mul(2))))
        const centre = u.uCentre.add(u.uDir.mul(f.mul(2).sub(1).mul(u.uHalf))).add(side.mul(s.x.mul(u.uWide))).add(vec3(0, s.x.mul(1.2), 0))
        // a billboard: the corner is offset in view space, so the puff always faces the camera
        const mv = cameraViewMatrix.mul(vec4(centre, 1))
        const corner = vec3(positionGeometry.x.mul(1.8), positionGeometry.y, 0).mul(u.uSize).mul(s.z)
        const q = varying(positionGeometry.xy)
        const vF = varying(f)
        const vShow = varying(smoothstep(s.w.sub(0.08), s.w, u.uCover))
        // round lobes as one smooth field, well inside the quad; the cloud is where it passes 0.5
        const lobe = (x: number, y: number, r: number) => {
          const d = q.sub(N.vec2(x, y))
          return N.exp(d.dot(d).div(r * r).negate())
        }
        const field = lobe(-0.21, -0.06, 0.13).add(lobe(0.0, 0.04, 0.17)).add(lobe(0.2, -0.05, 0.12)).add(lobe(0.02, -0.1, 0.15))
        const base = -0.17
        const above = smoothstep(base - 0.006, base + 0.006, q.y)
        const inside = smoothstep(0.47, 0.53, field).mul(above)
        const core = smoothstep(0.6, 0.66, field).mul(smoothstep(base + 0.015, base + 0.027, q.y))
        const rim = clamp(inside.sub(core), 0, 1)
        const ends = smoothstep(0, 0.15, vF).mul(oneMinus(smoothstep(0.85, 1, vF)))
        return {
          vertex: cameraProjectionMatrix.mul(vec4(mv.xyz.add(corner), 1)),
          color: u.uColor,
          opacity: rim.add(inside.mul(0.1)).mul(ends).mul(vShow).mul(u.uA),
        }
      },
      { transparent: true, depthWrite: false, blending: ink.blend },
    )
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = 7
    return { mesh, mat }
  }, [frame, ink])
  useEffect(() => () => {
    mesh.geometry.dispose()
    mat.dispose()
  }, [mesh, mat])
  useFrame((_, dt) => {
    k.current = approach(k.current, 1, dt, 1)
    run.current += dt * (0.25 + Math.min(ms, 20) * 0.12)
    const u = mat.uniforms
    u.uDir.value.set(dir[0], 0, dir[1])
    u.uRun.value = run.current
    u.uCover.value = approach(u.uCover.value as number, cover, dt, 1)
    u.uA.value = k.current * (ink.blend === THREE.AdditiveBlending ? 0.7 : 0.75)
    // over the roof whatever the floor shown: a cloud's base sits under its centre by up to a third of
    // its size, and the clouds bob ±1.2 m, so they keep that much clear of the roofline
    const size = u.uSize.value as number
    u.uCentre.value.y = approach(u.uCentre.value.y, roof.current + 1.2 + size * 0.3 + 2.5, dt, 2)
  })
  return <primitive object={mesh} />
}

/* ---------------- the compass ring ---------------- */

/** A thin ring on the ground round the home: a tick every 15°, a notch at north, and the wind's
    quarter lit where it blows from, breathing with it. One quad; the ring is drawn in its shader. */
function Compass({ frame, ink, northRotation, windFrom }: { frame: Frame; ink: Ink; northRotation: number; windFrom: number | null }) {
  const outer = frame.ring + 1.2
  const mat = useMemo(
    () =>
      shader(
        {
          uRing: uniform(new THREE.Color(ink.ring)),
          uMark: uniform(new THREE.Color(ink.mark)),
          uR: uniform(frame.ring),
          uOuter: uniform(outer),
          uNorth: uniform(northRotation),
          uWind: uniform(0),
          uHasWind: uniform(0),
          uT: uniform(0),
          uA: uniform(ink.blend === THREE.AdditiveBlending ? 0.38 : 0.95),
        },
        (u) => {
          // metres from the centre, in plan axes (x, z), the quad lying flat
          const p = uv().sub(0.5).mul(2).mul(u.uOuter)
          const r = length(p)
          const heading = wrap(atan(p.x, p.y).sub(u.uNorth))
          const band = (a: number, b: number) => smoothstep(a - 0.03, a, r.sub(u.uR)).mul(oneMinus(smoothstep(b, b + 0.03, r.sub(u.uR))))
          const ring = band(-0.02, 0.02)
          // ticks a fixed few centimetres wide, whatever the ring's size: arc length to the nearest mark
          const near = (n: number) => abs(fract(heading.mul(n / TAU).add(0.5)).sub(0.5)).mul(TAU / n).mul(r)
          const tick = smoothstep(0.03, 0.012, near(24)).mul(band(0.06, 0.3))
          const major = smoothstep(0.04, 0.018, near(4)).mul(band(0.06, 0.5))
          // north: a small wedge pointing out
          const outN = r.sub(u.uR).sub(0.1)
          const north = smoothstep(0.02, 0, abs(heading).mul(r).sub(oneMinus(clamp(outN.div(0.7), 0, 1)).mul(0.28)))
            .mul(smoothstep(-0.02, 0.02, outN))
            .mul(oneMinus(smoothstep(0.68, 0.72, outN)))
          // the wind's quarter: an arc on the ring, brightest where it comes from, pulsing
          const off = abs(wrap(heading.sub(u.uWind)))
          const arc = oneMinus(smoothstep(0.05, 0.42, off)).mul(band(-0.06, 0.12)).mul(u.uHasWind)
          const pulse = sin(u.uT.mul(1.6).sub(off.mul(9))).mul(0.25).add(0.75)
          const ink2 = max(ring.mul(0.7), max(tick.mul(0.55), major.mul(0.85)))
          const mark = max(north, arc.mul(pulse))
          return { color: mix(u.uRing, u.uMark, clamp(mark.mul(2), 0, 1)), opacity: min(max(ink2, mark), 1).mul(u.uA) }
        },
        { transparent: true, depthWrite: false, blending: ink.blend },
      ),
    [frame, outer, ink, northRotation],
  )
  useFrame((st) => {
    const u = mat.uniforms
    u.uT.value = st.clock.elapsedTime
    u.uHasWind.value = windFrom == null ? 0 : 1
    if (windFrom != null) u.uWind.value = (windFrom * Math.PI) / 180
  })
  return (
    <mesh position={[frame.cx, 0.03, frame.cz]} rotation-x={-Math.PI / 2} material={mat} renderOrder={4}>
      <planeGeometry args={[outer * 2, outer * 2]} />
    </mesh>
  )
}

/* ---------------- the air ---------------- */

const MOTES = 320

/** The air outside as a haze in its band's colour (green when good, through yellow and orange to
    purple): a soft drifting layer on the ground round the home, thicker the worse the air, and fine
    motes hanging in it up to the roof, carried by the wind. Two meshes; motion in the shaders. */
function AirHaze({ frame, roof, aqi, dir, ms, ink }: { frame: Frame; roof: Roof; aqi: number; dir: [number, number]; ms: number; ink: Ink }) {
  const k = useRef(0)
  const outer = frame.ring + 1.2
  const additive = ink.blend === THREE.AdditiveBlending
  const { ground, motes, gMat, mMat } = useMemo(() => {
    const common = {
      uColor: uniform(new THREE.Color('#22c55e')),
      uCentre: uniform(new THREE.Vector3(frame.cx, 0, frame.cz)),
      uBox: uniform(new THREE.Vector4(...frame.box)),
      uWind: uniform(new THREE.Vector3()),
      uDensity: uniform(0),
      uT: uniform(0),
    }
    // how far a point (x, z) stands outside the home's footprint, metres
    const outside = (x: Node, z: Node) =>
      length(N.vec2(max(max(common.uBox.x.sub(x), x.sub(common.uBox.z)), 0), max(max(common.uBox.y.sub(z), z.sub(common.uBox.w)), 0)))

    // the ground layer: one quad flat on the ground, a slow drifting pattern of thicker and thinner air
    const groundMat = shader(
      { ...common, uOuter: uniform(outer), uA: uniform(0) },
      (u) => {
        const p = uv().sub(0.5).mul(2).mul(u.uOuter)
        const wx = u.uCentre.x.add(p.x)
        const wz = u.uCentre.z.sub(p.y)
        const q = N.vec2(wx, wz).sub(N.vec2(u.uWind.x, u.uWind.z).mul(u.uT.mul(0.12)))
        const n = sin(q.x.mul(0.55).add(sin(q.y.mul(0.43).add(u.uT.mul(0.05))).mul(1.6)))
          .add(sin(q.y.mul(0.71).add(sin(q.x.mul(0.37)).mul(1.3))))
          .mul(0.25)
          .add(0.5)
        const fade = oneMinus(smoothstep(u.uOuter.mul(0.55), u.uOuter, length(p)))
        const clear = smoothstep(0.2, 1.6, outside(wx, wz))
        return { color: u.uColor, opacity: min(u.uDensity.mul(n.mul(0.6).add(0.4)).mul(fade).mul(clear).mul(u.uA).mul(0.5), 0.8) }
      },
      { transparent: true, depthWrite: false, blending: ink.blend },
    )
    const groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(outer * 2, outer * 2), groundMat)
    groundMesh.rotation.x = -Math.PI / 2
    groundMesh.position.set(frame.cx, 0.05, frame.cz)
    groundMesh.renderOrder = 9

    // the motes: a point each, wrapping round a square over the home as the wind carries them
    const seeds = new Float32Array(MOTES * 4)
    for (let i = 0; i < MOTES; i++) seeds.set([hash01(i * 12.9898 + 0.7), hash01(i * 78.233 + 1.9), hash01(i * 37.719 + 3.1), hash01(i * 91.17 + 5.3)], i * 4)
    const moteMat = shader(
      { ...common, uR: uniform(frame.ring), uHigh: uniform(6), uSize: uniform(4), uA: uniform(0) },
      (u) => {
        const s = attribute('aSeed', 'vec4')
        const drift = N.vec2(u.uWind.x, u.uWind.z).mul(u.uT.mul(0.18)).div(u.uR.mul(2))
        const f = fract(N.vec2(s.x, s.y).add(drift)).mul(2).sub(1)
        const wob = N.vec2(sin(u.uT.mul(0.4).add(s.z.mul(31))), cos(u.uT.mul(0.33).add(s.w.mul(27)))).mul(0.25)
        const x = u.uCentre.x.add(f.x.mul(u.uR)).add(wob.x)
        const z = u.uCentre.z.add(f.y.mul(u.uR)).add(wob.y)
        // lower air is thicker: more of them near the ground
        const y = pow(s.z, float(1.6)).mul(u.uHigh).add(0.15).add(sin(u.uT.mul(0.5).add(s.w.mul(40))).mul(0.2))
        const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(x, y, z, 1)))
        const vShow = varying(N.step(s.w, u.uDensity).mul(oneMinus(smoothstep(0.8, 1, length(f)))).mul(smoothstep(0.1, 0.6, outside(x, z))))
        const vTw = varying(sin(u.uT.mul(1.3).add(s.x.mul(60))).mul(0.3).add(0.7))
        const dot = oneMinus(smoothstep(0.15, 0.5, length(pointCoord())))
        return { vertex: pointQuad(clip, u.uSize), color: u.uColor, opacity: dot.mul(vShow).mul(vTw).mul(u.uA) }
      },
      { transparent: true, depthWrite: false, blending: ink.blend },
    )
    const moteMesh = new THREE.Mesh(quadPoints(MOTES, { aSeed: new THREE.InstancedBufferAttribute(seeds, 4) }), moteMat)
    moteMesh.frustumCulled = false
    moteMesh.renderOrder = 8
    return { ground: groundMesh, motes: moteMesh, gMat: groundMat, mMat: moteMat }
  }, [frame, outer, ink])
  useEffect(() => () => {
    for (const m of [ground, motes]) {
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
  }, [ground, motes])

  const band = aqiBand(aqi)
  // on the paper theme a deeper shade, as the rest of its ink, so a light haze still shows
  const target = useMemo(() => (additive ? new THREE.Color(band.color) : new THREE.Color(band.color).multiplyScalar(0.7)), [band.color, additive])
  useFrame((st, dt) => {
    k.current = approach(k.current, 1, dt, 1)
    // the two share their colour, density, time and wind; each has its own strength
    const g = gMat.uniforms
    const m = mMat.uniforms
    g.uColor.value.lerp(target, Math.min(1, dt * 2))
    g.uDensity.value = approach(g.uDensity.value as number, aqiDensity(aqi), dt, 1)
    g.uT.value = st.clock.elapsedTime
    g.uWind.value.set(dir[0] * Math.max(ms, 0.6), 0, dir[1] * Math.max(ms, 0.6))
    g.uA.value = k.current * (additive ? 0.7 : 2.6)
    m.uA.value = k.current * (additive ? 0.75 : 1)
    m.uSize.value = additive ? 4 : 5
    m.uHigh.value = approach(m.uHigh.value as number, roof.current + 1.5, dt, 2)
  })
  return (
    <>
      <primitive object={ground} />
      <primitive object={motes} />
    </>
  )
}

/* ---------------- the weather tag ---------------- */

/** The weather over the home, as a room tag: its icon, the temperature, the wind and the humidity. */
function WeatherTag({ frame, roof, weather, air, night }: { frame: Frame; roof: Roof; weather: HassEntity | undefined; air: Air | null; night: boolean }) {
  const group = useRef<THREE.Group>(null)
  // just over the roof, under the clouds
  useFrame((_, dt) => {
    if (group.current) group.current.position.y = approach(group.current.position.y, roof.current + 1.6, dt, 2)
  })
  const a = weather?.attributes ?? {}
  const t = Number(a.temperature)
  const bearing = Number(a.wind_bearing)
  const speed = Number(a.wind_speed)
  const unit = String(a.wind_speed_unit ?? '')
  return (
    <group ref={group} position={[frame.cx, roof.current + 1.6, frame.cz]}>
    <Html center zIndexRange={[14, 0]} pointerEvents="none">
      <span className="pointer-events-none flex select-none items-center gap-2 whitespace-nowrap rounded-full border border-border/60 bg-background/80 py-1 pr-3 pl-1.5 font-medium text-[13px] text-foreground shadow-sm backdrop-blur">
        {weather && <WeatherConditionIcon state={weather.state} nightTime={night} size={22} />}
        {Number.isFinite(t) && <b className="font-semibold tabular-nums">{Math.round(t)}°</b>}
        {Number.isFinite(bearing) && Number.isFinite(speed) && (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {compassPoint(bearing)} {Math.round(speed)} {unit}
          </span>
        )}
        {typeof a.humidity === 'number' && <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{Math.round(a.humidity)}%</span>}
        {air && (
          <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums" title={`Air quality: ${aqiBand(air.aqi).label}`}>
            <i aria-hidden="true" className="size-2 rounded-full" style={{ background: aqiBand(air.aqi).color }} />
            AQI {Math.round(air.aqi)}
          </span>
        )}
      </span>
    </Html>
    </group>
  )
}
