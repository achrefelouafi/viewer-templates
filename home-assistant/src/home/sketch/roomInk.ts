import type { ViewerSource } from '@pascal-app/viewer/ui'
import { Matrix4, Vector3 } from 'three'

/**
 * The rooms of the plan in the world: a zone's outline through its level's transform, its floor and
 * ceiling heights. The picked room's outline is drawn on its floor (`HomeNoir`), and the camera
 * frames the room by it.
 */

type GraphNode = { id: string; type: string; parentId?: string | null; polygon?: unknown; ceilingHeight?: unknown; height?: unknown }

export type DevelopRoom = {
  id: string
  levelId: string | null
  outline: [number, number][]
  centre: [number, number]
  floorY: number
  height: number
}

const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

function levelOf(nodes: Readonly<Record<string, GraphNode | undefined>>, id: string): string | null {
  let node = nodes[id]
  for (let guard = 0; node && guard < 32; guard++) {
    if (node.type === 'level') return node.id
    node = node.parentId ? nodes[node.parentId] : undefined
  }
  return null
}

/** A room (zone) in the world now: its outline through its level's transform. */
export function roomOf(source: ViewerSource, zoneId: string): DevelopRoom | null {
  const nodes = source.nodes as unknown as Readonly<Record<string, GraphNode | undefined>>
  const zone = nodes[zoneId]
  const raw = zone?.polygon as [number, number][] | { points?: [number, number][] } | undefined
  const polygon = Array.isArray(raw) ? raw : (raw?.points ?? [])
  if (!zone || polygon.length < 3) return null
  const levelId = levelOf(nodes, zoneId)
  const level = levelId ? source.objectFor(levelId) : undefined
  level?.updateWorldMatrix(true, false)
  const matrix = level?.matrixWorld ?? new Matrix4()
  const p = new Vector3()
  const outline = polygon.map(([x, z]) => {
    p.set(x, 0, z).applyMatrix4(matrix)
    return [p.x, p.z] as [number, number]
  })
  const floorY = p.set(0, 0, 0).applyMatrix4(matrix).y
  const centre = centroid(outline)
  return {
    id: zoneId,
    levelId,
    outline,
    centre,
    floorY,
    height: num(zone.ceilingHeight, num(levelId ? nodes[levelId]?.height : undefined, 2.7)),
  }
}

/** Whether a world point (x, z) is inside an outline. */
export function insideOutline(outline: readonly [number, number][], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [xi, zi] = outline[i]!
    const [xj, zj] = outline[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function centroid(outline: [number, number][]): [number, number] {
  let area = 0
  let x = 0
  let z = 0
  outline.forEach(([x1, z1], i) => {
    const [x2, z2] = outline[(i + 1) % outline.length]!
    const cross = x1 * z2 - x2 * z1
    area += cross
    x += (x1 + x2) * cross
    z += (z1 + z2) * cross
  })
  if (Math.abs(area) < 1e-6) {
    const n = outline.length
    return [outline.reduce((s, q) => s + q[0], 0) / n, outline.reduce((s, q) => s + q[1], 0) / n]
  }
  return [x / (3 * area), z / (3 * area)]
}
