import { type AnyNodeId, sceneRegistry, useInteractive } from '@pascal-app/core'
import { useItemLightPool, useViewer } from '@pascal-app/viewer'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { float, instancedDynamicBufferAttribute, mrt, output, smoothstep, uv, vec4 } from 'three/tsl'
import { SpriteNodeMaterial } from 'three/webgpu'

/* The home's lamps, lit for what Home Assistant says and nothing more.

   Without daylight, Pascal turns every catalog lamp on in a dark theme and mounts a fixed pool for
   them: 16 point lights, plus two shadowed point and spot pairs as soon as one lamp casts shadows.
   They stay mounted at intensity 0 when unused, and every light lengthens every lit material's
   shader. Here Pascal's pool stands down (it does so for a canvas marked as baked), and lamps not
   linked to Home Assistant stay off.

   The linked lamps that are on still all show:
   - each one glows at its bulb: one instanced sprite for all of them, a single draw, no light;
   - lamps near one another (a kitchen's row of downlights) are lit as one light at their middle,
     as bright as all of them, so a room of six takes one slot, not six;
   - the few slots go to the groups that add most to the view. */

/** How many lights shine at once. The count never changes: a new light count recompiles every material. */
const SLOTS = 6
/** Lamps this near one another (metres, across the floor) are lit as one light. */
const MERGE = 2.6
/** ...when on the same storey: this near in height. */
const MERGE_HEIGHT = 1.5
/** How often (seconds) the slots are handed out again; a camera move does it at once. */
const REASSIGN = 0.25
/** Nearer than this (metres squared) a light counts as this near, so one at the eye cannot win alone. */
const MIN_DISTANCE_SQ = 0.25
/** At most this many glows. */
const GLOW_CAPACITY = 256
/** A glow's size (metres across) for a lamp whose catalog entry gives none. */
const GLOW_SIZE = 0.22
/** Strength 1 is a lamp's plain halo at night, read against tone-mapped light colours. */
const GLOW_GAIN = 3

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
  /** Its fully-on intensity, so its glow dims with it; no glow without it. */
  peak?: number
  glow?: { size: number; strength?: number }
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

/** An on lamp, read once per hand-out. */
type Lit = { source: LampSource; at: THREE.Vector3; intensity: number }

/**
 * @param keep the graph node ids Home Assistant drives: only their catalog lamps may shine.
 */
