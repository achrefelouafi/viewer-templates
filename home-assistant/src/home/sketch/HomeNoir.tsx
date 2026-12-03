import { sceneRegistry, useInteractive } from '@pascal-app/core'
import { getSceneTheme, SCENE_LAYER, SITE_GROUND, useViewer } from '@pascal-app/viewer'
import type { ViewerSource } from '@pascal-app/viewer/ui'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { abs, length, mix, mrt, oneMinus, output, pow, screenSize, screenUV, smoothstep, uniform, uv, vec2, vec4 } from 'three/tsl'
import { LineBasicNodeMaterial, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu'
import { planEdges } from '../../theme'
import { type DevelopRoom, roomOf } from './roomInk'

/**
 * The home as the guided tour draws it in the viewer-templates-tour project's `TourNoir`, in
 * colour: furniture, floors and glass in the viewer's own materials, the walls see-through with
 * bright edges, on a near-black ground (the paper version in light mode, following
 * `<html class="dark">`). The room the visitor picks (`room`) gets an outline on its floor; the
 * rest of the home stays as it is, so picking a room costs nothing to draw.
 *
 * Kept as they are: the graph nodes in `keep` (a door its lock opens), and everything drawn outside
 * the scene graph (the devices' bodies, their effects). Only meshes the graph owns are restyled.
 *
 * Pascal's own renderer stays on (its lights, shadows, ink edges and post-processing): this swaps
 * the scene theme and the wall materials, and puts everything back on unmount.
 *
 * Every material here is single-sided: a double-sided node material inside Pascal's MRT scene pass
 * poisons the WebGPU render context (see `glassMaterial` in `@pascal-app/viewer`'s materials).
 */

const EDGE_THRESHOLD_DEG = 35
const RESCAN_INTERVAL_S = 0.5
const NO_RAYCAST = () => {}

type Palette = {
  bg: string
  ground: string
  /** The ground's light in the middle of the screen, behind the plan. */
  glow: string
  wall: string
  wallOpacity: number
  edge: string
  wallEdgeOpacity: number
  /** The picked room's glowing outline: the cyan of Pascal's hover outline on furniture. */
  room: string
}

/** The guided tour's X-ray (`pascal/src/tour/ink.ts` THEMES): frosted walls and ink edges on the walls. */
const PALETTES: Record<'noir' | 'paper', Palette> = {
  noir: {
    bg: '#08090a',
    ground: '#0c0d0f',
    glow: '#3a3e44',
    wall: '#b9c2cc',
    wallOpacity: 0.1,
    edge: '#f1f3f6',
    wallEdgeOpacity: 0.6,
    room: '#00aaff',
  },
  paper: {
    bg: '#f2f1ec',
    ground: '#eae8e2',
    glow: '#ffffff',
    wall: '#ffffff',
    wallOpacity: 0.22,
    edge: '#2b2d31',
    wallEdgeOpacity: 0.6,
    room: '#00aaff',
  },
}

/** Pascal's scene theme for the tour: the Noir editor's background, ground and light rig. */
function tourAppearance(dark: boolean) {
  const base = getSceneTheme(dark ? 'night' : 'paper')
  const palette = PALETTES[dark ? 'noir' : 'paper']
  return {
    ...base,
    background: palette.bg,
    backgroundSky: null,
    ground: palette.ground,
    // One key light and the ambient only: every light lengthens every lit material's shader. The
    // hemisphere and the back fill are folded into the ambient (Pascal mounts no hemisphere
    // without `hemi`), and the key's shadow redraws only on change (`KeyShadowOnChange`).
    ambient: { color: '#ffffff', intensity: dark ? 1.15 : 2 },
    hemi: undefined,
    lights: [
      { position: [-9, 16, 8] as [number, number, number], color: '#ffffff', intensity: dark ? 2.2 : 2.4, castShadow: true },
    ],
    toneMappingExposure: 1,
    postprocessing: { ambientOcclusion: true, colorGrading: false },
  }
}

/** 'none': a surface left out of the drawing (a ceiling), whose children (the fans hung from it) still draw. */
type NoirRole = 'wall' | 'floor' | 'item' | 'glass' | 'ground' | 'none'

type NodeLike = {
  id?: string
  type?: string
  parentId?: string | null
}

/**
 * The outline of a mesh as the eye reads it: creases sharper than `thresholdDeg` and open borders,
 * without the lines between triangles of one flat surface. Like `EdgesGeometry`, but a seam where
 * flat triangles meet without sharing vertices (a wall cut around a window, a panel split into
 * strips) is dropped too: the far side of such an edge is checked for another triangle in the same
 * plane, and when it is covered all along, the surface simply continues there.
 */
function flatEdges(geometry: THREE.BufferGeometry, thresholdDeg: number): THREE.BufferGeometry {
  const result = new THREE.BufferGeometry()
  result.setAttribute('position', new THREE.Float32BufferAttribute(edgeLines(geometry, thresholdDeg), 3))
  return result
}

function positionVersion(geometry: THREE.BufferGeometry): number {
  const position = geometry.getAttribute('position')
  return 'isInterleavedBufferAttribute' in position ? position.data.version : position.version
}

function hasEdgeLines(geometry: THREE.BufferGeometry, thresholdDeg: number): boolean {
  const cached = EDGE_CACHE.get(geometry)
  return !!cached && cached.version === positionVersion(geometry) && cached.threshold === thresholdDeg
}

/** The edge segments, worked out once per geometry: baked batches and instanced items share theirs. */
function edgeLines(geometry: THREE.BufferGeometry, thresholdDeg: number): Float32Array {
  if (hasEdgeLines(geometry, thresholdDeg)) return EDGE_CACHE.get(geometry)!.lines
  const lines = computeFlatEdges(geometry, thresholdDeg)
  EDGE_CACHE.set(geometry, { version: positionVersion(geometry), threshold: thresholdDeg, lines })
  return lines
}

const EDGE_CACHE = new WeakMap<THREE.BufferGeometry, { version: number; threshold: number; lines: Float32Array }>()
const _v0 = new THREE.Vector3()
const _v1 = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _along = new THREE.Vector3()
const _out = new THREE.Vector3()
const _centroid = new THREE.Vector3()
const _toCentroid = new THREE.Vector3()

function computeFlatEdges(geometry: THREE.BufferGeometry, thresholdDeg: number): Float32Array {
  const position = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const triangleCount = Math.floor((index ? index.count : position.count) / 3)
  const vertex = (i: number) => (index ? index.getX(i) : i)
  const precision = 1e4
  const weld = new Map<string, number>()
  const points: THREE.Vector3[] = []
  const welded = (i: number) => {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    const key = `${Math.round(x * precision)},${Math.round(y * precision)},${Math.round(z * precision)}`
    let id = weld.get(key)
    if (id === undefined) {
      id = points.length
      points.push(new THREE.Vector3(x, y, z))
      weld.set(key, id)
    }
    return id
  }

  type Tri = { v: [number, number, number]; normal: THREE.Vector3; plane: string }
  const triangles: Tri[] = []
  const planes = new Map<string, number[]>()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  for (let t = 0; t < triangleCount; t++) {
    const v: [number, number, number] = [welded(vertex(t * 3)), welded(vertex(t * 3 + 1)), welded(vertex(t * 3 + 2))]
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue
    ab.subVectors(points[v[1]]!, points[v[0]]!)
    ac.subVectors(points[v[2]]!, points[v[0]]!)
    const normal = new THREE.Vector3().crossVectors(ab, ac)
    if (normal.lengthSq() < 1e-14) continue
    normal.normalize()
    const d = normal.dot(points[v[0]]!)
    const plane = `${Math.round(normal.x * 50)},${Math.round(normal.y * 50)},${Math.round(normal.z * 50)},${Math.round(d * 100)}`
    const id = triangles.length
    triangles.push({ v, normal, plane })
    const group = planes.get(plane)
    if (group) group.push(id)
    else planes.set(plane, [id])
  }

  // Each edge with the triangles on it.
  const edges = new Map<string, { a: number; b: number; faces: number[] }>()
  for (let t = 0; t < triangles.length; t++) {
    const { v } = triangles[t]!
    for (let k = 0; k < 3; k++) {
      const a = v[k]!
      const b = v[(k + 1) % 3]!
      const key = a < b ? `${a}_${b}` : `${b}_${a}`
      const edge = edges.get(key)
      if (edge) edge.faces.push(t)
      else edges.set(key, { a, b, faces: [t] })
    }
  }

  // Each triangle's bounds, padded past its barycentric tolerance. `inTriangle` tests the point's
  // projection onto the triangle's plane, so the same projection is checked against the bounds:
  // most of a big flat group is ruled out without the full test, and the answer never changes.
  const bounds = new Float64Array(triangles.length * 6)
  for (let t = 0; t < triangles.length; t++) {
    const [ia, ib, ic] = triangles[t]!.v
    const a = points[ia]!
    const b = points[ib]!
    const c = points[ic]!
    const minX = Math.min(a.x, b.x, c.x)
    const minY = Math.min(a.y, b.y, c.y)
    const minZ = Math.min(a.z, b.z, c.z)
    const maxX = Math.max(a.x, b.x, c.x)
    const maxY = Math.max(a.y, b.y, c.y)
    const maxZ = Math.max(a.z, b.z, c.z)
    const pad = 1e-2 * (maxX - minX + maxY - minY + maxZ - minZ) + 1e-6
    bounds.set([minX - pad, minY - pad, minZ - pad, maxX + pad, maxY + pad, maxZ + pad], t * 6)
  }
  const nearTriangle = (p: THREE.Vector3, t: number) => {
    const tri = triangles[t]!
    const a = points[tri.v[0]]!
    const n = tri.normal
    const off = n.x * (p.x - a.x) + n.y * (p.y - a.y) + n.z * (p.z - a.z)
    const x = p.x - n.x * off
    const y = p.y - n.y * off
    const z = p.z - n.z * off
    const o = t * 6
    return x >= bounds[o]! && y >= bounds[o + 1]! && z >= bounds[o + 2]! &&
      x <= bounds[o + 3]! && y <= bounds[o + 4]! && z <= bounds[o + 5]!
  }

  const inTriangle = (p: THREE.Vector3, tri: Tri) => {
    const a = points[tri.v[0]]!
    const b = points[tri.v[1]]!
    const c = points[tri.v[2]]!
    const v0 = _v0.subVectors(c, a)
    const v1 = _v1.subVectors(b, a)
    const v2 = _v2.subVectors(p, a)
    const d00 = v0.dot(v0)
    const d01 = v0.dot(v1)
    const d02 = v0.dot(v2)
    const d11 = v1.dot(v1)
    const d12 = v1.dot(v2)
    const denominator = d00 * d11 - d01 * d01
    if (Math.abs(denominator) < 1e-18) return false
    const u = (d11 * d02 - d01 * d12) / denominator
    const w = (d00 * d12 - d01 * d02) / denominator
    const tolerance = -1e-4
    return u >= tolerance && w >= tolerance && u + w <= 1 - tolerance
  }

  /** True when the surface carries on flat past this border edge of `face`. */
  const continuesFlat = (a: THREE.Vector3, b: THREE.Vector3, face: number) => {
    const tri = triangles[face]!
    const group = planes.get(tri.plane)
    if (!group || group.length < 2 || group.length > 4096) return false
    const along = _along.subVectors(b, a)
    const length = along.length()
    if (length < 1e-6) return false
    const out = _out.crossVectors(tri.normal, along).normalize()
    // Point away from the face's own interior.
    const centroid = _centroid.copy(points[tri.v[0]]!).add(points[tri.v[1]]!).add(points[tri.v[2]]!).divideScalar(3)
    if (out.dot(_toCentroid.subVectors(centroid, a)) > 0) out.negate()
    const step = Math.min(0.002, length * 0.05)
    const sample = _sample
    for (const f of SAMPLE_AT) {
      sample.copy(a).addScaledVector(along, f).addScaledVector(out, step)
      let covered = false
      for (const other of group) {
        if (other !== face && nearTriangle(sample, other) && inTriangle(sample, triangles[other]!)) {
          covered = true
          break
        }
      }
      if (!covered) return false
    }
    return true
  }

  const crease = Math.cos(THREE.MathUtils.degToRad(thresholdDeg))
  const lines: number[] = []
  for (const { a, b, faces } of edges.values()) {
    let draw: boolean
    if (faces.length === 1) {
      draw = !continuesFlat(points[a]!, points[b]!, faces[0]!)
    } else {
      draw = false
      const first = triangles[faces[0]!]!.normal
      for (let i = 1; i < faces.length && !draw; i++) {
        if (first.dot(triangles[faces[i]!]!.normal) <= crease) draw = true
      }
    }
    if (!draw) continue
    const pa = points[a]!
    const pb = points[b]!
    lines.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z)
  }
  return new Float32Array(lines)
}

