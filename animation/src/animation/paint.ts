import { useFrame, useThree } from '@react-three/fiber'
import { useEffect } from 'react'
import { useAnimationStore } from './store'

/**
 * Night draft's finale (`outro: 'paint'`): the finished wireframe is painted over into the rendered
 * view with broad brush strokes. The scene can't draw two looks at once, so the last Noir frame is
 * kept as a picture (`takeSnapshot`), the look switches to the viewer's own under it, and the
 * picture is rubbed away stroke by stroke (`PaintWipe`), each stroke showing the rendered view
 * beneath. `LookCurtain` plays it live, `FrameRecorder` in a video.
 */

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)

// ---------------------------------------------------------------------------------------------
// The Noir backdrop

/**
 * The Noir look's backdrop (Blueprint, Night draft, Draftsman): a soft light in the middle fading out
 * to the corners, always behind the building wherever the camera goes. Noir's is grey to near
 * black; the paper palette's (Draftsman) is a cream sheet darkening to warm grey. The canvas is
 * transparent while the look is on and this sits behind it as CSS (`NoirLook`); the curtain, the
 * painting's picture and a video's frames draw the same one (`drawNoirBackdrop`).
 */
export type LookPalette = 'noir' | 'paper'

/** The templates that draw the Noir look in the paper palette. */
const PAPER_TEMPLATES: ReadonlySet<string> = new Set(['pencil'])

const paletteOf = (template: string): LookPalette => (PAPER_TEMPLATES.has(template) ? 'paper' : 'noir')

/** The palette the chosen template draws the Noir look in. */
export function lookPalette(): LookPalette {
  return paletteOf(useAnimationStore.getState().template)
}

/** The same, as a hook: a new template in the same look (Night draft to Draftsman) changes it in place. */
export function useLookPalette(): LookPalette {
  return useAnimationStore((state) => paletteOf(state.template))
}

const BACKDROP: Record<LookPalette, ReadonlyArray<[number, string]>> = {
  noir: [[0, '#3a3e44'], [0.45, '#16181b'], [0.85, '#08090a']],
  paper: [[0, '#fdfbf6'], [0.5, '#f1ebdf'], [1, '#d9cfbe']],
}

/** The backdrop as CSS, for the palette in use. */
export function noirBackdropCss(palette: LookPalette = lookPalette()): string {
  return `radial-gradient(circle at 50% 50%, ${BACKDROP[palette].map(([at, colour]) => `${colour} ${at * 100}%`).join(', ')})`
}

/** The backdrop over a whole canvas, as the CSS draws it (a circle out to the farthest corner). */
export function drawNoirBackdrop(context: CanvasRenderingContext2D, width: number, height: number) {
  const gradient = context.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.hypot(width / 2, height / 2))
  for (const [at, colour] of BACKDROP[lookPalette()]) gradient.addColorStop(at, colour)
  context.save()
  context.globalAlpha = 1
  context.globalCompositeOperation = 'source-over'
  context.fillStyle = gradient
  context.fillRect(0, 0, width, height)
  context.restore()
}

/** A small seeded random, so every finale paints alike. */
function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Bristle = { offset: number; width: number; alpha: number; lag: number }
type Stroke = {
  /** Points along the stroke's spine, in the picture's units (its height is 1). */
  points: Array<[number, number]>
  width: number
  /** When it starts and ends, as a share of the whole wipe. */
  from: number
  to: number
  bristles: Bristle[]
}

/**
 * Brush strokes that rub a picture away: rows of broad, wavering strokes laid back and forth from
 * the top down, each a bundle of bristles of their own width and wetness (so its edges are ragged
 * and a stroke shows the view through it unevenly at first), then a second, crossing pass that
 * covers what the first missed. Drawn incrementally: `paint` adds only what was painted between
 * the last progress and this one.
 */
export class PaintWipe {
  private readonly strokes: Stroke[] = []
  private done = 0