export function LampLights({ keep }: { keep: ReadonlySet<string> }) {
  const scene = useThree((s) => s.scene)
  const keepRef = useRef(keep)
  keepRef.current = keep
  const dark = useViewer((s) => s.sceneAppearance.appearance === 'dark')

  // Pascal's own pool stands down on this canvas, as it does where a bake owns the lights
  useLayoutEffect(() => {
    useItemLightPool.getState().setBakedCanvas(scene, true)
    return () => useItemLightPool.getState().setBakedCanvas(scene, false)
  }, [scene])

  // Lamps start off and stay off: the viewer turns them all on with a dark theme. A linked lamp
  // follows its device again at once (PascalItemSync puts its controls back).
  useEffect(() => {
    const off = () => {
      if (useInteractive.getState().lampDefault) useInteractive.getState().setLampDefault(false, true)
    }
    off()
    return useInteractive.subscribe(off)
  }, [])

  const glows = useMemo(createGlows, [])
  useEffect(() => () => glows.dispose(), [glows])

  const lights = useRef<(THREE.PointLight | null)[]>([])
  const held = useRef<(Group | null)[]>(Array.from({ length: SLOTS }, () => null))
  const timer = useRef(0)
  const last = useRef({ at: new THREE.Vector3(Number.NaN, 0, 0), dir: new THREE.Vector3() })
  const scratch = useRef({ at: new THREE.Vector3(), dir: new THREE.Vector3(), pos: new THREE.Vector3(), frustum: new THREE.Frustum(), m: new THREE.Matrix4(), sphere: new THREE.Sphere(), color: new THREE.Color() })

  useFrame(({ camera }, delta) => {
    const s = scratch.current
    camera.getWorldPosition(s.at)
    camera.getWorldDirection(s.dir)
    const lit = gather()
    timer.current -= delta
    const moved = s.at.distanceTo(last.current.at) > 0.5 || !(s.dir.dot(last.current.dir) > 0.995)
    if (timer.current <= 0 || moved) {
      timer.current = REASSIGN
      last.current.at.copy(s.at)
      last.current.dir.copy(s.dir)
      held.current = assign(rank(camera, merge(lit)))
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
    placeGlows(lit)
  }, 0)

  /** Every linked lamp that is on and drawn, and the template's own lights that are on. */
  function gather(): Lit[] {
    const lit: Lit[] = []
    const add = (source: LampSource) => {
      const intensity = source.intensity()
      const at = new THREE.Vector3()
      if (intensity > 0 && source.position(at)) lit.push({ source, at, intensity })
    }
    for (const reg of useItemLightPool.getState().registrations.values()) {
      if (!keepRef.current.has(reg.nodeId) || !reg.isEligible()) continue
      if (!shown(sceneRegistry.nodes.get(reg.nodeId as AnyNodeId))) continue
      add(catalogLamp(reg))
    }
    for (const source of ownLamps.values()) add(source)
    return lit
  }

  /** Lamps near one another as one light, brightest lamp first (its key names the group). */
  function merge(lit: Lit[]): Group[] {
    const groups: (Group & { members: Lit[] })[] = []
    for (const lamp of [...lit].sort((a, b) => b.intensity - a.intensity)) {
      const near = groups.find((g) => Math.abs(g.members[0]!.at.y - lamp.at.y) < MERGE_HEIGHT && Math.hypot(g.members[0]!.at.x - lamp.at.x, g.members[0]!.at.z - lamp.at.z) < MERGE)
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

  /** A glow at the bulb of every lamp that is on, in its colour and as bright as it is. */
  function placeGlows(lit: Lit[]) {
    const c = scratch.current.color
    let count = 0
    for (const { source, at, intensity } of lit) {
      if (!source.peak || count >= GLOW_CAPACITY) continue
      const level = Math.min(1, intensity / source.peak)
      c.set(source.color).multiplyScalar(GLOW_GAIN * (source.glow?.strength ?? 1) * level * (dark ? 1 : 0.35))
      glows.positions.setXYZ(count, at.x, at.y, at.z)
      glows.colors.setXYZ(count, c.r, c.g, c.b)
      glows.sizes.setX(count, source.glow?.size ?? GLOW_SIZE)
      count++
    }
    glows.sprite.count = count
    glows.sprite.visible = count > 0
    glows.positions.needsUpdate = true
    glows.colors.needsUpdate = true
    glows.sizes.needsUpdate = true
  }

  return (
    <>
      {Array.from({ length: SLOTS }, (_, i) => (
        <pointLight key={i} castShadow={false} intensity={0} ref={(el) => { lights.current[i] = el }} />
      ))}
      <primitive object={glows.sprite} />
    </>
  )
}

/** One instanced sprite for every glow: a soft disc, added over the scene, depth-tested at the bulb. */
function createGlows() {
  const positions = new THREE.InstancedBufferAttribute(new Float32Array(GLOW_CAPACITY * 3), 3)
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(GLOW_CAPACITY * 3), 3)
  const sizes = new THREE.InstancedBufferAttribute(new Float32Array(GLOW_CAPACITY), 1)
  for (const attribute of [positions, colors, sizes]) attribute.setUsage(THREE.DynamicDrawUsage)
  const material = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  material.positionNode = instancedDynamicBufferAttribute(positions)
  material.scaleNode = instancedDynamicBufferAttribute(sizes)
  material.colorNode = instancedDynamicBufferAttribute(colors, 'vec3')
  const falloff = smoothstep(float(1), float(0), uv().sub(0.5).length().mul(2))
  material.opacityNode = falloff.mul(falloff)
  // nothing into the normals and diffuse colour the ink reads: the whole quad would be an edge there
  material.mrtNode = mrt({ output, diffuseColor: vec4(0), normal: vec4(0) })
  material.fog = false
  const sprite = new THREE.Sprite(material as unknown as THREE.SpriteMaterial)
  sprite.count = 0
  sprite.frustumCulled = false
  sprite.visible = false
  sprite.renderOrder = 10
  return { sprite, positions, colors, sizes, dispose: () => material.dispose() }
}

type Registration = ReturnType<typeof useItemLightPool.getState>['registrations'] extends Map<string, infer R> ? R : never
const catalogLamps = new WeakMap<Registration, LampSource>()
/** A Pascal catalog lamp as the pool reads it (a spot shines as a point light). */
function catalogLamp(reg: Registration): LampSource {
  let source = catalogLamps.get(reg)
  if (!source) {
    source = {
      key: reg.key, color: reg.color, distance: reg.distance, peak: reg.peak, glow: reg.glow,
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