const SAMPLE_AT = [0.1, 0.3, 0.5, 0.7, 0.9]
const _sample = new THREE.Vector3()

type MeshStash = {
  material: THREE.Material | THREE.Material[]
  castShadow: boolean
  receiveShadow: boolean
  role: NoirRole
  geometryUuid: string
  edge: THREE.LineSegments | null
  /** The wireframe's surface pinned on it (`pinMaterial`), if any. */
  surface?: THREE.Material
}

type NodeOwner = {
  id: string
  kind: string
  levelId: string | null
}

function useDarkTheme(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => setDark(root.classList.contains('dark')))
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return dark
}

function findNodeLevelId(nodeId: string, nodes: Record<string, NodeLike | undefined>): string | null {
  let current = nodes[nodeId]
  for (let guard = 0; current && guard < 16; guard++) {
    if (current.type === 'level') return current.id ?? nodeId
    if (!current.parentId) return null
    const nextId = current.parentId
    current = nodes[nextId]
    if (current?.type === 'level') return nextId
  }
  return null
}

function buildLiveOwnerMap(nodes: Record<string, NodeLike | undefined>): Map<THREE.Object3D, NodeOwner> {
  const map = new Map<THREE.Object3D, NodeOwner>()
  for (const [id, obj] of sceneRegistry.nodes) {
    const node = nodes[id]
    if (!node?.type) continue
    map.set(obj, { id, kind: node.type, levelId: node.type === 'level' ? id : findNodeLevelId(id, nodes) })
  }
  return map
}

