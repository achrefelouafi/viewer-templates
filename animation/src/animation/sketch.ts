import * as THREE from 'three'
import { attribute, clamp, float, mix, positionLocal, smoothstep, step, uniform, vec3 } from 'three/tsl'
import { LineBasicNodeMaterial } from 'three/webgpu'
import type { BuildElement } from './elements'
import { edgeSegments } from './NoirLook'
import type { SketchPlan } from './templates'

/**
 * The Night draft template's overlay, in the Noir look: the house's wireframe drawn line by line.
 * Each piece's real edges (the same ones the Noir look draws, `edgeSegments`) are joined end to end
 * as a hand would, and every line grows from its start to its end; once a piece is drawn its
 * frosted body fills in behind the ink and the ink fades into the Noir edges underneath. The
 * painting back to the rendered view at the end is `paint.ts`, played by `LookCurtain` (live) and
 * `FrameRecorder` (video).
 *
 * Every line of the whole run is one static line set: each segment carries where it starts, when
 * it is drawn and when its piece has filled in, and the shader does the rest; per frame only a
 * uniform changes. Like the other overlays: plain objects on the scene layer, single-sided node
 * materials, never raycast, added to the scene root, drawn in the scene so a video shows them.
 */

const NO_RAYCAST = () => {}

function quiet<T extends THREE.Object3D>(object: T, order: number): T {
  object.raycast = NO_RAYCAST
  object.frustumCulled = false
  object.renderOrder = order
  return object
}

// ---------------------------------------------------------------------------------------------
// The plan's strokes: a piece's wireframe, in the order a hand would join it

/** At most this many segments per piece (a dense model is thinned evenly), and in the whole run. */
const PIECE_SEGMENTS = 1600
export const RUN_SEGMENTS = 160000
/** Above this many segments a piece is ordered by height instead of joined end to end (that's O(n²)). */
const CHAIN_LIMIT = 500

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()

/**
 * The piece's wireframe at rest, in world space, as runs of joined segments: each run is a list of
 * points (x, y, z each) a hand draws through without lifting.
 */
export function pieceWire(element: BuildElement): Array<number[]> {
  const segments: number[] = []
  element.object.updateWorldMatrix(true, true)
  element.object.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry?.getAttribute('position')) return
    if (!mesh.visible && child !== element.object) return
    const lines = edgeSegments(mesh.geometry)
    for (let i = 0; i + 5 < lines.length; i += 6) {
      _a.set(lines[i]!, lines[i + 1]!, lines[i + 2]!).applyMatrix4(mesh.matrixWorld)
      _b.set(lines[i + 3]!, lines[i + 4]!, lines[i + 5]!).applyMatrix4(mesh.matrixWorld)
      segments.push(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z)
    }
  })
  let count = segments.length / 6
  if (count === 0) return []
  // A dense model: every n-th segment, so the drawing still covers all of it.
  let list: number[][] = []
  const stride = Math.max(1, count / PIECE_SEGMENTS)
  for (let k = 0; k < count; k += stride) {
    const i = Math.floor(k) * 6
    list.push(segments.slice(i, i + 6))
  }
  count = list.length

  if (count > CHAIN_LIMIT) {
    // Bottom up, and round the piece at each height.
    const cx = element.center.x
    const cz = element.center.z
    const key = (s: number[]) => Math.round(Math.min(s[1]!, s[4]!) * 10) * 100 + Math.atan2(s[2]! - cz, s[0]! - cx)
    list.sort((p, q) => key(p) - key(q))
    return list.map((s) => s)
  }

  // Joined end to end: from the last point drawn, the nearest end of any segment left, either way round.
  const runs: number[][] = []
  const used = new Uint8Array(count)
  let px = element.box.min.x
  let py = element.box.min.y
  let pz = element.box.min.z
  let run: number[] | null = null
  for (let n = 0; n < count; n++) {
    let best = -1
    let flip = false
    let bestD = Infinity
    for (let i = 0; i < count; i++) {
      if (used[i]) continue
      const s = list[i]!
      const d0 = (s[0]! - px) ** 2 + (s[1]! - py) ** 2 + (s[2]! - pz) ** 2
      const d1 = (s[3]! - px) ** 2 + (s[4]! - py) ** 2 + (s[5]! - pz) ** 2
      if (d0 < bestD) {
        bestD = d0
        best = i
        flip = false
      }
      if (d1 < bestD) {
        bestD = d1
        best = i
        flip = true
      }
    }
    used[best] = 1
    const s = list[best]!
    const [ax, ay, az, bx, by, bz] = flip ? [s[3]!, s[4]!, s[5]!, s[0]!, s[1]!, s[2]!] : s as [number, number, number, number, number, number]
    // Touching the last point: the same run, drawn on without a break.
    if (run && bestD < 1e-4) run.push(bx, by, bz)
    else {
      run = [ax, ay, az, bx, by, bz]
      runs.push(run)
    }
    px = bx
    py = by
    pz = bz
  }
  return runs
}

