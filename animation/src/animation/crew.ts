import * as THREE from 'three'
import { LineBasicNodeMaterial, MeshBasicNodeMaterial, SpriteNodeMaterial } from 'three/webgpu'
import type { CrewPlan, CursorKey } from './templates'

/**
 * The Agents template's overlay: a crew of labelled cursors, and the boxes they draw. Each box is
 * dragged out on the floor from one corner of a piece's footprint to the other (a selection
 * rectangle, lightly filled), then pulled straight up into its full height while the piece grows
 * inside it; then the outline fades. All the boxes draw as one line set and one fill, rewritten
 * every frame for the boxes on screen, so a crew of twenty costs no more than a crew of two.
 *
 * Like the other overlays: plain objects on the scene layer, single-sided node materials, never
 * raycast. The cursors are sprites in the scene (not HTML), so a render to video shows them too.
 */

const NO_RAYCAST = () => {}

/** The easing every stroke uses; the piece's own rise uses the same, so it stays in its box. */
export const crewEase = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)

/** A cursor's height on screen, as a share of the view's height at distance 1 (about 48 px). */
const CURSOR_SIZE = 0.05

export class CrewOverlay {
  readonly group = new THREE.Group()
  private readonly plan: CrewPlan
  private readonly colors: THREE.Color[]
  private readonly linePositions: Float32Array
  private readonly lineColors: Float32Array
  private readonly fillPositions: Float32Array
  private readonly fillColors: Float32Array
  private readonly lineGeometry = new THREE.BufferGeometry()
  private readonly fillGeometry = new THREE.BufferGeometry()
  private readonly materials: THREE.Material[] = []
  private readonly cursors: Array<{ sprite: THREE.Sprite; material: SpriteNodeMaterial; texture: THREE.CanvasTexture; path: CursorKey[] }> = []

  constructor(plan: CrewPlan) {
    this.plan = plan
    this.group.name = 'animation-crew'
    this.colors = plan.agents.map((agent) => new THREE.Color(agent.color))

    // Twelve edges (24 vertices) and a two-triangle fill per box, at most.
    const boxes = Math.max(1, plan.boxes.length)
    this.linePositions = new Float32Array(boxes * 24 * 3)
    this.lineColors = new Float32Array(boxes * 24 * 4)
    this.fillPositions = new Float32Array(boxes * 6 * 3)
    this.fillColors = new Float32Array(boxes * 6 * 4)
    this.lineGeometry.setAttribute('position', new THREE.BufferAttribute(this.linePositions, 3).setUsage(THREE.DynamicDrawUsage))
    this.lineGeometry.setAttribute('color', new THREE.BufferAttribute(this.lineColors, 4).setUsage(THREE.DynamicDrawUsage))
    this.fillGeometry.setAttribute('position', new THREE.BufferAttribute(this.fillPositions, 3).setUsage(THREE.DynamicDrawUsage))
    this.fillGeometry.setAttribute('color', new THREE.BufferAttribute(this.fillColors, 4).setUsage(THREE.DynamicDrawUsage))

    // The outlines where they can be seen, and a faint copy through whatever stands in front.
    const line = new LineBasicNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false })
    const through = new LineBasicNodeMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false, depthTest: false })
    const fill = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false })
    this.materials.push(line, through, fill)
    const lines = new THREE.LineSegments(this.lineGeometry, line)
    const ghost = new THREE.LineSegments(this.lineGeometry, through)
    const fills = new THREE.Mesh(this.fillGeometry, fill)
    lines.renderOrder = 4
    ghost.renderOrder = 4
    fills.renderOrder = 3
    for (const object of [lines, ghost, fills]) {
      object.raycast = NO_RAYCAST
      object.frustumCulled = false
      this.group.add(object)
    }

    plan.agents.forEach((agent) => {
      const { texture, width, height, tipX, tipY } = cursorTexture(agent.name, agent.color)
      const material = new SpriteNodeMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false })
      material.sizeAttenuation = false
      this.materials.push(material)
      const sprite = new THREE.Sprite(material)
      // The arrow's tip is the point the cursor is at.
      sprite.center.set(tipX / width, 1 - tipY / height)
      sprite.scale.set((CURSOR_SIZE * width) / height, CURSOR_SIZE, 1)
      sprite.renderOrder = 20
      sprite.raycast = NO_RAYCAST
      sprite.frustumCulled = false
      this.group.add(sprite)
      this.cursors.push({ sprite, material, texture, path: agent.path })
    })
  }

  update(time: number) {
    const lp = this.linePositions
    const lc = this.lineColors
    const fp = this.fillPositions
    const fc = this.fillColors
    let lv = 0
    let fv = 0
    let color = this.colors[0]!
    let alpha = 1
    const vertex = (x: number, y: number, z: number, a: number) => {
      lp[lv * 3] = x
      lp[lv * 3 + 1] = y
      lp[lv * 3 + 2] = z
      lc[lv * 4] = color.r
      lc[lv * 4 + 1] = color.g
      lc[lv * 4 + 2] = color.b
      lc[lv * 4 + 3] = a
      lv++
    }
    const edge = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
      vertex(x0, y0, z0, alpha)
      vertex(x1, y1, z1, alpha)
    }
    const corner = (x: number, y: number, z: number, a: number) => {
      fp[fv * 3] = x
      fp[fv * 3 + 1] = y
      fp[fv * 3 + 2] = z
      fc[fv * 4] = color.r
      fc[fv * 4 + 1] = color.g
      fc[fv * 4 + 2] = color.b
      fc[fv * 4 + 3] = a
      fv++
    }
    // A triangle facing up (the fill's material is single-sided).
    const triangle = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, y: number, a: number) => {
      const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
      corner(ax, y, az, a)
      if (up >= 0) {
        corner(bx, y, bz, a)
        corner(cx, y, cz, a)
      } else {
        corner(cx, y, cz, a)
        corner(bx, y, bz, a)
      }
    }

    for (const box of this.plan.boxes) {
      if (time < box.down || time >= box.gone) continue
      color = this.colors[box.agent] ?? color
      alpha = 1 - clamp01((time - box.fade) / Math.max(0.01, box.gone - box.fade))
      const drag = crewEase(clamp01((time - box.down) / box.drag))
      const up = crewEase(clamp01((time - box.rise) / box.extrude))
      const x0 = box.ax
      const z0 = box.az
      const x1 = box.ax + (box.bx - box.ax) * drag
      const z1 = box.az + (box.bz - box.az) * drag
      const y0 = box.minY + 0.012
      const y1 = y0 + (box.maxY - box.minY) * up
      // The rectangle on the floor.
      edge(x0, y0, z0, x1, y0, z0)
      edge(x1, y0, z0, x1, y0, z1)
      edge(x1, y0, z1, x0, y0, z1)
      edge(x0, y0, z1, x0, y0, z0)
      if (up > 0.001) {
        // Pulled up: its four uprights and its lid.
        edge(x0, y0, z0, x0, y1, z0)
        edge(x1, y0, z0, x1, y1, z0)
        edge(x1, y0, z1, x1, y1, z1)
        edge(x0, y0, z1, x0, y1, z1)
        edge(x0, y1, z0, x1, y1, z0)
        edge(x1, y1, z0, x1, y1, z1)
        edge(x1, y1, z1, x0, y1, z1)
        edge(x0, y1, z1, x0, y1, z0)
      }
      // The selection's fill, there while it is dragged and gone once it is pulled up.
      const fillAlpha = 0.2 * (1 - up) * alpha
      if (fillAlpha > 0.005) {
        triangle(x0, z0, x1, z0, x1, z1, y0, fillAlpha)
        triangle(x0, z0, x1, z1, x0, z1, y0, fillAlpha)
      }
    }
    this.lineGeometry.setDrawRange(0, lv)
    this.fillGeometry.setDrawRange(0, fv)
    const linePosition = this.lineGeometry.getAttribute('position') as THREE.BufferAttribute
    const lineColor = this.lineGeometry.getAttribute('color') as THREE.BufferAttribute
    const fillPosition = this.fillGeometry.getAttribute('position') as THREE.BufferAttribute
    const fillColor = this.fillGeometry.getAttribute('color') as THREE.BufferAttribute
    linePosition.needsUpdate = true
    lineColor.needsUpdate = true
    fillPosition.needsUpdate = true
    fillColor.needsUpdate = true

    // The cursors: in as the build starts, out once the crew is done.
    const shown = clamp01((time - this.plan.start) / 0.4) * (1 - clamp01((time - this.plan.end) / 0.8))
    for (const cursor of this.cursors) {
      cursor.sprite.visible = shown > 0.001
      cursor.material.opacity = shown
      if (shown > 0.001) cursorAt(cursor.path, time, cursor.sprite.position)
    }
    this.group.visible = lv > 0 || shown > 0.001
  }

  dispose() {
    this.group.removeFromParent()
    this.lineGeometry.dispose()
    this.fillGeometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const cursor of this.cursors) cursor.texture.dispose()
  }
}

