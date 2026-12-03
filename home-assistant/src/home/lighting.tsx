import { type AnyNodeId, sceneRegistry, useInteractive } from '@pascal-app/core'
import { useItemLightPool } from '@pascal-app/viewer'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import * as THREE from 'three'

/* The home's lamps, lit for what Home Assistant says and nothing more.

   Without daylight, Pascal turns every catalog lamp on in a dark theme and mounts a fixed pool for
   them: 16 point lights, plus two shadowed point and spot pairs as soon as one lamp casts shadows.
   They stay mounted at intensity 0 when unused, and every light lengthens every lit material's
   shader. Here Pascal's pool stands down (it does so for a canvas marked as baked), lamps not linked
   to Home Assistant stay off, and a few unshadowed point lights go to the linked lamps that are on
   and nearest the view, together with the template's own lights for Home Assistant light entities. */

/** How many lamps shine at once. The count never changes: a new light count recompiles every material. */
const SLOTS = 4
/** How often (seconds) the slots are handed out again; a camera move does it at once. */
const REASSIGN = 0.25
/** Nearer than this (metres squared) a lamp counts as this near, so one at the eye cannot win alone. */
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

/**
 * @param keep the graph node ids Home Assistant drives: only their catalog lamps may shine.
 */
export function LampLights({ keep }: { keep: ReadonlySet<string> }) {
  const scene = useThree((s) => s.scene)
  const keepRef = useRef(keep)
  keepRef.current = keep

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

  const lights = useRef<(THREE.PointLight | null)[]>([])
  const held = useRef<(LampSource | null)[]>(Array.from({ length: SLOTS }, () => null))
  const timer = useRef(0)
  const last = useRef({ at: new THREE.Vector3(Number.NaN, 0, 0), dir: new THREE.Vector3() })
  const scratch = useRef({ at: new THREE.Vector3(), dir: new THREE.Vector3(), pos: new THREE.Vector3(), frustum: new THREE.Frustum(), m: new THREE.Matrix4(), sphere: new THREE.Sphere() })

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
      held.current = pick(camera)
    }
    const dt = Math.min(delta, 0.1)
    held.current.forEach((source, i) => {
      const light = lights.current[i]
      if (!light) return
      const want = source && source.position(light.position) ? Math.max(0, source.intensity()) : 0
      if (source) {
        light.color.set(source.color)
        light.distance = source.distance
        light.decay = source.decay ?? 2
      }
      light.intensity = THREE.MathUtils.lerp(light.intensity, want, Math.min(1, dt * 12))
      if (want <= 0 && light.intensity < 0.01) light.intensity = 0
    })
  }, 0)

  /** The lamps that are on and add most to the view, brightest over nearest first. */
  function pick(camera: THREE.Camera): (LampSource | null)[] {
    const s = scratch.current
    camera.updateMatrixWorld()
    s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    s.frustum.setFromProjectionMatrix(s.m)
    const ranked: { source: LampSource; score: number }[] = []
    const consider = (source: LampSource) => {
      const intensity = source.intensity()
      if (intensity <= 0 || !source.position(s.pos)) return
      const reach = source.distance > 0 ? source.distance : Math.sqrt(intensity / 0.01)
      if (!s.frustum.intersectsSphere(s.sphere.set(s.pos, reach))) return
      ranked.push({ source, score: intensity / Math.max(s.pos.distanceToSquared(s.at), MIN_DISTANCE_SQ) })
    }
    for (const reg of useItemLightPool.getState().registrations.values()) {
      if (!keepRef.current.has(reg.nodeId) || !reg.isEligible()) continue
      if (!shown(sceneRegistry.nodes.get(reg.nodeId as AnyNodeId))) continue
      consider(catalogLamp(reg))
    }
    for (const source of ownLamps.values()) consider(source)
    ranked.sort((a, b) => b.score - a.score)
    const wanted = ranked.slice(0, SLOTS).map((r) => r.source)
    // a lamp that holds a slot keeps it (no flicker as the order shifts); newcomers take free ones
    const next: (LampSource | null)[] = held.current.map((h) => (h && wanted.some((w) => w.key === h.key) ? wanted.find((w) => w.key === h.key)! : null))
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
const catalogLamps = new WeakMap<Registration, LampSource>()
/** A Pascal catalog lamp as the pool reads it (a spot shines as a point light). */
function catalogLamp(reg: Registration): LampSource {
  let source = catalogLamps.get(reg)
  if (!source) {
    source = { key: reg.key, color: reg.color, distance: reg.distance, position: (out) => reg.getWorldPosition(out), intensity: () => reg.getIntensity() }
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