// ---------------------------------------------------------------------------------------------
// The overlay

export class SketchOverlay {
  readonly group = new THREE.Group()
  private readonly plan: SketchPlan
  private readonly time = uniform(0)
  private readonly materials: THREE.Material[] = []
  private readonly geometry = new THREE.BufferGeometry()

  constructor(plan: SketchPlan) {
    this.plan = plan
    this.group.name = 'animation-sketch'
    // The Noir look leaves it alone.
    this.group.userData = { __tourNoir: true }

    this.geometry.setAttribute('position', new THREE.BufferAttribute(plan.vertices, 3))
    this.geometry.setAttribute('origin', new THREE.BufferAttribute(plan.origins, 3))
    this.geometry.setAttribute('sketch', new THREE.BufferAttribute(plan.times, 3))
    if (plan.alphas) this.geometry.setAttribute('alpha', new THREE.BufferAttribute(plan.alphas, 1))
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const when: any = attribute('sketch', 'vec3')
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const origin: any = attribute('origin', 'vec3')
    const t = this.time
    // Each segment's far end runs out from its start while it is drawn.
    const along = clamp(t.sub(when.x).div(when.y.sub(when.x).max(1e-4)), 0, 1)
    const position = mix(origin, positionLocal, along)
    const drawn = step(when.x, t)
    // Wet ink glows warm for a moment, then cools to the wireframe's white and gives way to the
    // Noir edges as the piece fills in.
    const fresh = float(1).sub(smoothstep(when.y, when.y.add(0.6), t))
    // Down to `rest` (none by default) once its piece has filled in.
    const gone = mix(float(1), float(plan.rest ?? 0), smoothstep(when.z, when.z.add(0.6), t))
    const colour = (hex: string) => {
      const c = new THREE.Color(hex)
      return vec3(c.r, c.g, c.b)
    }
    const ink = new LineBasicNodeMaterial({ transparent: true, depthWrite: false })
    ink.positionNode = position
    ink.colorNode = mix(colour(plan.ink), colour(plan.fresh), fresh)
    // Each line's own opacity when the plan gives one (Draftsman's light hatching), else the plan's.
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const alpha: any = plan.alphas ? attribute('alpha', 'float') : float(plan.opacity)
    ink.opacityNode = drawn.mul(gone).mul(alpha)
    const through = new LineBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false })
    through.positionNode = position
    through.colorNode = colour(plan.ink)
    through.opacityNode = drawn.mul(gone).mul(alpha.div(Math.max(1e-3, plan.opacity)).mul(plan.through))
    this.materials.push(ink, through)
    this.group.add(quiet(new THREE.LineSegments(this.geometry, ink), 4))
    this.group.add(quiet(new THREE.LineSegments(this.geometry, through), 4))
  }

  update(time: number) {
    this.time.value = time
    this.group.visible = time >= this.plan.start - 0.1 && time < this.plan.inkEnd
  }

  dispose() {
    this.group.removeFromParent()
    this.geometry.dispose()
    for (const material of this.materials) material.dispose()
  }
}
