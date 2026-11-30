import * as THREE from 'three'
import { float, instancedBufferAttribute, mix, smoothstep, texture as textureNode, uniform, uv, vec3 } from 'three/tsl'
import { MeshBasicNodeMaterial, RenderTarget, SpriteNodeMaterial, type WebGPURenderer } from 'three/webgpu'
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
  private disposed = false

  constructor(elements: readonly BuildElement[], plan: ScanPlan, renderer: WebGPURenderer | null) {
    this.plan = plan
    this.group.name = 'animation-scan'

    const { positions, times, colors, textured, count } = samplePoints(elements, plan)
    const colour = new THREE.InstancedBufferAttribute(colors, 3)
    const material = new SpriteNodeMaterial({ transparent: true, depthWrite: false })
    const at = instancedBufferAttribute(new THREE.InstancedBufferAttribute(positions, 3))
    const when = instancedBufferAttribute(new THREE.InstancedBufferAttribute(times, 2))
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const own: any = instancedBufferAttribute(colour)
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const born: any = (when as any).x
    // biome-ignore lint/suspicious/noExplicitAny: three's TSL typings can't follow this graph
    const solid: any = (when as any).y
    const t = this.time
    material.positionNode = at
    // In as the beam passes, white-hot for a moment, then the colour of the surface it lies on
    // (its material, texture and vertex colour there); gone as its piece turns solid.
    const appear = smoothstep(born, born.add(0.12), t)
    const leave = float(1).sub(smoothstep(solid, solid.add(0.55), t))
    material.opacityNode = appear.mul(leave).mul(0.95)
    material.colorNode = mix(vec3(1, 1, 1), own, smoothstep(born, born.add(0.5), t))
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

    // The textured points take their texture's colour once the GPU has read the textures back
    // (a moment, well before the beam reaches them).
    if (renderer && textured.length > 0) {
      void readTextures(renderer, textured.map((p) => p.texture)).then((pixels) => {
        if (this.disposed) return
        for (const point of textured) {
          const texels = pixels.get(point.texture)
          if (!texels) continue
          const { data, size } = texels
          const px = Math.min(size - 1, Math.floor(point.u * size))
          // The read back starts at the top row: v = 1.
          const py = Math.min(size - 1, Math.floor((1 - point.v) * size))
          const i = (py * size + px) * 4
          colors[point.index * 3] = colors[point.index * 3]! * (data[i]! / 255)
          colors[point.index * 3 + 1] = colors[point.index * 3 + 1]! * (data[i + 1]! / 255)
          colors[point.index * 3 + 2] = colors[point.index * 3 + 2]! * (data[i + 2]! / 255)
        }
        colour.needsUpdate = true
      })
    }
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
    this.disposed = true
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

// ---------------------------------------------------------------------------------------------
// A point's colour: the surface's own, where it lies

/** A texture's colours, read back on the GPU: `size` × `size`, RGBA bytes in linear colour, top row first. */
type Texels = { data: Uint8Array; size: number }
const TEXELS = new WeakMap<THREE.Texture, Texels | null>()
const TEXEL_SIZE = 64

/**
 * Reads each texture back as the GPU samples it: drawn once over a small square and copied out.
 * It works for every texture the scene draws, compressed ones (Pascal's KTX2 materials) included,
 * which a canvas can't read. Kept for the page; a texture that can't be drawn is left out.
 */
async function readTextures(renderer: WebGPURenderer, textures: readonly THREE.Texture[]): Promise<Map<THREE.Texture, Texels>> {
  const out = new Map<THREE.Texture, Texels>()
  const wanted = [...new Set(textures)]
  const target = new RenderTarget(TEXEL_SIZE, TEXEL_SIZE)
  const material = new MeshBasicNodeMaterial()
  const plane = new THREE.PlaneGeometry(2, 2)
  const scene = new THREE.Scene()
  scene.add(new THREE.Mesh(plane, material))
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2)
  camera.position.z = 1
  try {
    for (const texture of wanted) {
      if (TEXELS.has(texture)) {
        const known = TEXELS.get(texture)
        if (known) out.set(texture, known)
        continue
      }
      let texels: Texels | null = null
      try {
        // The texture over the square in its own 0 to 1 coordinates (its repeat is applied per point).
        material.colorNode = textureNode(texture, uv())
        material.needsUpdate = true
        const previous = renderer.getRenderTarget()
        renderer.setRenderTarget(target)
        renderer.render(scene, camera)
        renderer.setRenderTarget(previous)
        const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, TEXEL_SIZE, TEXEL_SIZE)) as Uint8Array
        texels = { data: new Uint8Array(data), size: TEXEL_SIZE }
      } catch {
        texels = null
      }
      TEXELS.set(texture, texels)
      if (texels) out.set(texture, texels)
    }
  } finally {
    target.dispose()
    material.dispose()
    plane.dispose()
  }
  return out
}