/** Where a cursor is at `time` along its path: eased from each point to the next. */
function cursorAt(path: readonly CursorKey[], time: number, out: THREE.Vector3) {
  const first = path[0]
  if (!first) return out.set(0, 0, 0)
  if (time <= first.time) return out.set(first.x, first.y, first.z)
  for (let i = 1; i < path.length; i++) {
    const b = path[i]!
    if (time > b.time) continue
    const a = path[i - 1]!
    const k = crewEase(clamp01((time - a.time) / Math.max(1e-3, b.time - a.time)))
    return out.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k)
  }
  const last = path[path.length - 1]!
  return out.set(last.x, last.y, last.z)
}

/** A cursor as a design tool draws a collaborator's: an arrow, and their name on a tag beside it. */
function cursorTexture(name: string, color: string) {
  const scale = 3
  const font = '600 12px Inter, ui-sans-serif, system-ui, sans-serif'
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = font
  const textWidth = Math.ceil(measure.measureText(name).width)
  const tipX = 3
  const tipY = 3
  const tagX = 17
  const tagY = 21
  const tagHeight = 20
  const width = tagX + textWidth + 18 + 3
  const height = tagY + tagHeight + 3
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  const context = canvas.getContext('2d')!
  context.scale(scale, scale)

  // The arrow, white-edged so it reads on any colour.
  const arrow: Array<[number, number]> = [[0, 0], [0, 17], [4.6, 13.2], [7.6, 20], [10.6, 18.7], [7.6, 12.1], [13.4, 12.1]]
  context.beginPath()
  arrow.forEach(([x, y], index) => (index === 0 ? context.moveTo(tipX + x, tipY + y) : context.lineTo(tipX + x, tipY + y)))
  context.closePath()
  context.lineJoin = 'round'
  context.lineWidth = 2.4
  context.strokeStyle = '#ffffff'
  context.stroke()
  context.fillStyle = color
  context.fill()

  // The name tag.
  context.beginPath()
  context.roundRect(tagX, tagY, textWidth + 18, tagHeight, 6)
  context.fillStyle = color
  context.fill()
  context.lineWidth = 1.5
  context.strokeStyle = 'rgba(255, 255, 255, 0.9)'
  context.stroke()
  context.font = font
  context.fillStyle = '#ffffff'
  context.textBaseline = 'middle'
  context.fillText(name, tagX + 9, tagY + tagHeight / 2 + 0.5)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return { texture, width, height, tipX, tipY }
}