const STRUCTURAL_KINDS = new Set([
  'wall',
  'ceiling',
  'roof',
  'roof-segment',
  'column',
  'beam',
  'chimney',
  'dormer',
  'cupola',
  'lean-to-extension',
  'stair',
  'stair-segment',
  'elevator',
  'door',
  'window',
  'skylight',
  'fence',
  'fence-gate',
  'fence-opening',
  'block',
  'gutter',
  'downspout',
  'box-vent',
  'ridge-vent',
  'turbine-vent',
  'eyebrow-vent',
  'solar-panel',
  'separator',
])

const FLOOR_KINDS = new Set(['slab', 'floor'])

const ITEM_KINDS = new Set([
  'item',
  'procedural-item',
  'cabinet',
  'cabinet-module',
  'shelf',
  'imported-mesh',
  'hvac-equipment',
  'duct-segment',
  'duct-fitting',
  'duct-terminal',
  'pipe-segment',
  'pipe-fitting',
  'pipe-trap',
  'lineset',
  'liquid-line',
])

/** Openings: in the walls, but drawn in colour as the furniture is. */
const OPENING_KINDS = new Set(['door', 'window', 'skylight', 'garage-door', 'fence-gate'])

const SKIP_KINDS = new Set([
  'zone',
  'spawn',
  'guide',
  'scan',
  'measurement',
  'construction-dimension',
  'structural-grid',
])

const HELPER_NAMES = new Set([
  'wall-collision',
  'curtain-wall-shadow',
  'ceiling-grid',
  'collider',
  'cutout',
])

