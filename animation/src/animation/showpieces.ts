import * as THREE from 'three'
import { float, instancedBufferAttribute, mix, smoothstep, uniform, vec3 } from 'three/tsl'
import { MeshBasicNodeMaterial, SpriteNodeMaterial } from 'three/webgpu'
import type { BuildElement } from './elements'
import type { BoardPlan, ScanPlan } from './templates'

/**
 * The overlays of the Model kit and Scan templates: the kit's sheet, and the scan's point cloud
 * and beam (Code build's conversation is HTML, `CodeChat.tsx`). Like the other overlays: plain objects on the scene layer,
 * single-sided node materials, never raycast, added to the scene root so the build's motion never
 * moves them, and drawn in the scene (not HTML) so a render to video shows them too.
 */

const NO_RAYCAST = () => {}
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)

function quiet<T extends THREE.Object3D>(object: T, order: number): T {
  object.raycast = NO_RAYCAST
  object.frustumCulled = false
  object.renderOrder = order
  return object
}

// ---------------------------------------------------------------------------------------------
// Model kit: the sheet the parts lie on

export class KitBoard {
  readonly group = new THREE.Group()
  private readonly material: MeshBasicNodeMaterial
  private readonly frame: MeshBasicNodeMaterial
  private readonly geometries: THREE.BufferGeometry[] = []
  private readonly plan: BoardPlan

  constructor(plan: BoardPlan) {
    this.plan = plan
    this.group.name = 'animation-kit-board'
    const width = plan.maxX - plan.minX
    const depth = plan.maxZ - plan.minZ
    const sheet = new THREE.PlaneGeometry(width, depth)
    sheet.rotateX(-Math.PI / 2)
    // The sprue frame: a border round the sheet, and a rail between each row of parts.
    const rails: THREE.BufferGeometry[] = []
    const bar = (x: number, z: number, w: number, d: number) => {
      const g = new THREE.PlaneGeometry(w, d)
      g.rotateX(-Math.PI / 2)
      g.translate(x, 0.004, z)
      rails.push(g)
    }
    const t = Math.max(0.05, Math.min(width, depth) * 0.012)
    const cx = (plan.minX + plan.maxX) / 2
    const cz = (plan.minZ + plan.maxZ) / 2
    bar(cx, plan.minZ + t / 2, width, t)
    bar(cx, plan.maxZ - t / 2, width, t)
    bar(plan.minX + t / 2, cz, t, depth)
    bar(plan.maxX - t / 2, cz, t, depth)
    for (const z of plan.rails) bar(cx, z, width - t * 2, t * 0.6)
    sheet.translate(cx, 0, cz)
    this.geometries.push(sheet, ...rails)
    this.material = new MeshBasicNodeMaterial({ color: '#eef2f7', transparent: true, opacity: 0.92, depthWrite: false })
    this.frame = new MeshBasicNodeMaterial({ color: '#94a3b8', transparent: true, opacity: 0.9, depthWrite: false })
    const sheetMesh = quiet(new THREE.Mesh(sheet, this.material), 1)
    this.group.add(sheetMesh)
    for (const rail of rails) this.group.add(quiet(new THREE.Mesh(rail, this.frame), 2))
    this.group.position.y = plan.y
  }

  update(time: number) {
    const shown = 1 - clamp01((time - this.plan.fadeStart) / Math.max(0.01, this.plan.fadeEnd - this.plan.fadeStart))
    this.group.visible = shown > 0.001
    this.material.opacity = 0.92 * shown
    this.frame.opacity = 0.9 * shown
  }

  dispose() {
    this.group.removeFromParent()
    for (const geometry of this.geometries) geometry.dispose()
    this.material.dispose()
    this.frame.dispose()
  }
}

// ---------------------------------------------------------------------------------------------
// Scan: a point cloud of the house, and the beam that lays it down

/** Points across the whole house, at most. */
const SCAN_POINTS = 60000

export class ScanCloud {
  readonly group = new THREE.Group()
  private readonly plan: ScanPlan
  private readonly time = uniform(0)
  private readonly materials: THREE.Material[] = []
  private readonly geometries: THREE.BufferGeometry[] = []
  private readonly beam: THREE.Group
  private readonly beamMaterial: MeshBasicNodeMaterial

