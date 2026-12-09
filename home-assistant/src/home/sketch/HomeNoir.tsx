import { sceneRegistry, useInteractive, useLiveNodeOverrides, useScene } from '@pascal-app/core'
import { getSceneTheme, SCENE_LAYER, SITE_GROUND, useViewer } from '@pascal-app/viewer'
import type { ViewerSource } from '@pascal-app/viewer/ui'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { and, float, Fn, If, int, length, Loop, mix, mrt, oneMinus, output, positionWorld, pow, screenSize, screenUV, select, smoothstep, uniform, uniformArray, uv, vec2, vec4 } from 'three/tsl'
import { LineBasicNodeMaterial, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type NodeMaterial } from 'three/webgpu'
import { planEdges } from '../../theme'
import { type DevelopRoom, insideOutline, roomOf } from './roomInk'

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

/** Where a picked room's storey cuts its walls open, above the room's floor (m): minimal's `cutHeight`. */
const CUT_HEIGHT = 0.3
/** The cut's height while no room is picked: above anything a home has. */
const NO_CUT = 1e6
/** Walls and what is set in or along them (`onWall`). */
const CUT_KINDS = new Set(['wall', 'door', 'window', 'garage-door', 'fence', 'fence-gate', 'column'])
/**
 * What the room cut opens: the storey's walls, fences and columns themselves, and what is set in
 * or hung on them, except the picked room's own (`ownedByRoom`): its doors, windows and gates, and
 * what hangs on its walls, stay whole, standing in the cut walls, so they can still be seen,
 * clicked and linked, and show their state (a door opening, blinds closing).
 */
const CUT_SOLIDS = new Set(['wall', 'fence', 'column'])
/**
 * Pascal's merged copy of a storey's walls (`@pascal-app/nodes` wall batching): once 8 or more of
 * a storey's walls share one set of finishes (outer walls, typically), they draw from this one mesh,
 * owned by the level, and their own meshes are taken off the scene layer. It is cut with them.
 */
const WALL_BATCH = 'wall-batch'
/** Set in a wall: what counts as the room's when it sits in one of the room's own walls. */
const ROOM_OPENING_KINDS = new Set(['door', 'window', 'garage-door', 'fence-gate'])
/** How far from a room's outline an opening's middle may be and still be in the room's wall (m). */
const OPENING_REACH = 0.4

const _keptBox = new THREE.Box3()
const _keptMiddle = new THREE.Vector3()
/**
 * Whether a mesh set in or hung on a wall is the picked room's: an opening (door, window, gate)
 * whose middle lies on the room's outline, within `OPENING_REACH`; anything else on a wall, whose
 * middle lies inside the room (so what hangs on the far side of a shared wall is not).
 */
function ownedByRoom(mesh: THREE.Mesh, kind: string | null | undefined, outline: readonly [number, number][]): boolean {
  const geometry = mesh.geometry
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  if (!geometry.boundingBox) return false
  mesh.updateWorldMatrix(true, false)
  _keptBox.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld).getCenter(_keptMiddle)
  const { x, z } = _keptMiddle
  if (kind && ROOM_OPENING_KINDS.has(kind)) {
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [ax, az] = outline[j]!
      const [bx, bz] = outline[i]!
      const dx = bx - ax, dz = bz - az
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-9)))
      if (Math.hypot(x - (ax + dx * t), z - (az + dz * t)) <= OPENING_REACH) return true
    }
    return false
  }
  return insideOutline(outline, x, z)
}

/** How many frames after a cut opens or closes everything is restyled every frame. */
const CUT_BURST_FRAMES = 45
/** How many frames after Pascal last rebuilt something (or moved a door or window) a cut storey is restyled every frame. */
const REBUILD_BURST_FRAMES = 40

/** The walls of a storey (all walls when it is unknown). */
function storeyWalls(source: ViewerSource, levelId: string | null): string[] {
  const nodes = source.nodes as unknown as Record<string, { type?: string; parentId?: string | null } | undefined>
  return Object.entries(nodes)
    .filter(([, node]) => node?.type === 'wall' && (levelId == null || node.parentId === levelId))
    .map(([id]) => id)
}

const cutCache = new WeakMap<THREE.Material, THREE.Material>()
/** The room cut's height, a float uniform (`kit.cutY`). */
type CutUniform = Parameters<typeof positionWorld.y.lessThan>[0]

/**
 * A mesh's own material, drawn only below the room cut (`cutY`). Pascal's node materials are
 * cloned; a plain three.js one is copied into its node twin first. Hit boxes and anything else are
 * left as they are. Single-sided, as every material here: the cut walls' tops are one flat lid (`wallLid`).
 */