function materialLooksGlass(mat: THREE.Material | THREE.Material[] | null | undefined, kind: string | null): boolean {
  if (!mat) return false
  const list = Array.isArray(mat) ? mat : [mat]
  if (list.length === 0) return false
  let hasGlass = false
  for (const entry of list) {
    if (!entry) continue
    if (entry.userData?.isGlass === true || /glass|glaz/i.test(entry.name)) {
      hasGlass = true
      continue
    }
    if (
      entry.transparent &&
      entry.opacity < 0.6 &&
      (kind === 'window' || kind === 'skylight' || kind === 'door' || kind === 'elevator' || kind === 'wall')
    ) {
      hasGlass = true
      continue
    }
    // Mixed multi-material mesh with opaque non-glass parts (e.g. a whole wall): not pure glass.
    return false
  }
  return hasGlass
}

/** One of the tour's own materials, never a mesh's own. */
function isTourMaterial(mat: THREE.Material | THREE.Material[] | null | undefined): boolean {
  const list = Array.isArray(mat) ? mat : mat ? [mat] : []
  return list.some((entry) => entry?.userData?.__tourNoir === true)
}

function materialIsInvisibleHitbox(mat: THREE.Material | THREE.Material[] | null | undefined): boolean {
  if (!mat) return true
  const list = Array.isArray(mat) ? mat : [mat]
  return list.length > 0 && list.every((entry) => entry && entry.visible === false)
}

function isUnderTourNoir(obj: THREE.Object3D): boolean {
  for (let at: THREE.Object3D | null = obj; at; at = at.parent) {
    if (at.userData?.__tourNoir || at.userData?.__tourNoirEdge) return true
  }
  return false
}

function isSiteEnvironmentObject(
  obj: THREE.Object3D,
  liveOwners: Map<THREE.Object3D, NodeOwner>,
): boolean {
  if (obj.userData?.[SITE_GROUND] === 'solid' || obj.userData?.[SITE_GROUND] === 'veil') return true
  // Direct ground/horizon/property-line children of a `site` group (live or baked GLB),
  // stopping before descending into buildings/levels/items hosted on the site.
  const parent = obj.parent
  if (!parent) return false
  const parentOwner = liveOwners.get(parent)
  if (parentOwner?.kind === 'site') {
    return !liveOwners.has(obj) && !(obj.type === 'Group' && obj.children.length > 0)
  }
  if (parent.userData?.kind === 'site' && !obj.userData?.pascalId) {
    return !(obj.type === 'Group' && obj.children.length > 0)
  }
  return false
}

function classifyMesh(
  mesh: THREE.Mesh,
  liveOwners: Map<THREE.Object3D, NodeOwner>,
): { role: NoirRole; levelId: string | null } | null {
  if (!mesh.layers.isEnabled(SCENE_LAYER)) return null
  if (HELPER_NAMES.has(mesh.name)) return null
  const pos = mesh.geometry?.getAttribute('position')
  if (!pos || pos.count === 0) return null

  const ud = mesh.userData as {
    glbBatch?: boolean
    role?: string
    slotId?: string
    __bakedMaterial?: THREE.Material | THREE.Material[]
    bakedMaterial?: THREE.Material | THREE.Material[]
    kind?: string
    pascalId?: string
  }

  // Find owning node (live registry or baked GLB extras) and enclosing level.
  let kind: string | null = ud.kind ?? null
  let levelId: string | null = null
  for (let at: THREE.Object3D | null = mesh; at; at = at.parent) {
    const live = liveOwners.get(at)
    if (live) {
      if (!kind && live.kind !== 'level' && live.kind !== 'building' && live.kind !== 'site') {
        kind = live.kind
      }
      if (!levelId && live.levelId) levelId = live.levelId
      if (live.kind === 'level') {
        levelId = live.id
        break
      }
    }
    const atUd = at.userData as { kind?: string; pascalId?: string } | undefined
    if (atUd?.kind === 'level' && atUd.pascalId) {
      levelId ??= atUd.pascalId
      break
    }
    if (!kind && atUd?.pascalId && atUd.kind && atUd.kind !== 'building' && atUd.kind !== 'site') {
      kind = atUd.kind
    }
  }

  if (kind && SKIP_KINDS.has(kind)) return null
  // Doors and windows are in colour like the furniture, glass and all: Home Assistant can open them.
  if (kind && OPENING_KINDS.has(kind)) return { role: 'item', levelId }

  // 1. Baked GLB merged batches carry Pascal's own `SurfaceRole` (`glb-merge.ts`).
  if (ud.glbBatch && ud.role) {
    if (ud.role === 'glazing') return { role: 'glass', levelId }
    if (ud.role === 'floor') return { role: 'floor', levelId }
    if (ud.role === 'furnishing') return { role: 'item', levelId }
    return { role: 'wall', levelId }
  }

  // 2. Glass check (slotId, baked original material, or live material).
  const sourceMat = ud.__bakedMaterial ?? ud.bakedMaterial ?? mesh.material
  if (ud.slotId === 'glass' || materialLooksGlass(sourceMat, kind)) {
    return { role: 'glass', levelId }
  }

  // 3. Kind classification (works identically for live `sceneRegistry` and baked GLB `userData.kind`).
  if (kind) {
    if (FLOOR_KINDS.has(kind)) return { role: 'floor', levelId }
    if (ITEM_KINDS.has(kind)) return { role: 'item', levelId }
    if (STRUCTURAL_KINDS.has(kind)) return { role: 'wall', levelId }
    // Plugin / custom architectural items default to furnishing so they read crisply with shadows.
    if (kind.includes(':')) return { role: 'item', levelId }
  }

  // 4. Fallback for unattributed meshes under the building: opaque items/fixtures.
  return { role: 'item', levelId }
}