const _uv = new THREE.Vector2()
const _uva = new THREE.Vector2()
const _uvb = new THREE.Vector2()
const _uvc = new THREE.Vector2()
const _vertex = new THREE.Color()

/** A point on a textured surface: its texture, and where on it (0 to 1, repeat applied). */
type TexturedPoint = { index: number; texture: THREE.Texture; u: number; v: number }

/** The material a triangle draws with: by the geometry's groups when the mesh has several. */
function materialOf(mesh: THREE.Mesh, triangle: number): THREE.Material | null {
  const materials = mesh.material
  if (!Array.isArray(materials)) return materials ?? null
  const at = triangle * 3
  for (const group of mesh.geometry.groups) {
    if (at >= group.start && at < group.start + group.count) return materials[group.materialIndex ?? 0] ?? null
  }
  return materials[0] ?? null
}

/**
 * The surface's colour at a point of a triangle (barycentric `u`, `v` from corner `a`), in linear
 * colour: its material's colour times its vertex colours. Where it has a texture, the point on
 * the texture is returned too; its colour is multiplied in once the texture is read back.
 */
function surfaceColour(
  mesh: THREE.Mesh, triangle: number, a: number, b: number, c: number, u: number, v: number, out: THREE.Color,
): { texture: THREE.Texture; u: number; v: number } | null {
  let onTexture: { texture: THREE.Texture; u: number; v: number } | null = null
  const material = materialOf(mesh, triangle) as (THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null; vertexColors?: boolean }) | null
  out.set(1, 1, 1)
  if (material?.color) out.copy(material.color)
  const geometry = mesh.geometry
  const map = material?.map
  const uv = geometry.getAttribute('uv') as THREE.BufferAttribute | undefined
  if (map?.image && uv) {
    _uva.fromBufferAttribute(uv, a)
    _uvb.fromBufferAttribute(uv, b)
    _uvc.fromBufferAttribute(uv, c)
    _uv.copy(_uva).addScaledVector(_uvb.sub(_uva), u).addScaledVector(_uvc.sub(_uva), v)
    if (map.matrixAutoUpdate) map.updateMatrix()
    _uv.applyMatrix3(map.matrix)
    onTexture = { texture: map, u: _uv.x - Math.floor(_uv.x), v: _uv.y - Math.floor(_uv.y) }
  }
  const colour = geometry.getAttribute('color') as THREE.BufferAttribute | undefined
  if (material?.vertexColors && colour) {
    const w = 1 - u - v
    _vertex.setRGB(
      colour.getX(a) * w + colour.getX(b) * u + colour.getX(c) * v,
      colour.getY(a) * w + colour.getY(b) * u + colour.getY(c) * v,
      colour.getZ(a) * w + colour.getZ(b) * u + colour.getZ(c) * v,
    )
    out.multiply(_vertex)
  }
  return onTexture
}

const _colour = new THREE.Color()

/**
 * Points on the surfaces of every piece at rest, spread by area: each piece gets a share of the
 * budget by its size, spread over its triangles by their area. Each point carries when the beam
 * reaches it and when its piece turns solid, and the colour of the surface there.
 */
function samplePoints(elements: readonly BuildElement[], plan: ScanPlan) {
  const weights = elements.map((e) => {
    const { x, y, z } = e.size
    return Math.max(0.01, 2 * (x * y + y * z + x * z))
  })
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)
  const positions: number[] = []
  const times: number[] = []
  const colors: number[] = []
  const textured: TexturedPoint[] = []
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
    const triangles: Array<{ mesh: THREE.Mesh; index: number; a: number; b: number; c: number; area: number }> = []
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
        if (area > 1e-6) triangles.push({ mesh, index: i, a, b, c, area })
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
      const onTexture = surfaceColour(tri.mesh, tri.index, tri.a, tri.b, tri.c, u, v, _colour)
      if (onTexture) textured.push({ index: colors.length / 3, ...onTexture })
      colors.push(_colour.r, _colour.g, _colour.b)
    }
  })
  return {
    positions: new Float32Array(positions), times: new Float32Array(times), colors: new Float32Array(colors),
    textured, count: positions.length / 3,
  }
}
