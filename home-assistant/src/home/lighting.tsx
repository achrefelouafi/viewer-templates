import { type AnyNodeId, sceneRegistry, useInteractive } from '@pascal-app/core'
import { isDaylightAtmosphere, useItemLightPool, useSceneAtmosphere } from '@pascal-app/viewer'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import * as THREE from 'three'

/* The home's lamps, lit for what Home Assistant says and nothing more.

   Without daylight, Pascal turns every catalog lamp on in a dark theme and mounts a fixed pool for
   them: 16 point lights, plus two shadowed point and spot pairs as soon as one lamp casts shadows.
   They stay mounted at intensity 0 when unused, and every light lengthens every lit material's
   shader. Here Pascal's pool stands down (it does so for a canvas marked as baked), and lamps not
   linked to Home Assistant stay off.

   The linked lamps that are on still all show, by the light they give and their fitting's own lit
   bulb (no halo drawn at the bulb: without a ceiling it floats in the air):
   - lamps near one another (a kitchen's row of downlights) are lit as one light at their middle,
     as bright as all of them, so a room of six takes one slot, not six; but where a bulb reports
     its colour, only lamps alike in colour merge: a red lamp beside a green one keeps its own
     light, or both would shine their mixed colour;
   - a linked lamp's own catalog bulb shines in its Home Assistant light's colour, not the model's;
   - the few slots go to the groups that add most to the view. */

/** How many lights shine at once. The count never changes: a new light count recompiles every material. */
const SLOTS = 6
/** Lamps this near one another (metres, across the floor) are lit as one light. */
const MERGE = 2.6
/** ...when on the same storey: this near in height. */
const MERGE_HEIGHT = 1.5
/** ...and this alike in colour: the distance between their hues at full strength (0..1.7). Warm
    whites of a few hundred kelvin apart merge; a coloured lamp does not merge with a white one. */
const MERGE_COLOUR = 0.3
/** How often (seconds) the slots are handed out again; a camera move does it at once. */
const REASSIGN = 0.25
/** Nearer than this (metres squared) a light counts as this near, so one at the eye cannot win alone. */
const MIN_DISTANCE_SQ = 0.25

/** A light the pool can give a slot to. */
export type LampSource = {
  key: string
  /** Its world position into `out`; false while it has none. */
  position: (out: THREE.Vector3) => boolean
  /** How bright it shines now (0: off). */
  intensity: () => number
  color: THREE.ColorRepresentation
  distance: number
  decay?: number
  /** The Pascal item it lights, when it is a linked lamp: that item's catalog bulb takes its colour... */
  nodeId?: string
  /** ...while this says the colour is the device's own (a dimmer reports none, and keeps the model's white). */
  reportsColour?: () => boolean
}

/** The template's own lights (one per Home Assistant light entity), beside Pascal's catalog lamps. */
const ownLamps = new Map<string, LampSource>()
export function registerLamp(source: LampSource): () => void {
  ownLamps.set(source.key, source)
  return () => {
    if (ownLamps.get(source.key) === source) ownLamps.delete(source.key)
  }
}

function shown(object: THREE.Object3D | undefined): boolean {
  for (let o: THREE.Object3D | null | undefined = object; o; o = o.parent) if (!o.visible) return false
  return Boolean(object)
}

/** Lamps lit as one light: where it shines from, how bright, how far, in what colour. */
type Group = { key: string; at: THREE.Vector3; intensity: number; distance: number; color: THREE.Color; decay: number }

/** An on lamp, read once per hand-out: `hue` is its colour at full strength, in sRGB, and
    `reported` whether that colour is the device's own rather than a guess (a dimmer, a model's white). */
type Lit = { source: LampSource; at: THREE.Vector3; intensity: number; hue: THREE.Color; reported: boolean }

/** A colour scaled so its strongest channel is 1, so only hue and saturation are compared. */
function hueOf(color: THREE.ColorRepresentation): THREE.Color {
  const c = new THREE.Color(color)
  const rgb = c.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace)
  const max = Math.max(rgb.r, rgb.g, rgb.b) || 1
  return c.setRGB(rgb.r / max, rgb.g / max, rgb.b / max, THREE.SRGBColorSpace)
}