function cutSurface(source: THREE.Material, cutY: CutUniform): THREE.Material {
  if (source.visible === false) return source
  const known = cutCache.get(source)
  if (known) return known
  let made: NodeMaterial
  try {
    if ((source as NodeMaterial).isNodeMaterial) made = source.clone() as NodeMaterial
    else if ((source as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
      made = new MeshPhysicalNodeMaterial()
      THREE.MeshPhysicalMaterial.prototype.copy.call(made, source as THREE.MeshPhysicalMaterial)
    } else if ((source as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
      made = new MeshStandardNodeMaterial()
      THREE.MeshStandardMaterial.prototype.copy.call(made, source as THREE.MeshStandardMaterial)
    } else return source
  } catch {
    return source
  }
  const below = positionWorld.y.lessThan(cutY)
  made.maskNode = made.maskNode ? and(made.maskNode as typeof below, below) : below
  made.userData.__tourNoir = true
  made.userData.__cutOf = source
  cutCache.set(source, made)
  return made
}

const _corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
/** Where two cut points count as one (m): slices of neighbouring triangles meet there. */
const LID_WELD = 1e-4

/**
 * The flat lid over walls cut at `y` (world): each wall's section at that height, sliced from its
 * own triangles, joined into closed outlines and filled, all in one mesh facing up (one draw for
 * the whole storey). A door's opening is no wall at that height, so the lid leaves it open.
 * Walls drawn in layers (a body and its finishes) give outlines that overlap: one flat tone, so
 * they read as one.
 */
function wallLid(walls: THREE.Mesh[], y: number): THREE.BufferGeometry | null {
  const out: number[] = []
  const key = (x: number, z: number) => `${Math.round(x / LID_WELD)},${Math.round(z / LID_WELD)}`
  for (const mesh of walls) {
    const position = mesh.geometry.getAttribute('position')
    if (!position) continue
    const index = mesh.geometry.getIndex()
    mesh.updateWorldMatrix(true, false)
    const count = index ? index.count : position.count
    // the section's pieces, and which pieces meet at each point
    const pieces: [number, number, number, number][] = []
    const at = new Map<string, number[]>()
    for (let i = 0; i + 2 < count; i += 3) {
      for (let k = 0; k < 3; k++) _corners[k]!.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld)
      const cuts: number[] = []
      for (let k = 0; k < 3; k++) {
        const p = _corners[k]!, q = _corners[(k + 1) % 3]!
        const dp = p.y - y, dq = q.y - y
        if (dp < 0 === dq < 0) continue
        const t = dp / (dp - dq)
        cuts.push(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t)
      }
      if (cuts.length !== 4) continue
      const [ax, az, bx, bz] = cuts as [number, number, number, number]
      if (key(ax, az) === key(bx, bz)) continue
      const n = pieces.push([ax, az, bx, bz]) - 1
      for (const k of [key(ax, az), key(bx, bz)]) {
        const list = at.get(k)
        if (list) list.push(n)
        else at.set(k, [n])
      }
    }
    // pieces joined end to end into closed outlines, each filled
    const used = new Uint8Array(pieces.length)
    for (let first = 0; first < pieces.length; first++) {
      if (used[first]) continue
      used[first] = 1
      const [sx, sz, ex, ez] = pieces[first]!
      const outline = [new THREE.Vector2(sx, sz)]
      const start = key(sx, sz)
      let x = ex, z = ez
      let closed = false
      for (let guard = 0; guard < pieces.length; guard++) {
        const here = key(x, z)
        if (here === start) {
          closed = true
          break
        }
        outline.push(new THREE.Vector2(x, z))
        const next = at.get(here)?.find((n) => !used[n])
        if (next === undefined) break
        used[next] = 1
        const [ax, az, bx, bz] = pieces[next]!
        if (key(ax, az) === here) {
          x = bx; z = bz
        } else {
          x = ax; z = az
        }
      }
      if (!closed || outline.length < 3) continue
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outline, [])) {
        const p = outline[a!]!, q = outline[b!]!, r = outline[c!]!
        // facing up: (q - p) × (r - p) has a positive y
        const up = (q.y - p.y) * (r.x - p.x) - (q.x - p.x) * (r.y - p.y) > 0
        const [m, o] = up ? [q, r] : [r, q]
        out.push(p.x, y, p.y, m.x, y, m.y, o.x, y, o.y)
      }
    }
  }
  if (out.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
  geometry.computeVertexNormals()
  return geometry
}

/** A mesh's material (or each of its materials) cut by the room cut. */
function cutMaterials(material: THREE.Material | THREE.Material[], cutY: CutUniform) {
  return Array.isArray(material) ? material.map((m) => cutSurface(m, cutY)) : cutSurface(material, cutY)
}

/**
 * The room fade: while a room is picked, everything outside it is blended into the backdrop's
 * gradient, as far as the palette's `fade` says. It is a colour fade, not transparency: every surface stays
 * solid, so nothing is sorted or drawn twice, Pascal's ink and shading keep their depth and
 * normals, and see-through dither (which the ink would outline pixel by pixel) is not needed.
 *
 * Every material gets the fade once, when the plan first sees it (behind the loader), and keeps it:
 * picking a room only sets uniforms, so no shader is ever built for it. With no room picked the
 * fade is one uniform branch per pixel; with one, a point-in-outline test over the room's corners.
 */