  constructor(aspect: number, seed = 7) {
    const random = seeded(seed)
    const width = Math.max(1, aspect)
    const rows = 6
    const brush = 1 / rows
    const strokes: Array<Omit<Stroke, 'from' | 'to'> & { weight: number }> = []
    const bristles = (count: number): Bristle[] => Array.from({ length: count }, (_, i) => ({
      offset: (i / (count - 1) - 0.5) * (0.9 + random() * 0.2),
      width: 0.08 + random() * 0.14,
      alpha: 0.35 + random() * 0.6,
      lag: random() * 0.18,
    }))
    // First pass: back and forth across the picture, row by row, a little slanted.
    for (let row = 0; row < rows; row++) {
      const y = (row + 0.5) * brush + (random() - 0.5) * brush * 0.3
      const leftToRight = row % 2 === 0
      const slant = (random() - 0.5) * brush * 0.8
      const points: Array<[number, number]> = []
      const steps = 24
      const wobble = random() * Math.PI * 2
      for (let i = 0; i <= steps; i++) {
        const k = i / steps
        const x = -0.08 * width + k * width * 1.16
        points.push([
          leftToRight ? x : width - x,
          y + slant * (k - 0.5) + Math.sin(k * 5 + wobble) * brush * 0.08,
        ])
      }
      strokes.push({ points, width: brush * (1.55 + random() * 0.3), bristles: bristles(14), weight: 1 })
    }
    // Second pass: shorter diagonal strokes across the picture, filling in.
    for (let i = 0; i < 9; i++) {
      const cx = random() * width
      const cy = random()
      const angle = -0.7 + random() * 0.5 + (i % 2 ? Math.PI : 0)
      const reach = 0.35 + random() * 0.35
      const points: Array<[number, number]> = []
      for (let j = 0; j <= 12; j++) {
        const k = j / 12 - 0.5
        points.push([cx + Math.cos(angle) * reach * k, cy + Math.sin(angle) * reach * k + Math.sin(k * 4) * 0.02])
      }
      strokes.push({ points, width: brush * (1.1 + random() * 0.4), bristles: bristles(10), weight: 0.45 })
    }
    // One after another, overlapping a little, each taking time by its length.
    const total = strokes.reduce((sum, s) => sum + s.weight, 0)
    let at = 0
    for (const { weight, ...stroke } of strokes) {
      const span = (weight / total) * 0.88
      this.strokes.push({ ...stroke, from: at, to: Math.min(0.9, at + span * 1.35) })
      at += span
    }
  }

  /**
   * Rubs `context`'s picture away where the brush has been by `progress` (0 to 1); the last tenth
   * clears what is left. Call with progress going up; it draws only what is new.
   */
  paint(context: CanvasRenderingContext2D, progress: number) {
    const { width, height } = context.canvas
    const from = this.done
    const to = clamp01(progress)
    if (to <= from) return
    this.done = to
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.lineCap = 'round'
    context.lineJoin = 'round'
    const unit = height
    for (const stroke of this.strokes) {
      const span = stroke.to - stroke.from
      for (const bristle of stroke.bristles) {
        // A bristle trails its stroke a little: the brush's edge is never straight.
        const k0 = clamp01((from - stroke.from) / span - bristle.lag)
        const k1 = clamp01((to - stroke.from) / span - bristle.lag)
        if (k1 <= k0) continue
        context.globalAlpha = bristle.alpha
        context.lineWidth = stroke.width * bristle.width * unit
        context.beginPath()
        const point = (k: number, move: boolean) => {
          const f = k * (stroke.points.length - 1)
          const i = Math.min(stroke.points.length - 2, Math.floor(f))
          const r = f - i
          const [ax, ay] = stroke.points[i]!
          const [bx, by] = stroke.points[i + 1]!
          // Across the stroke, perpendicular to the spine.
          const dx = bx - ax
          const dy = by - ay
          const length = Math.hypot(dx, dy) || 1
          const x = ax + dx * r - (dy / length) * bristle.offset * stroke.width
          const y = ay + dy * r + (dx / length) * bristle.offset * stroke.width
          if (move) context.moveTo(x * unit, y * unit)
          else context.lineTo(x * unit, y * unit)
        }
        point(k0, true)
        const steps = Math.max(1, Math.ceil((k1 - k0) * 40))
        for (let s = 1; s <= steps; s++) point(k0 + ((k1 - k0) * s) / steps, false)
        context.stroke()
      }
    }
    // The last of it: whatever the brush missed fades away.
    if (to > 0.9) {
      context.globalAlpha = clamp01((to - Math.max(0.9, from)) / (1 - Math.max(0.9, from)))
      context.fillRect(0, 0, width, height)
    }
    context.restore()
  }
}

// ---------------------------------------------------------------------------------------------
// The last frame as a picture

let pending: Array<(canvas: HTMLCanvasElement | null) => void> = []
let requestFrame: (() => void) | null = null

/**
 * A copy of the next frame the scene draws (null when no scene is mounted). A WebGPU canvas only
 * holds its picture in the task that drew it, so the copy is taken right after the render.
 */
export function takeSnapshot(): Promise<HTMLCanvasElement | null> {
  if (!requestFrame) return Promise.resolve(null)
  return new Promise((resolve) => {
    pending.push(resolve)
    requestFrame?.()
  })
}

/** Takes the snapshots: mounted in the canvas, after Pascal's render (priority 1). */
export function SnapshotTaker() {
  const gl = useThree((state) => state.gl)
  const invalidate = useThree((state) => state.invalidate)
  useEffect(() => {
    requestFrame = invalidate
    return () => {
      requestFrame = null
      for (const resolve of pending) resolve(null)
      pending = []
    }
  }, [invalidate])
  useFrame(() => {
    if (pending.length === 0) return
    const source = gl.domElement
    const canvas = document.createElement('canvas')
    canvas.width = source.width
    canvas.height = source.height
    const context = canvas.getContext('2d')
    // The canvas is see-through in the Noir look: the backdrop behind it goes into the picture too.
    if (context) {
      drawNoirBackdrop(context, canvas.width, canvas.height)
      context.drawImage(source, 0, 0)
    }
    const waiting = pending
    pending = []
    for (const resolve of waiting) resolve(canvas)
  }, 2)
  return null
}