/** Whether two lamps' colours are near enough to be lit as one light. Guessed whites always are:
    lamps that report no colour merge as they always have. */
function alike(a: Lit, b: Lit): boolean {
  if (!a.reported && !b.reported) return true
  const x = a.hue.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace)
  const y = b.hue.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace)
  return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b) < MERGE_COLOUR
}

/**
 * @param keep the graph node ids Home Assistant drives: only their catalog lamps may shine.
 */
export function LampLights({ keep }: { keep: ReadonlySet<string> }) {
  const scene = useThree((s) => s.scene)
  const keepRef = useRef(keep)
  keepRef.current = keep
  // Under Pascal's daylight the catalog lamps are lit as the editor's viewer lights them: its pool
  // hands them to the daylight rooms (no point lights; room glow, window spill, lit shades), and
  // Home Assistant still switches them. Only what that cannot show keeps a slot here.
  const daylight = isDaylightAtmosphere(useSceneAtmosphere())
  const daylightRef = useRef(daylight)
  daylightRef.current = daylight

  // Without daylight, Pascal's own pool stands down on this canvas, as it does where a bake owns the lights
  useLayoutEffect(() => {
    if (daylight) return
    useItemLightPool.getState().setBakedCanvas(scene, true)
    return () => useItemLightPool.getState().setBakedCanvas(scene, false)
  }, [scene, daylight])

  // ...and a linked lamp whose bulb reports a colour (a Hue bulb set to green) leaves Pascal's rooms,
  // which light it in the model's white: its colour shines from a slot here instead
  useEffect(() => {
    if (!daylight) return
    const wrap = () => {
      const pool = useItemLightPool.getState()
      for (const reg of pool.registrations.values()) {
        if ((reg as Registration & { [WRAPPED]?: true })[WRAPPED]) continue
        const nodeId = reg.nodeId
        pool.register({
          ...reg,
          [WRAPPED]: true,
          isEligible: () => !colouredNodes().has(nodeId) && reg.isEligible(),
        } as Registration)
      }
    }
    wrap()
    return useItemLightPool.subscribe(wrap)
  }, [daylight])

  // Lamps start off and stay off: the viewer turns them all on with a dark theme. A linked lamp
  // follows its device again at once (PascalItemSync puts its controls back).
  useEffect(() => {
    const off = () => {
      if (useInteractive.getState().lampDefault) useInteractive.getState().setLampDefault(false, true)
    }
    off()
    return useInteractive.subscribe(off)
  }, [])

  const lights = useRef<(THREE.PointLight | null)[]>([])
  const held = useRef<(Group | null)[]>(Array.from({ length: SLOTS }, () => null))
  const timer = useRef(0)
  const last = useRef({ at: new THREE.Vector3(Number.NaN, 0, 0), dir: new THREE.Vector3() })
  const scratch = useRef({ at: new THREE.Vector3(), dir: new THREE.Vector3(), pos: new THREE.Vector3(), frustum: new THREE.Frustum(), m: new THREE.Matrix4(), sphere: new THREE.Sphere(), color: new THREE.Color() })

  useFrame(({ camera }, delta) => {
    const s = scratch.current
    camera.getWorldPosition(s.at)
    camera.getWorldDirection(s.dir)
    timer.current -= delta
    const moved = s.at.distanceTo(last.current.at) > 0.5 || !(s.dir.dot(last.current.dir) > 0.995)
    if (timer.current <= 0 || moved) {
      timer.current = REASSIGN
      last.current.at.copy(s.at)
      last.current.dir.copy(s.dir)
      // the lamps are read only when the slots are handed out again, not on every frame
      held.current = assign(rank(camera, merge(gather())))
    }
    const dt = Math.min(delta, 0.1)
    held.current.forEach((group, i) => {
      const light = lights.current[i]
      if (!light) return
      if (group) {
        light.position.copy(group.at)
        light.color.copy(group.color)
        light.distance = group.distance
        light.decay = group.decay
      }
      const want = group?.intensity ?? 0
      light.intensity = THREE.MathUtils.lerp(light.intensity, want, Math.min(1, dt * 12))
      if (want <= 0 && light.intensity < 0.01) light.intensity = 0
    })
  }, 0)

  /** Every linked lamp that is on and drawn, and the template's own lights that are on. */
  function gather(): Lit[] {
    const lit: Lit[] = []
    const add = (source: LampSource, reported: boolean, color = source.color) => {
      const intensity = source.intensity()
      const at = new THREE.Vector3()
      if (intensity > 0 && source.position(at)) lit.push({ source: color === source.color ? source : { ...source, color }, at, intensity, hue: hueOf(color), reported })
    }
    // a linked lamp's catalog bulb shines in its light's colour (a Hue bulb set to red), not the model's warm white
    const colourOf = new Map<string, THREE.ColorRepresentation>()
    for (const source of ownLamps.values()) if (source.nodeId && source.reportsColour?.()) colourOf.set(source.nodeId, source.color)
    if (daylightRef.current) {
      // Pascal's rooms light the catalog lamps; here only a light with no catalog lamp of its own,
      // or one whose colour is the device's
      const catalog = new Set<string>()
      for (const reg of useItemLightPool.getState().registrations.values()) catalog.add(reg.nodeId)
      for (const source of ownLamps.values()) {
        const coloured = source.reportsColour?.() ?? false
        if (!source.nodeId || !catalog.has(source.nodeId) || coloured) add(source, coloured)
      }
      return lit
    }
    for (const reg of useItemLightPool.getState().registrations.values()) {
      if (!keepRef.current.has(reg.nodeId) || !reg.isEligible()) continue
      if (!shown(sceneRegistry.nodes.get(reg.nodeId as AnyNodeId))) continue
      const lamp = catalogLamp(reg)
      const colour = colourOf.get(reg.nodeId)
      add(lamp, colour !== undefined, colour ?? lamp.color)
    }
    for (const source of ownLamps.values()) add(source, source.reportsColour?.() ?? false)
    return lit
  }

  /** Lamps near one another and alike in colour as one light, brightest lamp first (its key names the group). */
  function merge(lit: Lit[]): Group[] {
    const groups: (Group & { members: Lit[] })[] = []
    for (const lamp of [...lit].sort((a, b) => b.intensity - a.intensity)) {
      const near = groups.find((g) => Math.abs(g.members[0]!.at.y - lamp.at.y) < MERGE_HEIGHT && Math.hypot(g.members[0]!.at.x - lamp.at.x, g.members[0]!.at.z - lamp.at.z) < MERGE && alike(g.members[0]!, lamp))
      if (near) near.members.push(lamp)
      else groups.push({ key: lamp.source.key, members: [lamp], at: new THREE.Vector3(), intensity: 0, distance: 0, color: new THREE.Color(0, 0, 0), decay: 2 })
    }
    for (const g of groups) {
      for (const m of g.members) {
        g.intensity += m.intensity
        g.at.addScaledVector(m.at, m.intensity)
        g.color.add(scratch.current.color.set(m.source.color).multiplyScalar(m.intensity))
      }
      g.at.divideScalar(g.intensity)
      g.color.multiplyScalar(1 / g.intensity)
      const spread = Math.max(...g.members.map((m) => m.at.distanceTo(g.at)))
      // a group reaches as far as its farthest-reaching lamp, from the farthest lamp
      const reach = Math.max(...g.members.map((m) => (m.source.distance > 0 ? m.source.distance : Math.sqrt(m.intensity / 0.01))))
      g.distance = g.members.every((m) => m.source.distance > 0) ? reach + spread : 0
      g.decay = g.members[0]!.source.decay ?? 2
    }
    return groups
  }

  /** The groups that add most to the view, most first. */
  function rank(camera: THREE.Camera, groups: Group[]): Group[] {
    const s = scratch.current
    camera.updateMatrixWorld()
    s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    s.frustum.setFromProjectionMatrix(s.m)
    return groups
      .filter((g) => s.frustum.intersectsSphere(s.sphere.set(g.at, g.distance > 0 ? g.distance : Math.sqrt(g.intensity / 0.01))))
      .map((g) => ({ g, score: g.intensity / Math.max(g.at.distanceToSquared(s.at), MIN_DISTANCE_SQ) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, SLOTS)
      .map(({ g }) => g)
  }

  /** A group that holds a slot keeps it (no flicker as the order shifts); newcomers take free ones. */
  function assign(wanted: Group[]): (Group | null)[] {
    const next = held.current.map((h) => (h && wanted.find((w) => w.key === h.key)) || null)
    for (const w of wanted) {
      if (next.some((n) => n?.key === w.key)) continue
      const free = next.indexOf(null)
      if (free >= 0) next[free] = w
    }
    return next
  }

  return (
    <>
      {Array.from({ length: SLOTS }, (_, i) => (
        <pointLight key={i} castShadow={false} intensity={0} ref={(el) => { lights.current[i] = el }} />
      ))}
    </>
  )
}

type Registration = ReturnType<typeof useItemLightPool.getState>['registrations'] extends Map<string, infer R> ? R : never
/** Marks a catalog lamp's registration once it follows `colouredNodes`. */
const WRAPPED = Symbol('home-lamp')
/** The Pascal lamps whose linked Home Assistant light reports its colour. */
function colouredNodes(): Set<string> {
  const out = new Set<string>()
  for (const source of ownLamps.values()) if (source.nodeId && source.reportsColour?.()) out.add(source.nodeId)
  return out
}
const catalogLamps = new WeakMap<Registration, LampSource>()
/** A Pascal catalog lamp as the pool reads it (a spot shines as a point light). */
function catalogLamp(reg: Registration): LampSource {
  let source = catalogLamps.get(reg)
  if (!source) {
    source = {
      key: reg.key, color: reg.color, distance: reg.distance,
      position: (out) => reg.getWorldPosition(out), intensity: () => reg.getIntensity(),
    }
    catalogLamps.set(reg, source)
  }
  return source
}

/** Seconds between gathering the shadow casters again. */
const CASTERS_EVERY = 0.4

/**
 * The key light's shadow map redraws only when it would change: the light or its frustum moved, or
 * a caster moved, appeared, vanished or changed shape (a door swinging, a cover rolling). An orbit
 * moves only the eye, so the map from the frame before is reused. Pascal re-renders it every frame
 * outside its daylight look; this runs after its lights (priority -1) and before the render.
 */
export function KeyShadowOnChange() {
  const casters = useRef<THREE.Mesh[]>([])
  const gathered = useRef(-1)
  const signature = useRef(Number.NaN)
  useFrame(({ scene, clock }) => {
    let key: THREE.DirectionalLight | null = null
    for (const child of scene.children) {
      if ((child as THREE.DirectionalLight).isDirectionalLight && child.castShadow) {
        key = child as THREE.DirectionalLight
        break
      }
    }
    if (!key) return
    const now = clock.elapsedTime
    if (now - gathered.current >= CASTERS_EVERY) {
      gathered.current = now
      casters.current.length = 0
      scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.castShadow) casters.current.push(o as THREE.Mesh)
      })
    }
    key.shadow.autoUpdate = false
    const h = shadowSignature(key, casters.current)
    if (h !== signature.current) {
      signature.current = h
      key.shadow.needsUpdate = true
    }
  }, 0)
  return null
}