  constructor(elements: readonly BuildElement[], plan: ScanPlan) {
    this.plan = plan
    this.group.name = 'animation-scan'

    const { positions, times, count } = samplePoints(elements, plan)
    const material = new SpriteNodeMaterial({ transparent: true, depthWrite: false })
    const at = instancedBufferAttribute(new THREE.InstancedBufferAttribute(positions, 3))
    const when = instancedBufferAttribute(new THREE.InstancedBufferAttribute(times, 2))
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const born: any = (when as any).x
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const solid: any = (when as any).y
    const t = this.time
    material.positionNode = at
    // In as the beam passes, white-hot for a moment, then cyan; gone as its piece turns solid.
    const appear = smoothstep(born, born.add(0.12), t)
    const leave = float(1).sub(smoothstep(solid, solid.add(0.55), t))
    material.opacityNode = appear.mul(leave).mul(0.95)
    material.colorNode = mix(vec3(1, 1, 1), vec3(0.05, 0.62, 1), smoothstep(born, born.add(0.5), t))
    material.scaleNode = float(plan.pointSize).mul(float(1).add(float(1).sub(smoothstep(born, born.add(0.3), t)).mul(1.5)))
    this.materials.push(material)
    const points = quiet(new THREE.Sprite(material), 5)
    points.count = count
    this.group.add(points)

    // The beam: a sheet of light standing across the house, sweeping along x.
    this.beam = new THREE.Group()
    const height = plan.maxY - plan.minY + 1
    const depth = plan.maxZ - plan.minZ + 2
    this.beamMaterial = new MeshBasicNodeMaterial({ color: '#38bdf8', transparent: true, opacity: 0.18, depthWrite: false })
    const edgeMaterial = new MeshBasicNodeMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.9, depthWrite: false })
    this.materials.push(this.beamMaterial, edgeMaterial)
    for (const side of [1, -1]) {
      // One face each way: node materials stay single-sided.
      const sheet = new THREE.PlaneGeometry(depth, height)
      sheet.rotateY((side * Math.PI) / 2)
      this.geometries.push(sheet)
      this.beam.add(quiet(new THREE.Mesh(sheet, this.beamMaterial), 6))
    }
    const edge = new THREE.BoxGeometry(0.03, 0.03, depth)
    edge.translate(0, -height / 2, 0)
    this.geometries.push(edge)
    this.beam.add(quiet(new THREE.Mesh(edge, edgeMaterial), 7))
    this.beam.position.set(plan.fromX, plan.minY + height / 2 - 0.5, (plan.minZ + plan.maxZ) / 2)
    this.group.add(this.beam)
  }

  update(time: number) {
    this.time.value = time
    const sweep = (time - this.plan.sweepStart) / Math.max(0.01, this.plan.sweepEnd - this.plan.sweepStart)
    this.beam.visible = sweep > -0.05 && sweep < 1.05
    this.beam.position.x = this.plan.fromX + (this.plan.toX - this.plan.fromX) * clamp01(sweep)
    this.beamMaterial.opacity = 0.18 * Math.sin(clamp01(sweep) * Math.PI) ** 0.3
    this.group.visible = time >= this.plan.sweepStart - 0.1 && time < this.plan.end
  }

  dispose() {
    this.group.removeFromParent()
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
  }
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _ab = new THREE.Vector3()
const _ac = new THREE.Vector3()

/**
 * Points on the surfaces of every piece at rest, spread by area: each piece gets a share of the
 * budget by its size, spread over its triangles by their area. Each point carries when the beam
 * reaches it and when its piece turns solid.
 */
function samplePoints(elements: readonly BuildElement[], plan: ScanPlan) {
  const weights = elements.map((e) => {
    const { x, y, z } = e.size
    return Math.max(0.01, 2 * (x * y + y * z + x * z))
  })
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)
  const positions: number[] = []
  const times: number[] = []
  let random = 12345
  const next = () => {
    random = (random * 16807) % 2147483647
    return random / 2147483647
  }

  elements.forEach((element, index) => {
    const solid = plan.solid.get(element.id)
    if (solid === undefined) return
    const budget = Math.max(6, Math.round((weights[index]! / totalWeight) * SCAN_POINTS))
    const meshes: THREE.Mesh[] = []
    element.object.updateWorldMatrix(true, true)
    element.object.traverse((child) => {
      const mesh = child as THREE.Mesh
      if (mesh.isMesh && mesh.geometry?.getAttribute('position')) meshes.push(mesh)
    })
    // Triangles with their areas, across all the piece's meshes (a sample of them on a dense model).
    const triangles: Array<{ mesh: THREE.Mesh; a: number; b: number; c: number; area: number }> = []
    for (const mesh of meshes) {
      const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
      const indexAttr = mesh.geometry.getIndex()
      const count = indexAttr ? indexAttr.count / 3 : position.count / 3
      const stride = Math.max(1, Math.floor(count / 4000))
      for (let i = 0; i < count; i += stride) {
        const a = indexAttr ? indexAttr.getX(i * 3) : i * 3
        const b = indexAttr ? indexAttr.getX(i * 3 + 1) : i * 3 + 1
        const c = indexAttr ? indexAttr.getX(i * 3 + 2) : i * 3 + 2
        _a.fromBufferAttribute(position, a).applyMatrix4(mesh.matrixWorld)
        _b.fromBufferAttribute(position, b).applyMatrix4(mesh.matrixWorld)
        _c.fromBufferAttribute(position, c).applyMatrix4(mesh.matrixWorld)
        const area = _ab.subVectors(_b, _a).cross(_ac.subVectors(_c, _a)).length() / 2
        if (area > 1e-6) triangles.push({ mesh, a, b, c, area })
      }
    }
    if (triangles.length === 0) return
    const cumulative: number[] = []
    let sum = 0
    for (const tri of triangles) cumulative.push((sum += tri.area))
    for (let n = 0; n < budget; n++) {
      const pick = next() * sum
      let lo = 0
      let hi = cumulative.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (cumulative[mid]! < pick) lo = mid + 1
        else hi = mid
      }
      const tri = triangles[lo]!
      const position = tri.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
      _a.fromBufferAttribute(position, tri.a).applyMatrix4(tri.mesh.matrixWorld)
      _b.fromBufferAttribute(position, tri.b).applyMatrix4(tri.mesh.matrixWorld)
      _c.fromBufferAttribute(position, tri.c).applyMatrix4(tri.mesh.matrixWorld)
      let u = next()
      let v = next()
      if (u + v > 1) {
        u = 1 - u
        v = 1 - v
      }
      const x = _a.x + (_b.x - _a.x) * u + (_c.x - _a.x) * v
      const y = _a.y + (_b.y - _a.y) * u + (_c.y - _a.y) * v
      const z = _a.z + (_b.z - _a.z) * u + (_c.z - _a.z) * v
      positions.push(x, y, z)
      const k = clamp01((x - plan.fromX) / Math.max(0.01, plan.toX - plan.fromX))
      times.push(plan.sweepStart + k * (plan.sweepEnd - plan.sweepStart), solid)
    }
  })
  return { positions: new Float32Array(positions), times: new Float32Array(times), count: positions.length / 3 }
}