/** The most outline corners the shader takes (a longer outline is thinned to this). */
const ROOM_FADE_POINTS = 96
/** How long the fade takes to come in or go (s). */
const ROOM_FADE_SECONDS = 0.35

type Fade = ReturnType<typeof createFade>

function createFade(backdrop: Parameters<typeof mix>[1], fade: number) {
  /** 0 with no room picked, 1 with one: eased in and out by `HomeNoir`. */
  const amount = uniform(0)
  /** How far the outside blends into the backdrop (the palette's `fade`). */
  const strength = uniform(fade)
  const count = uniform(0, 'int')
  const points = uniformArray(Array.from({ length: ROOM_FADE_POINTS }, () => new THREE.Vector2()), 'vec2')
  // an outline corner, typed as the vec2 it is (the array's element is typed loosely)
  const corner = (index: Parameters<typeof points.element>[0]) => points.element(index) as unknown as ReturnType<typeof vec2>
  /** The room's height range (world, m): the storey's floor to its ceiling. */
  const yMin = uniform(0)
  const yMax = uniform(0)

  // How faded this pixel is: 0 in the room (or with none picked), up to 1 - opacity outside it.
  const outside = Fn(() => {
    const faded = float(0).toVar()
    If(amount.greaterThan(0), () => {
      const p = positionWorld
      const inside = float(0).toVar()
      If(p.y.greaterThan(yMin).and(p.y.lessThan(yMax)), () => {
        // even-odd rule over the outline's edges, (x, z) world
        const j = int(count.sub(1)).toVar()
        Loop({ start: int(0), end: count, type: 'int', condition: '<' }, ({ i }) => {
          const a = corner(i)
          const b = corner(j)
          const aAbove = select(a.y.greaterThan(p.z), float(1), float(0))
          const bAbove = select(b.y.greaterThan(p.z), float(1), float(0))
          const crossX = b.x.sub(a.x).mul(p.z.sub(a.y)).div(b.y.sub(a.y)).add(a.x)
          If(aAbove.notEqual(bAbove).and(p.x.lessThan(crossX)), () => {
            inside.assign(oneMinus(inside))
          })
          j.assign(i)
        })
      })
      faded.assign(amount.mul(oneMinus(inside)).mul(strength))
    })
    return faded
  })

  // every material given the fade, and the output it had before (strong: given back on unmount)
  const original = new Map<NodeMaterial, NodeMaterial['outputNode']>()
  /** Gives a node material the fade, in place, once. Its output (lit, before tone mapping) blends toward the backdrop. */
  const patch = (material: NodeMaterial) => {
    if (original.has(material)) return
    original.set(material, material.outputNode)
    const base = (material.outputNode ?? output) as typeof output
    material.outputNode = vec4(mix(base.rgb, backdrop, outside()), base.a)
    material.needsUpdate = true
  }
  /** Whether a material has the fade (patched, or one of the plain materials' twins). */
  const has = (material: THREE.Material) => original.has(material as NodeMaterial)
  /** Takes the fade off every material it was put on (they draw as Pascal made them again). */
  const unpatchAll = () => {
    for (const [material, before] of original) {
      material.outputNode = before ?? null
      material.needsUpdate = true
    }
    original.clear()
  }

  /** The picked room: its outline (world x, z), floor and height. */
  const room = (picked: DevelopRoom, floorY: number) => {
    const step = Math.max(1, Math.ceil(picked.outline.length / ROOM_FADE_POINTS))
    let n = 0
    for (let i = 0; i < picked.outline.length && n < ROOM_FADE_POINTS; i += step) {
      const [x, z] = picked.outline[i]!
      ;(points.array[n++] as THREE.Vector2).set(x, z)
    }
    count.value = n
    yMin.value = floorY - FLOOR_SLACK
    yMax.value = floorY + picked.height
  }

  return { amount, strength, patch, has, unpatchAll, room }
}