/** A number that changes whenever the key's shadow map would (as Pascal's daylight sun does it). */
function shadowSignature(light: THREE.DirectionalLight, casters: THREE.Mesh[]): number {
  light.updateMatrixWorld()
  let h = light.shadow.mapSize.x + light.shadow.bias * 1e4 + light.shadow.normalBias * 1e3 + light.shadow.radius * 7 + light.shadow.intensity * 3
  const lm = light.matrixWorld.elements
  const pm = light.shadow.camera.projectionMatrix.elements
  const tm = light.target.matrixWorld.elements
  for (let i = 0; i < 16; i++) h += (i + 1) * (lm[i]! * 1.013 + pm[i]! * 0.917 + tm[i]! * 0.731)
  for (let i = 0; i < casters.length; i++) {
    const mesh = casters[i]!
    let on = mesh.castShadow
    for (let x: THREE.Object3D | null = mesh; x && on; x = x.parent) on = x.visible
    if (!on) continue
    const m = mesh.matrixWorld.elements
    const w = (i % 89) + 1
    h += w * (m[0]! + m[1]! * 2 + m[2]! * 3 + m[5]! * 5 + m[10]! * 7 + m[12]! * 11 + m[13]! * 13 + m[14]! * 17 + mesh.geometry.id * 0.019 + 0.5)
  }
  return h
}