/** Whether a mesh belongs to the scene graph, and to a node Home Assistant keeps in colour. */
function ownership(mesh: THREE.Object3D, owners: Map<THREE.Object3D, NodeOwner>, keep: ReadonlySet<string>): 'graph' | 'kept' | 'outside' {
  let graph = false
  for (let at: THREE.Object3D | null = mesh; at; at = at.parent) {
    const owner = owners.get(at)
    const id = owner?.id ?? (at.userData?.pascalId as string | undefined)
    if (id && keep.has(id)) return 'kept'
    if (id) graph = true
  }
  return graph ? 'graph' : 'outside'
}

function createKit(palette: Palette) {
  const wall = new MeshStandardNodeMaterial({
    color: palette.wall,
    roughness: 0.6,
    metalness: 0,
    transparent: true,
    opacity: palette.wallOpacity,
    depthWrite: false,
  })
  // The site's ground in the Noir near-black, whatever finish the project gives it, lighter in the
  // middle of the screen: a soft light the plan stands in front of, wherever the camera goes.
  const ground = new MeshStandardNodeMaterial({ color: palette.ground, roughness: 1, metalness: 0 })
  const groundEdge = uniform(new THREE.Color(palette.ground))
  const groundGlow = uniform(new THREE.Color(palette.glow))
  const fromMiddle = length(screenUV.sub(0.5).mul(vec2(screenSize.x.div(screenSize.y), 1)))
  ground.colorNode = mix(groundGlow, groundEdge, smoothstep(0.05, 0.85, fromMiddle))
  const wallEdge = new LineBasicNodeMaterial({ color: palette.edge, transparent: true, opacity: palette.wallEdgeOpacity, depthWrite: false })
  // Draws nothing: the mesh stays in the scene (and visible), so what Pascal parents under it still draws.
  const none = new MeshStandardNodeMaterial({ visible: false })
  // The picked room's outline on its floor, glowing as Pascal's hover outline does on furniture: a
  // thin bright core, and a soft halo either side added to the floor under it. Steady, not
  // pulsing: a pulse would draw a frame every frame while a room is picked.
  const roomColor = uniform(new THREE.Color(palette.room))
  const onFloor = { depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }
  const outline = new MeshBasicNodeMaterial(onFloor)
  outline.colorNode = roomColor.mul(OUTLINE_CORE_STRENGTH)
  const halo = new MeshBasicNodeMaterial({ ...onFloor, transparent: true, blending: THREE.AdditiveBlending })
  halo.colorNode = roomColor
  // strongest along the core, gone at the halo's edges (`uv().y` runs across the band)
  halo.opacityNode = pow(oneMinus(abs(uv().y.mul(2).sub(1))), 2).mul(OUTLINE_HALO_STRENGTH)
  // Lines and the outline write nothing to the scene pass's normals and diffuse colour (as Pascal's
  // own dust and light glows do), so the screen-space ink doesn't draw around them.
  for (const material of [wallEdge, outline, halo]) material.mrtNode = mrt({ output, diffuseColor: vec4(0), normal: vec4(0) })
  for (const material of [wall, ground, wallEdge, none, outline, halo]) material.userData.__tourNoir = true
  // the edge lines are a setting (`planEdges`), off unless the visitor turns them on
  wallEdge.visible = false
  return {
    wall, ground, wallEdge, none, outline, halo,
    /** Whether the wireframe draws its edge lines. */
    edges(on: boolean) {
      wallEdge.visible = on
    },
    paint(next: Palette) {
      wall.color.set(next.wall)
      wall.opacity = next.wallOpacity
      ground.color.set(next.ground)
      groundEdge.value.set(next.ground)
      groundGlow.value.set(next.glow)
      wallEdge.color.set(next.edge)
      wallEdge.opacity = next.wallEdgeOpacity
      roomColor.value.set(next.room)
    },
    dispose() {
      for (const material of [wall, ground, wallEdge, none, outline, halo]) material.dispose()
    },
  }
}

/** three's drawing pipeline, as far as this touches it: which objects a render skips. */
type CullingPipeline = { isCulled?: (object: THREE.Object3D, camera: THREE.Camera) => boolean }

/** Whether a role wears the wireframe's surface: walls see-through, what the plan leaves out nothing. */
function pinned(role: NoirRole): boolean {
  return role === 'wall' || role === 'none'
}

/**
 * Puts the tour's surface on a mesh and keeps it there: Pascal and its plugins assign materials of
 * their own whenever they like, and an assignment now only updates the material given back on
 * unmount. Only walls (see-through) and what the plan leaves out (nothing) are pinned: furniture,
 * floors and glass keep their own materials, always, so Pascal batches them and a visit costs what
 * its own viewer does. A see-through piece of furniture would draw on its own, thousands of draws a
 * frame, and the camera would crawl.
 */
function pinMaterial(mesh: THREE.Mesh, surface: THREE.Material, saved: MeshStash) {
  saved.surface = surface
  Object.defineProperty(mesh, 'material', {
    configurable: true,
    enumerable: true,
    get: () => surface,
    set: (next: THREE.Material | THREE.Material[]) => {
      if (!isTourMaterial(next)) saved.material = next
    },
  })
}

/** Gives a mesh its own material back, and its material property back to three. */
function unpinMaterial(mesh: THREE.Mesh, saved: MeshStash) {
  delete (mesh as { material?: unknown }).material
  mesh.material = saved.material
}