const fadeTwins = new WeakMap<THREE.Material, THREE.Material>()
/** A plain three.js material's node twin, made once and shared, so the fade can go on it. */
function fadeTwin(source: THREE.Material, fade: Fade): THREE.Material {
  const known = fadeTwins.get(source)
  if (known) return known
  let made: NodeMaterial
  try {
    if ((source as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
      made = new MeshPhysicalNodeMaterial()
      THREE.MeshPhysicalMaterial.prototype.copy.call(made, source as THREE.MeshPhysicalMaterial)
    } else if ((source as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
      made = new MeshStandardNodeMaterial()
      THREE.MeshStandardMaterial.prototype.copy.call(made, source as THREE.MeshStandardMaterial)
    } else return source
  } catch {
    return source
  }
  made.userData.__fadeOf = source
  fade.patch(made)
  fadeTwins.set(source, made)
  return made
}

/**
 * A mesh's material(s) with the room fade: node materials get it in place, plain three.js ones are
 * swapped for their node twins (shared, so batches stay batched). Hit boxes, hidden materials and
 * the plan's own are left alone. Returns what the mesh should wear.
 */
function fadeMaterials(material: THREE.Material | THREE.Material[], fade: Fade, twins: boolean): THREE.Material | THREE.Material[] {
  const one = (m: THREE.Material): THREE.Material => {
    if (!m || m.visible === false || isTourMaterial(m) || fade.has(m)) return m
    if ((m as NodeMaterial).isNodeMaterial) {
      fade.patch(m as NodeMaterial)
      return m
    }
    return twins ? fadeTwin(m, fade) : m
  }
  return Array.isArray(material) ? material.map(one) : one(material)
}

type Palette = {
  bg: string
  ground: string
  /** The ground's light in the middle of the screen, behind the plan. */
  glow: string
  edge: string
  wallEdgeOpacity: number
  /** The picked room's glowing outline: the cyan of Pascal's hover outline on furniture. */
  room: string
  /** The top of a wall cut open while a room is picked: one flat tone, like a section's poché (minimal's `section`). */
  section: string
  /**
   * How far what lies outside a picked room blends into the backdrop (0 to 1). The blend is in the
   * renderer's linear light, where a dark backdrop dims by about half and a light one washes out
   * fast: the light theme blends less, so both dim alike and keep their colours and textures.
   */
  fade: number
}

/** The guided tour's X-ray (`pascal/src/tour/ink.ts` THEMES): the ground and ink edges; walls keep their own colours. */
const PALETTES: Record<'noir' | 'paper', Palette> = {
  noir: {
    bg: '#08090a',
    ground: '#0c0d0f',
    glow: '#3a3e44',
    edge: '#f1f3f6',
    wallEdgeOpacity: 0.6,
    room: '#00aaff',
    section: '#5b5f66',
    fade: 0.9,
  },
  paper: {
    bg: '#f2f1ec',
    ground: '#eae8e2',
    glow: '#ffffff',
    edge: '#2b2d31',
    wallEdgeOpacity: 0.6,
    room: '#00aaff',
    section: '#a9abb1',
    fade: 0.4,
  },
}

/** The sky over the home, from the Home Assistant weather (`skyFor`). */
export type SkyCover = 'clear' | 'fair' | 'cloudy' | 'overcast'

/** How each sky changes the rig: the key (the sun) dims, cools and gives way to the ambient as the
    clouds close in. Fair is the rig as it always was. */
const SKY_LIGHT: Record<SkyCover, { key: number; ambient: number; color: string }> = {
  clear: { key: 1.2, ambient: 0.85, color: '#fff4e2' },
  fair: { key: 1, ambient: 1, color: '#ffffff' },
  cloudy: { key: 0.65, ambient: 1.15, color: '#f1f4fb' },
  overcast: { key: 0.35, ambient: 1.3, color: '#e4eaf4' },
}

/** Pascal's scene theme for the tour: the Noir editor's background, ground and light rig, lit for the sky. */
function tourAppearance(dark: boolean, sky: SkyCover) {
  const light = SKY_LIGHT[sky]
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
    ambient: { color: '#ffffff', intensity: (dark ? 1.15 : 2) * light.ambient },
    hemi: undefined,
    lights: [
      { position: [-9, 16, 8] as [number, number, number], color: light.color, intensity: (dark ? 2.2 : 2.4) * light.key, castShadow: true },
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
  /** Its own plain three.js material(s), while it wears their node twins for the room fade (`fadeMaterials`). */
  fadeFrom?: THREE.Material | THREE.Material[]
  /** What the fade left on it: anything else there now is Pascal's new material, to fade again. */
  worn?: THREE.Material | THREE.Material[]
  /** The kind of the graph node it belongs to, and its storey: what the room cut opens. */
  kind?: string | null
  levelId?: string | null
  /** Hung on or set in something the room cut opens (a mirror on a wall): cut with it. */
  onWall?: boolean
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
  // One flat light in the middle of the screen, darker toward its edges: a 2D radial gradient that
  // stays put wherever the camera looks, down at the ground or up at the sky. The ground and the
  // backdrop behind everything (`ScreenBackdrop`) both wear it, unlit, so they meet without a seam.
  const groundEdge = uniform(new THREE.Color(palette.ground))
  const groundGlow = uniform(new THREE.Color(palette.glow))
  const fromMiddle = length(screenUV.sub(0.5).mul(vec2(screenSize.x.div(screenSize.y), 1)))
  const screenGlow = mix(groundGlow, groundEdge, smoothstep(0.05, 0.85, fromMiddle))
  // the site's ground, whatever finish the project gives it
  const ground = new MeshBasicNodeMaterial({ color: palette.ground })
  ground.colorNode = screenGlow
  // the backdrop: the inside of a sphere around the camera
  const backdrop = new MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false })
  backdrop.colorNode = screenGlow
  // what lies outside a picked room fades into that same gradient
  const fade = createFade(screenGlow, palette.fade)
  const wallEdge = new LineBasicNodeMaterial({ color: palette.edge, transparent: true, opacity: palette.wallEdgeOpacity, depthWrite: false })
  // Draws nothing: the mesh stays in the scene (and visible), so what Pascal parents under it still draws.
  const none = new MeshStandardNodeMaterial({ visible: false })
  // The picked room's outline on its floor, glowing as Pascal's hover outline does on furniture: a
  // thin bright core, and a soft halo either side added to the floor under it. Steady, not
  // pulsing: a pulse would draw a frame every frame while a room is picked.
  const roomColor = uniform(new THREE.Color(palette.room))
  const sectionColor = uniform(new THREE.Color(palette.section))
  // The room cut: walls drawn below `cutY` (world, m) only; far above everything until a room is picked.
  const cutY = uniform(NO_CUT)
  // The lid over the cut walls (`wallLid`): flat, facing up.
  const section = new MeshBasicNodeMaterial()
  section.colorNode = sectionColor
  // the lid over the cut walls fades with them
  fade.patch(section)
  const onFloor = { depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }
  const outline = new MeshBasicNodeMaterial(onFloor)
  outline.colorNode = roomColor.mul(OUTLINE_CORE_STRENGTH)
  // tinted over what is behind it, not added: added light washes to white over a light scene
  const halo = new MeshBasicNodeMaterial({ ...onFloor, transparent: true })
  halo.colorNode = roomColor
  // the light wall rising from the outline: strongest at the floor, gone at its top (`uv().y` runs up it)
  halo.opacityNode = pow(oneMinus(uv().y), CURTAIN_FALLOFF).mul(CURTAIN_STRENGTH)
  // Lines and the outline write nothing to the scene pass's normals and diffuse colour (as Pascal's
  // own dust and light glows do), so the screen-space ink doesn't draw around them.
  for (const material of [wallEdge, outline, halo]) material.mrtNode = mrt({ output, diffuseColor: vec4(0), normal: vec4(0) })
  for (const material of [ground, backdrop, wallEdge, none, outline, halo, section]) material.userData.__tourNoir = true
  // the edge lines are a setting (`planEdges`), off unless the visitor turns them on
  wallEdge.visible = false
  return {
    ground, backdrop, wallEdge, none, outline, halo, section, cutY, fade,
    /** Whether the wireframe draws its edge lines. */
    edges(on: boolean) {
      wallEdge.visible = on
    },
    paint(next: Palette) {
      ground.color.set(next.ground)
      groundEdge.value.set(next.ground)
      groundGlow.value.set(next.glow)
      wallEdge.color.set(next.edge)
      wallEdge.opacity = next.wallEdgeOpacity
      roomColor.value.set(next.room)
      sectionColor.value.set(next.section)
      fade.strength.value = next.fade
    },
    dispose() {
      for (const material of [ground, backdrop, wallEdge, none, outline, halo, section]) material.dispose()
    },
  }
}

/** three's drawing pipeline, as far as this touches it: which objects a render skips. */
type CullingPipeline = { isCulled?: (object: THREE.Object3D, camera: THREE.Camera) => boolean }

/** Whether a role wears the wireframe's surface: what the plan leaves out (nothing). Walls keep their own materials. */
function pinned(role: NoirRole): boolean {
  return role === 'none'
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

/** Whether any node a mesh belongs to, near or far, is of one of `kinds`: a mirror on a wall is. */
function hostedBy(mesh: THREE.Object3D, owners: Map<THREE.Object3D, NodeOwner>, kinds: ReadonlySet<string>): boolean {
  for (let at: THREE.Object3D | null = mesh; at; at = at.parent) {
    const owner = owners.get(at)
    if (owner && kinds.has(owner.kind)) return true
  }
  return false
}

/** The kind of the Pascal node a mesh belongs to: its nearest owner in the graph. */
function ownerKind(mesh: THREE.Object3D, owners: Map<THREE.Object3D, NodeOwner>): string | null {
  for (let at: THREE.Object3D | null = mesh; at; at = at.parent) {
    const owner = owners.get(at)
    if (owner) return owner.kind
  }
  return null
}

/** The picked room's outline (m): its bright core on the floor, and its lift off the floor. */
const OUTLINE_CORE_WIDTH = 0.035
const OUTLINE_LIFT = 0.01
/** How bright the core is (over 1: it reads as light, as the hover outline does). */
const OUTLINE_CORE_STRENGTH = 2.2
/** The wall of light rising from the outline, like a spawn zone: its height (m), its strength at the floor, how fast it fades going up. */
const CURTAIN_HEIGHT = 1.1
const CURTAIN_STRENGTH = 0.55
const CURTAIN_FALLOFF = 1.8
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

/**
 * A wall of light standing on a room's outline, from `y` up `height`, with `uv().y` running up it
 * (0 at the floor, 1 at the top). Each side is in it twice, wound both ways, so it shows from inside
 * and outside with a single-sided material.
 */
function outlineCurtain(room: DevelopRoom, y: number, height: number): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const { outline } = room
  const top = y + height
  for (let i = 0; i < outline.length; i++) {
    const [ax, az] = outline[i]!
    const [bx, bz] = outline[(i + 1) % outline.length]!
    if (Math.hypot(bx - ax, bz - az) < 1e-6) continue
    const a0 = [ax, y, az], a1 = [ax, top, az], b0 = [bx, y, bz], b1 = [bx, top, bz]
    const quad: [number[], number][] = [[a0, 0], [b0, 0], [a1, 1], [b0, 0], [b1, 1], [a1, 1]]
    for (const [p, v] of quad) { positions.push(...p); uvs.push(0, v) }
    for (const [p, v] of [...quad].reverse()) { positions.push(...p); uvs.push(0, v) }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  return geometry
}

/** The picked room on its floor: a wall of light rising from its outline, fading up, and the bright core at its foot. Two draws. */
function outlineMesh(room: DevelopRoom, floorY: number, materials: { outline: THREE.Material; halo: THREE.Material }): THREE.Group {
  const group = new THREE.Group()
  group.userData = { __tourNoir: true }
  const y = floorY + OUTLINE_LIFT
  const parts: [THREE.BufferGeometry, THREE.Material, number][] = [
    [outlineCurtain(room, y, CURTAIN_HEIGHT), materials.halo, 1],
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
/**
 * The backdrop behind everything: a sphere around the camera, seen from inside, wearing the screen's
 * radial gradient, so the sky shows the same light in the middle as the ground. It follows the
 * camera (moved before each draw), sits well inside the far plane and writes depth there, so
 * Pascal's pipeline treats it as the scene's own (its temporal smoothing leaves the far plane black).
 * It casts and takes no shadow, and pointers go through it.
 */
function useScreenBackdrop(material: THREE.Material) {
  const scene = useThree((s) => s.scene)
  const mesh = useMemo(() => {
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material)
    sphere.name = 'home-screen-backdrop'
    sphere.frustumCulled = false
    sphere.castShadow = false
    sphere.receiveShadow = false
    sphere.renderOrder = -1000
    sphere.raycast = () => {}
    sphere.layers.set(SCENE_LAYER)
    return sphere
  }, [material])
  useEffect(() => {
    scene.add(mesh)
    return () => {
      scene.remove(mesh)
      mesh.geometry.dispose()
    }
  }, [scene, mesh])
  // before Pascal draws (priority 1): centred on the camera, halfway to its far plane
  useFrame(({ camera }) => {
    mesh.position.copy(camera.position)
    mesh.scale.setScalar((camera as THREE.PerspectiveCamera).far * 0.5)
  })
}

export function HomeNoir({ source, keep, hide, room = null, sky = 'fair' }: {
  source: ViewerSource
  /** The sky from the Home Assistant weather: it sets the light (fair with no weather entity). */
  sky?: SkyCover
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
    /** Frames left to restyle every frame, not every half second: Pascal rebuilds what a cut opens or closes. */
    burst: 0,
  })

  // The Noir theme and Pascal's ink edges; the viewer's own look comes back on unmount. Set on the
  // store directly, so nothing is written to the visitor's saved preferences.
  const appearance = useMemo(() => tourAppearance(dark, sky), [dark, sky])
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

  /**
   * The room cut: while a room is picked, every wall of its storey (and what is set in them) is
   * drawn only up to `CUT_HEIGHT` above the room's floor, and one flat lid covers the cut walls'
   * open tops in the section tone. `cutting` is the storey cut, `cut` each cut mesh with its own
   * material, `lid` the lid and the wall shapes it was sliced from.
   */
  const cutting = useRef<{ levelId: string | null; outline: [number, number][] } | null>(null)
  const cut = useRef(new Map<THREE.Mesh, THREE.Material | THREE.Material[]>())
  const lid = useRef<{ mesh: THREE.Mesh | null; signature: string }>({ mesh: null, signature: '' })

  /** Gives a mesh its own material back. */
  const uncut = (mesh: THREE.Mesh) => {
    const own = cut.current.get(mesh)
    if (own === undefined) return
    if (isTourMaterial(mesh.material)) mesh.material = own
    cut.current.delete(mesh)
  }

  /** Cuts what the picked room's storey should show cut, and nothing else; keeps up with Pascal's own reassignments. */
  const applyCut = () => {
    const storey = cutting.current
    const { meshes } = stash.current
    for (const [mesh, saved] of meshes) {
      const wanted = storey != null && mesh.parent != null
        && (storey.levelId == null || saved.levelId === storey.levelId)
        && ((saved.kind != null && CUT_SOLIDS.has(saved.kind)) || mesh.name === WALL_BATCH
          || ((saved.onWall || (saved.kind != null && CUT_KINDS.has(saved.kind))) && !ownedByRoom(mesh, saved.kind, storey.outline)))
      const known = cut.current.has(mesh)
      if (!wanted) {
        if (known) uncut(mesh)
        continue
      }
      // Pascal gave it a material of its own since: that one is cut now.
      if (known && isTourMaterial(mesh.material)) continue
      const own = mesh.material
      mesh.material = cutMaterials(own, kit.cutY)
      cut.current.set(mesh, own)
    }
    for (const mesh of [...cut.current.keys()]) if (!meshes.has(mesh)) uncut(mesh)
    fitLid()
  }

  /** The lid over the cut walls, sliced again only when a wall's shape or the cut height changed. */
  const fitLid = () => {
    const state = lid.current
    const walls: THREE.Mesh[] = []
    if (cutting.current) {
      for (const mesh of cut.current.keys()) {
        const kind = stash.current.meshes.get(mesh)?.kind
        if (mesh.parent && (kind === 'wall' || kind === 'fence') && !(mesh as THREE.InstancedMesh).isInstancedMesh) walls.push(mesh)
      }
    }
    const signature = walls.length ? `${kit.cutY.value}|${walls.map((m) => m.geometry.uuid).join(',')}` : ''
    if (signature === state.signature) return
    state.signature = signature
    state.mesh?.removeFromParent()
    state.mesh?.geometry.dispose()
    state.mesh = null
    const geometry = walls.length ? wallLid(walls, kit.cutY.value) : null
    if (!geometry) return
    const mesh = new THREE.Mesh(geometry, kit.section)
    mesh.raycast = NO_RAYCAST
    mesh.userData = { __tourNoir: true }
    mesh.castShadow = false
    mesh.receiveShadow = false
    scene.add(mesh)
    state.mesh = mesh
    invalidate()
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
        // Pascal gave it a material of its own since: the fade goes on that one too
        if (known.role !== 'none' && known.role !== 'ground' && mesh.material !== known.worn && !isTourMaterial(mesh.material)) {
          if (fadeMesh(mesh, known)) changed = true
        }
        return
      }
      if (materialIsInvisibleHitbox(mesh.material) || !mesh.visible || isTourMaterial(mesh.material)) return
      // Home Assistant's things keep their colours: connected nodes, and all that isn't the graph's.
      // A connected node still fades outside a picked room, as everything else does (its effects
      // draw beside it and never touch its own materials, so plain ones get their node twins too).
      const owned = ownership(mesh, owners, keepRef.current)
      if (owned === 'kept') fadeKept(mesh)
      if (owned !== 'graph') return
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
        kind: kind ?? ownerKind(mesh, owners),
        levelId: 'levelId' in classified ? classified.levelId : null,
        onWall: hostedBy(mesh, owners, CUT_KINDS),
      }
      meshes.set(mesh, saved)
      if (pinned(role)) pinMaterial(mesh, kit.none, saved)
      else fadeMesh(mesh, saved)
      mesh.castShadow = false
      mesh.receiveShadow = role === 'floor'
      changed = true
    })
    // the viewer draws on demand: a frame only when something was restyled
    if (changed) invalidate()
  }

  /**
   * Gives a mesh the room fade (`fadeMaterials`), now, while the plan is drawn for the first time:
   * a room pick then builds no shader. Whether its material was swapped for a twin.
   */
  const fadeMesh = (mesh: THREE.Mesh, saved: MeshStash) => {
    const before = mesh.material
    const next = fadeMaterials(before, kit.fade, true)
    const swapped = Array.isArray(before) && Array.isArray(next) ? next.some((m, i) => m !== before[i]) : next !== before
    if (swapped) {
      saved.fadeFrom = before
      mesh.material = next
    }
    saved.worn = mesh.material
    return swapped
  }

  /** Connected nodes' meshes given their fade twins, with what they wore before. */
  const keptFaded = useRef(new Map<THREE.Mesh, { from: THREE.Material | THREE.Material[]; worn: THREE.Material | THREE.Material[] }>())
  const fadeKept = (mesh: THREE.Mesh) => {
    const known = keptFaded.current.get(mesh)
    if (known && mesh.material === known.worn) return
    const before = mesh.material
    const next = fadeMaterials(before, kit.fade, true)
    const swapped = Array.isArray(before) && Array.isArray(next) ? next.some((m, i) => m !== before[i]) : next !== before
    if (!swapped) return
    mesh.material = next
    keptFaded.current.set(mesh, { from: before, worn: next })
  }

  const restore = (mesh: THREE.Mesh, saved: MeshStash) => {
    uncut(mesh)
    // its own plain material back, where the fade's twin is still on
    if (saved.fadeFrom && mesh.material === saved.worn) mesh.material = saved.fadeFrom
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
      for (const [mesh, { from, worn }] of keptFaded.current) if (mesh.material === worn) mesh.material = from
      keptFaded.current.clear()
      kit.fade.unpatchAll()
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

  // A new set of hidden kinds (ceilings come back on a floor without rooms, the roof): everything
  // is given back and restyled again, so what was left out draws and what is now left out goes.
  const firstHide = useRef(true)
  useEffect(() => {
    if (firstHide.current) {
      firstHide.current = false
      return
    }
    const { meshes } = stash.current
    for (const [mesh, saved] of [...meshes]) {
      if (saved.role === 'ground') continue
      restore(mesh, saved)
      meshes.delete(mesh)
    }
    scan()
    invalidate()
    // biome-ignore lint/correctness/useExhaustiveDependencies: on a new hide set only
  }, [hide])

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

  // The room fade, eased in and out over `ROOM_FADE_SECONDS`: a frame is asked for until it is there.
  const fadeTarget = useRef(0)
  const fadeAt = useRef(0)
  useFrame((_, delta) => {
    const at = fadeAt.current
    const target = fadeTarget.current
    if (at === target) return
    // a stalled frame (the cut's first build) does not skip the fade
    const step = Math.min(delta, 1 / 30) / ROOM_FADE_SECONDS
    const next = target > at ? Math.min(target, at + step) : Math.max(target, at - step)
    fadeAt.current = next
    kit.fade.amount.value = next * next * (3 - 2 * next)
    invalidate()
  })

  // The room picked: an outline on its floor. The home stays as it is, in colour.
  useEffect(() => {
    const picked = room ? roomOf(liveSource.current, room) : null
    if (!picked) return
    const floorY = floorTop(picked, stash.current.meshes)
    const outline = outlineMesh(picked, floorY, kit)
    scene.add(outline)
    // Every wall of the room's storey cut open, as minimal opens a room, but all round.
    cutting.current = { levelId: picked.levelId, outline: picked.outline }
    kit.cutY.value = floorY + CUT_HEIGHT
    applyCut()
    // the rest of the plan fades: uniforms only, no shader is built
    kit.fade.room(picked, floorY)
    fadeTarget.current = 1
    // Pascal draws doors, windows and what hangs on walls from shared batches, in their own
    // materials. An empty live override on their walls (what a drag puts there; it changes nothing)
    // takes them out, so each draws itself, cut; when it goes they join their batches again, whole.
    const overrides = useLiveNodeOverrides.getState()
    const walls = storeyWalls(liveSource.current, picked.levelId).filter((id) => overrides.get(id) === undefined)
    overrides.setMany(walls.map((id) => [id, {}] as const))
    stash.current.burst = CUT_BURST_FRAMES
    invalidate()
    return () => {
      fadeTarget.current = 0
      cutting.current = null
      kit.cutY.value = NO_CUT
      applyCut()
      const live = useLiveNodeOverrides.getState()
      // only ours: still empty (a drag since would have put its own values there)
      for (const id of walls) {
        const now = live.get(id)
        if (now && Object.keys(now).length === 0) live.clear(id)
      }
      stash.current.burst = CUT_BURST_FRAMES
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
    // With the storey cut, whatever Pascal rebuilds (a window coming to rest, then the wall it sits
    // in) must be cut again at once, not at the next rescan, or it stands whole for a moment.
    if (cutting.current) {
      const { doorAnimations, windowAnimations, skylightAnimations } = useInteractive.getState()
      const busy = useScene.getState().dirtyNodes.size > 0
        || Object.keys(doorAnimations).length > 0 || Object.keys(windowAnimations).length > 0 || Object.keys(skylightAnimations).length > 0
      if (busy) state.burst = Math.max(state.burst, REBUILD_BURST_FRAMES)
    }
    if (state.burst > 0) state.burst--
    if (state.elapsed >= RESCAN_INTERVAL_S || state.burst > 0) {
      state.elapsed = 0
      if (state.burst > 0) invalidate()
      scan()
      if (cutting.current) applyCut()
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
    if (!moving.length) return
    if (cutting.current) {
      // With the storey cut, the motion rebuilds the opening and the wall it sits in: both are cut
      // again this frame, or they would draw whole until the next rescan and the walls would blink.
      scan()
      applyCut()
      invalidate()
    } else scan(moving)
  })

  // Pascal rebuilds in its own frame callbacks (priority 0) and draws at priority 1 (its
  // post-processing). A window coming to rest, and the wall it sits in, are rebuilt in that gap:
  // cut them there, after the rebuild and before the draw, or they show whole for a frame.
  useFrame(() => {
    if (!cutting.current || stash.current.burst <= 0) return
    scan()
    applyCut()
  }, LATE_PRIORITY)

  useScreenBackdrop(kit.backdrop)

  return null
}

/** Between Pascal's frame callbacks (0) and its draw (1, `post-processing`). */
const LATE_PRIORITY = 0.5