/** The kind of the Pascal node a mesh belongs to: its nearest owner in the graph. */
function ownerKind(mesh: THREE.Object3D, owners: Map<THREE.Object3D, NodeOwner>): string | null {
  for (let at: THREE.Object3D | null = mesh; at; at = at.parent) {
    const owner = owners.get(at)
    if (owner) return owner.kind
  }
  return null
}

/** The picked room's outline (m): its bright core, the soft halo either side, its lift off the floor. */
const OUTLINE_CORE_WIDTH = 0.035
const OUTLINE_HALO_WIDTH = 0.32
const OUTLINE_LIFT = 0.01
/** How bright the core is (over 1: it reads as light, as the hover outline does) and the halo at its middle. */
const OUTLINE_CORE_STRENGTH = 2.2
const OUTLINE_HALO_STRENGTH = 0.55
/** How far from the level's height a floor's surface may be and still be the room's (m): a slab's thickness. */
const FLOOR_SLACK = 0.6

const _floorBox = new THREE.Box3()
/**
 * The top of the room's floor in the world: the highest floor mesh under its outline, on its
 * storey. A slab is thicker than nothing, so its surface lies above the level's height.
 */
function floorTop(room: DevelopRoom, meshes: Map<THREE.Mesh, MeshStash>): number {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (const [x, z] of room.outline) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    z0 = Math.min(z0, z); z1 = Math.max(z1, z)
  }
  let top = -Infinity
  for (const [mesh, saved] of meshes) {
    if (saved.role !== 'floor' || !mesh.parent || (mesh as THREE.InstancedMesh).isInstancedMesh) continue
    const geometry = mesh.geometry
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    if (!geometry.boundingBox) continue
    mesh.updateWorldMatrix(true, false)
    const box = _floorBox.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld)
    const overRoom = box.max.x > x0 && box.min.x < x1 && box.max.z > z0 && box.min.z < z1
    if (overRoom && Math.abs(box.max.y - room.floorY) <= FLOOR_SLACK) top = Math.max(top, box.max.y)
  }
  return Number.isFinite(top) ? top : room.floorY
}

/**
 * A band along a room's outline at height `y`, facing up, with `uv().y` running across it (0 on
 * one side, 1 on the other). `closeCorners` runs each side on past its ends by half the width.
 */
function outlineBand(room: DevelopRoom, y: number, width: number, closeCorners: boolean): THREE.BufferGeometry {
  const half = width / 2
  const positions: number[] = []
  const uvs: number[] = []
  const { outline } = room
  for (let i = 0; i < outline.length; i++) {
    const [ax, az] = outline[i]!
    const [bx, bz] = outline[(i + 1) % outline.length]!
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 1e-6) continue
    const nx = (-(bz - az) / len) * half
    const nz = ((bx - ax) / len) * half
    const ex = closeCorners ? ((bx - ax) / len) * half : 0
    const ez = closeCorners ? ((bz - az) / len) * half : 0
    const a0 = { p: [ax - ex + nx, y, az - ez + nz], v: 0 }
    const a1 = { p: [ax - ex - nx, y, az - ez - nz], v: 1 }
    const b0 = { p: [bx + ex + nx, y, bz + ez + nz], v: 0 }
    const b1 = { p: [bx + ex - nx, y, bz + ez - nz], v: 1 }
    // wound to face up (single-sided, as every material here)
    const up = (a1.p[2]! - a0.p[2]!) * (b0.p[0]! - a0.p[0]!) - (a1.p[0]! - a0.p[0]!) * (b0.p[2]! - a0.p[2]!) > 0
    for (const corner of up ? [a0, a1, b0, b0, a1, b1] : [a0, b0, a1, b0, b1, a1]) {
      positions.push(...corner.p)
      uvs.push(0, corner.v)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  return geometry
}

/** The picked room's glowing outline on its floor: the halo, then the core over it. Two draws. */
function outlineMesh(room: DevelopRoom, floorY: number, materials: { outline: THREE.Material; halo: THREE.Material }): THREE.Group {
  const group = new THREE.Group()
  group.userData = { __tourNoir: true }
  const y = floorY + OUTLINE_LIFT
  const parts: [THREE.BufferGeometry, THREE.Material, number][] = [
    [outlineBand(room, y, OUTLINE_HALO_WIDTH, false), materials.halo, 1],
    [outlineBand(room, y, OUTLINE_CORE_WIDTH, true), materials.outline, 2],
  ]
  for (const [geometry, material, order] of parts) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.raycast = NO_RAYCAST
    mesh.userData = { __tourNoir: true }
    mesh.layers.set(SCENE_LAYER)
    mesh.castShadow = false
    mesh.receiveShadow = false
    mesh.renderOrder = order
    group.add(mesh)
  }
  return group
}

/**
 * @param keep the graph node ids Home Assistant drives: these stay in their own colours.
 * @param hide node kinds to leave out of the drawing altogether (the lab has no ceilings)
 * @param room the zone the visitor picked: an outline on its floor
 */
export function HomeNoir({ source, keep, hide, room = null }: {
  source: ViewerSource
  keep: ReadonlySet<string>
  hide?: ReadonlySet<string>
  room?: string | null
}) {
  const { scene, invalidate, gl } = useThree()
  const dark = useDarkTheme()
  const palette = PALETTES[dark ? 'noir' : 'paper']
  const liveSource = useRef(source)
  liveSource.current = source
  const keepRef = useRef(keep)
  keepRef.current = keep

  const kit = useMemo(() => createKit(PALETTES[document.documentElement.classList.contains('dark') ? 'noir' : 'paper']), [])
  const stash = useRef({
    meshes: new Map<THREE.Mesh, MeshStash>(),
    hidden: new Map<THREE.Object3D, boolean>(),
    /** Doors and windows in motion, and how many frames more to watch each. */
    moving: new Map<string, number>(),
    elapsed: 0,
  })

  // The Noir theme and Pascal's ink edges; the viewer's own look comes back on unmount. Set on the
  // store directly, so nothing is written to the visitor's saved preferences.
  const appearance = useMemo(() => tourAppearance(dark), [dark])
  useLayoutEffect(() => {
    const before = useViewer.getState()
    const saved = { edges: before.edges, shadows: before.shadows, textures: before.textures }
    // Textures on: with a saved "textures off" preference Pascal paints every model in plain clay,
    // and what Home Assistant drives would lose its own colours.
    const apply = () => useViewer.setState({ edges: 'soft', shadows: true, textures: true, sceneAppearance: appearance as never })
    apply()
    // Anything that resolves the look again (a theme pick, a project preference) would bring the
    // saved theme back; put the Noir one back on.
    const unsubscribe = useViewer.subscribe((state) => {
      if (state.sceneAppearance !== (appearance as never) || !state.textures) apply()
    })
    // `textures` is a saved preference: the visitor's own goes back before the page closes
    const leave = () => useViewer.setState({ textures: saved.textures })
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', apply)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', apply)
      useViewer.setState({ edges: saved.edges, shadows: saved.shadows, textures: saved.textures })
      useViewer.getState().showSceneTheme(useViewer.getState().previewSceneTheme)
    }
  }, [appearance])

  // the edge lines, as the settings panel says
  useEffect(() => {
    const sync = () => {
      kit.edges(planEdges())
      invalidate()
    }
    sync()
    addEventListener('pascal-theme', sync)
    return () => removeEventListener('pascal-theme', sync)
  }, [kit, invalidate])

  useEffect(() => {
    kit.paint(palette)
    invalidate()
  }, [kit, palette, invalidate])

  /** A wall's edge lines (the only edges the wireframe draws). */
  const addEdges = (mesh: THREE.Mesh, role: NoirRole): THREE.LineSegments | null => {
    if (role !== 'wall') return null
    const edges = flatEdges(mesh.geometry, EDGE_THRESHOLD_DEG)
    if (!edges.getAttribute('position')?.count) {
      edges.dispose()
      return null
    }
    const line = new THREE.LineSegments(edges, kit.wallEdge)
    line.raycast = NO_RAYCAST
    line.userData = { __tourNoir: true }
    line.layers.mask = mesh.layers.mask
    mesh.add(line)
    return line
  }

  /** Restyles what is new under `roots` (the whole scene by default). */
  const scan = (roots: THREE.Object3D[] = [scene]) => {
    const nodes = liveSource.current.nodes as unknown as Record<string, NodeLike | undefined>
    const owners = buildLiveOwnerMap(nodes)
    const { meshes, hidden } = stash.current
    if (roots.length === 1 && roots[0] === scene) {
      // Meshes Pascal threw away (a moving door is rebuilt every frame) are let go. One it only took
      // out for a moment keeps its surface (pinned) and edges, and is simply not tracked again.
      for (const mesh of [...meshes.keys()]) if (!mesh.parent) meshes.delete(mesh)
    }
    let changed = false
    for (const root of roots) root.traverse((obj) => {
      if (isUnderTourNoir(obj)) return
      if (isSiteEnvironmentObject(obj, owners)) {
        // The site's boundary line goes. The ground stays, in the theme's ground colour: hiding it
        // would read as looking underground.
        if ((obj as THREE.Line).isLine) {
          if (!hidden.has(obj)) {
            hidden.set(obj, obj.visible)
            changed = true
          }
          obj.visible = false
        }
        const ground = obj as THREE.Mesh
        if (ground.isMesh && obj.userData?.[SITE_GROUND] !== 'veil' && !meshes.has(ground)) {
          const saved: MeshStash = {
            material: ground.material,
            castShadow: ground.castShadow,
            receiveShadow: ground.receiveShadow,
            role: 'ground',
            geometryUuid: ground.geometry.uuid,
            edge: null,
          }
          meshes.set(ground, saved)
          pinMaterial(ground, kit.ground, saved)
          changed = true
        }
        return
      }
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return
      const known = meshes.get(mesh)
      if (known) {
        if (mesh.geometry?.uuid !== known.geometryUuid) {
          // Rebuilt geometry: its edges are drawn again.
          known.edge?.removeFromParent()
          known.edge?.geometry.dispose()
          known.edge = addEdges(mesh, known.role)
          known.geometryUuid = mesh.geometry.uuid
          changed = true
        }
        return
      }
      if (materialIsInvisibleHitbox(mesh.material) || !mesh.visible || isTourMaterial(mesh.material)) return
      // Home Assistant's things keep their colours: connected nodes, and all that isn't the graph's.
      if (ownership(mesh, owners, keepRef.current) !== 'graph') return
      // what the plan leaves out (ceilings): its surface draws nothing. Never `visible = false`: Pascal
      // hangs a ceiling's items (the fans) under its mesh, and they would vanish with it
      const kind = hide?.size ? ownerKind(mesh, owners) : null
      const classified = kind && hide?.has(kind) ? { role: 'none' as const } : classifyMesh(mesh, owners)
      if (!classified) return
      const { role } = classified
      const saved: MeshStash = {
        material: mesh.material,
        castShadow: mesh.castShadow,
        receiveShadow: mesh.receiveShadow,
        role,
        geometryUuid: mesh.geometry.uuid,
        edge: addEdges(mesh, role),
      }
      meshes.set(mesh, saved)
      if (pinned(role)) pinMaterial(mesh, role === 'wall' ? kit.wall : kit.none, saved)
      mesh.castShadow = false
      mesh.receiveShadow = role === 'floor'
      changed = true
    })
    // the viewer draws on demand: a frame only when something was restyled
    if (changed) invalidate()
  }

  const restore = (mesh: THREE.Mesh, saved: MeshStash) => {
    saved.edge?.removeFromParent()
    saved.edge?.geometry.dispose()
    if (saved.surface) unpinMaterial(mesh, saved)
    mesh.castShadow = saved.castShadow
    mesh.receiveShadow = saved.receiveShadow
  }

  // Restyle on mount; restore every mesh before the viewer's own materials come back.
  useLayoutEffect(() => {
    const state = stash.current
    scan()
    return () => {
      for (const [mesh, saved] of state.meshes) restore(mesh, saved)
      state.meshes.clear()
      for (const [obj, visible] of state.hidden) obj.visible = visible
      state.hidden.clear()
      kit.dispose()
      invalidate()
    }
    // biome-ignore lint/correctness/useExhaustiveDependencies: mount and unmount only
  }, [])

  // A new set of connected nodes: give theirs back, and restyle the rest again.
  useEffect(() => {
    const { meshes } = stash.current
    const owners = buildLiveOwnerMap(liveSource.current.nodes as unknown as Record<string, NodeLike | undefined>)
    for (const [mesh, saved] of [...meshes]) {
      if (saved.role === 'ground' || ownership(mesh, owners, keep) === 'graph') continue
      restore(mesh, saved)
      meshes.delete(mesh)
    }
    scan()
    invalidate()
    // biome-ignore lint/correctness/useExhaustiveDependencies: on a new keep set only
  }, [keep])

  // Pascal culls what its walls, slabs and roofs hide from the eye (`attachOcclusionCuller` in
  // `@pascal-app/viewer`, through the renderer's drawing pipeline). With see-through walls that
  // would hide furniture in plain view, so this draws with frustum culling only, and gives
  // Pascal's culling back on unmount.
  const pipeline = (gl as unknown as { drawingPipeline?: CullingPipeline }).drawingPipeline
  const culling = useRef<{ own: CullingPipeline['isCulled']; before: CullingPipeline['isCulled'] } | null>(null)
  useEffect(() => {
    const frustumOnly = pipeline && Object.getPrototypeOf(pipeline)?.isCulled
    if (!pipeline || typeof frustumOnly !== 'function') return
    const own: CullingPipeline['isCulled'] = function (this: unknown, object, camera) {
      return frustumOnly.call(this, object, camera)
    }
    culling.current = { own, before: pipeline.isCulled }
    pipeline.isCulled = own
    invalidate()
    return () => {
      if (pipeline.isCulled === own) pipeline.isCulled = culling.current?.before
      culling.current = null
      invalidate()
    }
  }, [pipeline, invalidate])

  // The room picked: an outline on its floor. The home stays as it is, in colour.
  useEffect(() => {
    const picked = room ? roomOf(liveSource.current, room) : null
    if (!picked) return
    const outline = outlineMesh(picked, floorTop(picked, stash.current.meshes), kit)
    scene.add(outline)
    invalidate()
    return () => {
      outline.removeFromParent()
      for (const child of outline.children) (child as THREE.Mesh).geometry.dispose()
      invalidate()
    }
  }, [room, scene, kit, invalidate])

  useFrame((_, delta) => {
    const state = stash.current
    for (const obj of state.hidden.keys()) obj.visible = false
    // Pascal attaches its culler again when batches are rebuilt: keep it off.
    if (pipeline && culling.current && pipeline.isCulled !== culling.current.own) {
      culling.current.before = pipeline.isCulled
      pipeline.isCulled = culling.current.own
    }
    state.elapsed += delta
    if (state.elapsed >= RESCAN_INTERVAL_S) {
      state.elapsed = 0
      scan()
      return
    }
    // A door or window in motion is rebuilt as new meshes every frame: restyle it every frame, or
    // it would move in its own colours and snap to the wireframe only when it stops.
    // Pascal draws a frame before it rebuilds what moves, so this (run before the draw) styles the
    // last frame's rebuild. It keeps watching a few frames after the motion ends, for the rebuild
    // of the pose it comes to rest in.
    const { doorAnimations, windowAnimations, skylightAnimations } = useInteractive.getState()
    for (const id of [...Object.keys(doorAnimations), ...Object.keys(windowAnimations), ...Object.keys(skylightAnimations)]) state.moving.set(id, 6)
    const moving: THREE.Object3D[] = []
    for (const [id, left] of state.moving) {
      if (left <= 0) {
        state.moving.delete(id)
        continue
      }
      state.moving.set(id, left - 1)
      const obj = sceneRegistry.nodes.get(id as never)
      if (obj) moving.push(obj)
    }
    if (moving.length) scan(moving)
  })

  return null
}
