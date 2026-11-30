import * as THREE from 'three'
import {
  type BuildElement, type BuildPhase, type BuildRoom, type BuildSet, distanceToOutline, insideOutline,
} from './elements'
import type { PaperPlan } from './paper'
import { pieceWire, RUN_SEGMENTS } from './sketch'

/**
 * The animation templates. Each one turns the build into a timeline: for every piece, when it
 * starts, how long it moves and in which motion. The timeline is a pure function of the build, so
 * any moment can be shown at once (scrubbing, replays), and the same project always plays alike.
 */

export type Motion =
  /** Grows up out of the floor from its base (eased in and out when `inOut`). */
  | { kind: 'rise'; overshoot?: number; inOut?: boolean }
  /** Spreads out flat from its centre (slabs, floors). */
  | { kind: 'spread' }
  /** Scales up from its base, with a springy overshoot. */
  | { kind: 'pop'; overshoot?: number }
  /** Falls from `height` metres above and lands with a squash. */
  | { kind: 'drop'; height: number; spin?: number }
  /** Lies flat on its long bottom edge and tilts up into place (tilt-up wall panels). */
  | { kind: 'tilt'; axis: 'x' | 'z'; side: 1 | -1 }
  /** Grows along its longest horizontal side, from one end to the other. */
  | { kind: 'extend'; axis: 'x' | 'z'; side: 1 | -1 }
  /** Flies in from `from` (a world offset) tumbling about `axis`, along an arc. */
  | { kind: 'fly'; from: THREE.Vector3; axis: THREE.Vector3; turns: number; arc: number; hover: number }
  /**
   * Carried up by a passing wave: surges up out of the ground on a damped spring, heaved `bump`
   * metres up by the crest, leaning away from the wave (`dirX`, `dirZ`: its heading on the
   * ground) and rocking back as it settles.
   */
  | {
    kind: 'ripple'; bump: number; dirX: number; dirZ: number
    /** Seconds the first rise takes to settle. */
    settle: number
    /** Seconds after its start when each later wave's crest passes it, and how long each heave lasts. */
    echoes: number[]
    echo: number
  }
  /**
   * Lifts off a model kit's sheet, where it lay `from` (a world offset from its place) turned by
   * `lay` at `scale`, and flies along an arc `arc` metres high, turning upright, into its place.
   */
  | { kind: 'kit'; from: THREE.Vector3; lay: THREE.Quaternion; scale: number; arc: number }
  /** Whirls in a funnel (`level` 0 bottom to 1 top) until its turn, then spirals down into place. */
  | { kind: 'vortex'; funnel: Funnel; level: number; phase: number; axis: THREE.Vector3 }
  /**
   * Turns over like a book's page: hinged on its bottom edge at the `side` end across `axis` (the
   * axis the hinge runs along), it starts folded over onto the far side of the hinge and swings
   * over into place.
   */
  | { kind: 'page'; axis: 'x' | 'z'; side: 1 | -1 }

/** A tornado's funnel: its foot, height, radius at the foot and how much it widens per metre. */
export type Funnel = { center: THREE.Vector3; bottom: number; height: number; radius: number; flare: number }

export type Track = {
  start: number
  duration: number
  motion: Motion
  /** Puff of dust where it lands (base of its bounds), on arrival. */
  dust?: number
  /** Visible before its start, held at the motion's first pose (exploded views). */
  showBefore?: boolean
  /** Visible (and growing in) from this time, waiting in the motion's first pose until its start. */
  showFrom?: number
}

/** The build's blueprint lines, drawn on before the solids arrive. */
export type LinePlan = {
  /** Per element: when its outline starts drawing, and how long it takes. */
  draw: Map<string, { start: number; duration: number }>
  fadeStart: number
  fadeEnd: number
}

/** Rings that sweep a floor from a point on it (the ripple's wave fronts). */
export type WavePlan = {
  waves: Array<{ start: number; speed: number; reach: number; color: string; origin: THREE.Vector3 }>
}

/** One box an Agents cursor draws: dragged from (ax, az) to (bx, bz) on the floor, then pulled up. */
export type CrewBox = {
  agent: number
  ax: number
  az: number
  bx: number
  bz: number
  minY: number
  maxY: number
  /** When the drag starts and how long it takes; when the pull up starts and how long that takes. */
  down: number
  drag: number
  rise: number
  extrude: number
  /** The outline fades from `fade` and is gone at `gone`. */
  fade: number
  gone: number
}

/** The Model kit's sheet on the ground: its extent, the rails between its rows, and when it goes. */
export type BoardPlan = {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  y: number
  rails: number[]
  fadeStart: number
  fadeEnd: number
}

/** Code build's script: each line and when it is typed, the file's name, and when the panel shows. */
export type CodePlan = {
  title: string
  lines: Array<{ text: string; start: number; end: number }>
  start: number
  end: number
}

/** Scan's sweep (along x, over the house's extent) and when each piece turns solid out of its points. */
export type ScanPlan = {
  solid: Map<string, number>
  sweepStart: number
  sweepEnd: number
  fromX: number
  toX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
  /** A point's size, metres. */
  pointSize: number
  end: number
}

/** Night draft's drawing: every line of the house's wireframe, and when each is drawn. */
export type SketchPlan = {
  /** Line segments, two points (six numbers) each, at rest. */
  vertices: Float32Array
  /** Per point: where its segment starts (a segment's far end runs out from there as it is drawn). */
  origins: Float32Array
  /** Per point: when its segment starts and finishes drawing, and when its piece has filled in (the ink fades then). */
  times: Float32Array
  /** The ink's colour just drawn, and after. */
  fresh: string
  ink: string
  opacity: number
  /** Opacity of a faint copy drawn through whatever stands in front. */
  through: number
  /** Share of its opacity a line keeps once its piece has filled in (0, gone, by default). */
  rest?: number
  /** Per point: its own opacity, the plan's `opacity` for every line when left out. */
  alphas?: Float32Array
  start: number
  /** Every line gone by then. */
  inkEnd: number
}

/** A point a cursor passes through, and when. */
export type CursorKey = { time: number; x: number; y: number; z: number }

/** The Agents template's crew: each cursor's name, colour and path, the boxes they draw, and when they show. */
export type CrewPlan = {
  agents: Array<{ name: string; color: string; path: CursorKey[] }>
  boxes: CrewBox[]
  start: number
  end: number
}

export type Caption = { start: number; end: number; title: string; sub?: string }

/** A floor coming into colour: a circle growing from (x, z) to `radius` over the heights it claims. */
export type DevelopPlan = { start: number; duration: number; x: number; z: number; radius: number; bottom: number; top: number }

/**
 * The Noir look (`NoirLook.tsx`, the Home Assistant viewer's wireframe) for the whole run: a
 * paper plan per floor, each floor's colour developing, and everything in colour from `rest`.
 */
export type NoirPlan = { papers: PaperPlan[]; develop: DevelopPlan[]; rest: [number, number] }

/** Where the cinematic camera goes, and when: it frames `box` from `polar` (radians from straight down). */
export type CameraKey = { time: number; box: THREE.Box3; polar: number }

export type Timeline = {
  tracks: Map<string, Track>
  duration: number
  lines?: LinePlan
  waves?: WavePlan
  captions?: Caption[]
  cameraKeys?: CameraKey[]
  noir?: NoirPlan
  crew?: CrewPlan
  board?: BoardPlan
  code?: CodePlan
  scan?: ScanPlan
  sketch?: SketchPlan
  /** The camera turns this many radians over the whole timeline when the cinematic camera is on. */
  orbit: number
}

export type TemplateId =
  | 'blueprint' | 'timelapse' | 'skydrop' | 'magnetic' | 'ripple' | 'tornado' | 'popup' | 'rooms' | 'agents'
  | 'kit' | 'code' | 'scan' | 'sketch' | 'pencil'

/** What the person chose for a template, besides the template itself. */
export type BuildOptions = {
  /** How many cursors the Agents template's crew has. */
  agents?: number
  /** The one colour the Agents crew shares, or null for a colour each. */
  agentColor?: string | null
}

export type AnimationTemplate = {
  id: TemplateId
  name: string
  tagline: string
  /** Accent for the card and the template's overlays. */
  accent: string
  /** The scene's look while it plays: 'noir' is the Home Assistant viewer's wireframe (`NoirLook.tsx`). */
  look?: 'noir'
  /**
   * How a Noir template goes back to the viewer's own look at the end: a fade (the default), or
   * 'paint', brush strokes painting the rendered view over the wireframe (`paint.ts`).
   */
  outro?: 'paint'
  build: (set: BuildSet, options?: BuildOptions) => Timeline
}

// ---------------------------------------------------------------------------------------------
// Helpers

const TAU = Math.PI * 2

/**
 * The order a house goes up in, on every floor: the slab, the frame, the walls, the stairs, the
 * doors and windows, the furniture, and only then what closes it over (ceilings, the outside
 * fittings, the roof), so nothing covers a piece before it has been seen arriving.
 */
const BUILD_ORDER: readonly BuildPhase[] = [
  'ground', 'frame', 'walls', 'stairs', 'openings', 'items', 'ceilings', 'exterior', 'roof',
]

/** Floor first (bottom up), then the place in `BUILD_ORDER`: the hierarchy every template follows. */
function buildRank(element: BuildElement): number {
  return element.storey * BUILD_ORDER.length + BUILD_ORDER.indexOf(element.phase)
}

const byRank = (a: BuildElement, b: BuildElement) => buildRank(a) - buildRank(b)

/**
 * Spreads `items` over the window `[from, to]`: the first starts at `from`, the last ends at `to`.
 * Each moves for `duration` (shortened when the window is too tight for it).
 */
function stagger<T>(
  items: readonly T[],
  from: number,
  to: number,
  duration: number,
  assign: (item: T, start: number, duration: number, index: number) => void,
) {
  if (items.length === 0) return
  const span = Math.max(0.05, to - from)
  const d = Math.min(duration, span)
  const step = items.length > 1 ? (span - d) / (items.length - 1) : 0
  items.forEach((item, index) => assign(item, from + step * index, d, index))
}

/** How one group of a floor (its walls, its furniture...) arrives. */
type Step = {
  motion: (element: BuildElement) => Motion
  /** Seconds over which the group's pieces start. */
  span: number
  /** Seconds each piece moves. */
  each: number
  sort?: (a: BuildElement, b: BuildElement) => number
  dust?: number
  /** Share of `span` before the next group starts (1 waits for the last start). */
  overlap?: number
}

/**
 * Schedules the build in hierarchy order: floor by floor from the bottom, each floor in
 * `BUILD_ORDER`, every group starting once most of the one before it has started. Returns the time
 * the last piece comes to rest.
 */
function floorByFloor(
  set: BuildSet,
  tracks: Map<string, Track>,
  from: number,
  step: (phase: BuildPhase, group: BuildElement[]) => Step,
): number {
  let t = from
  let end = from
  let top = 0
  for (const element of set.elements) top = Math.max(top, element.storey)
  for (let storey = 0; storey <= top; storey++) {
    for (const phase of BUILD_ORDER) {
      const group = set.elements.filter((e) => e.storey === storey && e.phase === phase)
      if (group.length === 0) continue
      const s = step(phase, group)
      group.sort(s.sort ?? ((a, b) => a.seed - b.seed))
      stagger(group, t, t + s.span, s.each, (e, start, duration) => {
        tracks.set(e.id, { start, duration, motion: s.motion(e), dust: s.dust })
        end = Math.max(end, start + duration)
      })
      t += s.span * (s.overlap ?? 0.7)
    }
  }
  return end
}

/** Angle of the element's centre around the build's centre, 0 → 2π from +x, counter-clockwise. */
function angleAround(element: BuildElement, set: BuildSet, offset = 0): number {
  const a = Math.atan2(element.center.z - set.center.z, element.center.x - set.center.x) + offset
  return ((a % TAU) + TAU) % TAU
}

function distanceFrom(element: BuildElement, origin: THREE.Vector3): number {
  return Math.hypot(element.center.x - origin.x, element.center.z - origin.z)
}

/** The longer horizontal side of the element, and which end faces away from the build's centre. */
function longAxis(element: BuildElement, set: BuildSet): { axis: 'x' | 'z'; side: 1 | -1 } {
  const axis = element.size.x >= element.size.z ? 'x' : 'z'
  const across = axis === 'x' ? element.center.z - set.center.z : element.center.x - set.center.x
  return { axis, side: across >= 0 ? 1 : -1 }
}

/** Scales a phase plan so huge projects don't run forever and tiny ones aren't over in a blink. */
function crowd(count: number, base: number, max: number): number {
  return Math.min(max, base + Math.sqrt(Math.max(0, count)) * 0.18)
}

// ---------------------------------------------------------------------------------------------
// 1. Blueprint: in the Home Assistant viewer's Noir wireframe. On each floor from the bottom up a
//    paper sheet the size of the building drops in folded and opens out, printed with that floor's
//    real 2D plan; the floor extrudes out of it, and its furniture and floors develop into colour.

/** The pieces that give the building its footprint (not the garden's trees and fences). */
const FOOTPRINT: ReadonlySet<BuildPhase> = new Set(['ground', 'frame', 'walls', 'stairs', 'openings', 'roof'])

const blueprint: AnimationTemplate = {
  id: 'blueprint',
  name: 'Blueprint',
  tagline: 'On each floor a paper plan unfolds, and the floor extrudes out of it in the noir wireframe.',
  accent: '#9fb3c8',
  look: 'noir',
  build(set) {
    const tracks = new Map<string, Track>()
    const papers: PaperPlan[] = []
    const develop: DevelopPlan[] = []
    const cameraKeys: CameraKey[] = []

    // The sheet: the whole building's footprint in the plan's frame (the levels' x and z), padded.
    const frame = set.levels[0]?.object
    frame?.updateWorldMatrix(true, false)
    const toPlan = frame ? frame.matrixWorld.clone().invert() : new THREE.Matrix4()
    const toWorld = frame ? frame.matrixWorld.clone() : new THREE.Matrix4()
    const footprint = set.elements.filter((e) => FOOTPRINT.has(e.phase))
    const corner = new THREE.Vector3()
    const plan = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    for (const e of footprint.length ? footprint : set.elements) {
      for (const x of [e.box.min.x, e.box.max.x]) for (const z of [e.box.min.z, e.box.max.z]) {
        corner.set(x, e.box.min.y, z).applyMatrix4(toPlan)
        plan.minX = Math.min(plan.minX, corner.x)
        plan.maxX = Math.max(plan.maxX, corner.x)
        plan.minY = Math.min(plan.minY, corner.z)
        plan.maxY = Math.max(plan.maxY, corner.z)
      }
    }
    const pad = Math.max(1, 0.09 * Math.max(plan.maxX - plan.minX, plan.maxY - plan.minY))
    const bounds = { minX: plan.minX - pad, minY: plan.minY - pad, maxX: plan.maxX + pad, maxY: plan.maxY + pad }
    const sheetBox = (y: number) => {
      const box = new THREE.Box3()
      for (const x of [bounds.minX, bounds.maxX]) for (const z of [bounds.minY, bounds.maxY]) {
        box.expandByPoint(corner.set(x, 0, z).applyMatrix4(toWorld).setY(y))
      }
      return box
    }

    let top = 0
    for (const element of set.elements) top = Math.max(top, element.storey)
    const lowest = (list: BuildElement[]) => list.reduce((m, e) => Math.min(m, e.box.min.y), Infinity)
    const bottoms: number[] = []
    for (let storey = 0; storey <= top; storey++) {
      const on = set.elements.filter((e) => e.storey === storey && e.phase !== 'roof')
      bottoms.push(on.length ? lowest(on) : Infinity)
    }

    const built = new THREE.Box3()
    // (the first sheet waits for the curtain that switches the look in: `LookCurtain`)
    let t = 0.9
    let end = t
    for (let storey = 0; storey <= top; storey++) {
      const onFloor = set.elements.filter((e) => e.storey === storey)
      if (onFloor.length === 0) continue
      const grounds = onFloor.filter((e) => e.phase === 'ground')
      const walls = onFloor.filter((e) => e.phase === 'walls')
      const level = set.levels[storey]
      const floorBottom = grounds.length ? lowest(grounds) : walls.length ? lowest(walls) : lowest(onFloor)
      const slabTop = grounds.length
        ? Math.min(floorBottom + 0.6, grounds.reduce((m, e) => Math.max(m, e.box.max.y), -Infinity))
        : floorBottom
      const paperTop = Math.max(slabTop, walls.length ? lowest(walls) : slabTop) + 0.02
      // The ground floor's sheet stays on the site's ground (y 0), never under it: a slab on a
      // foundation reaches below the ground, and the sheet would vanish beneath it.
      const paperRest = storey === 0 ? Math.max(0, floorBottom) + 0.012 : floorBottom + 0.004

      // The camera holds what is built so far and the sheet coming in on top of it.
      for (const e of onFloor) if (e.phase !== 'roof' && (e.phase !== 'items' || e.size.y < 20)) built.union(e.box)
      cameraKeys.push({ time: Math.max(0, t - 0.3), box: built.clone().union(sheetBox(paperTop)), polar: Math.PI * 0.3 })

      // The paper: drops in folded, the accordion opens across, the half folds over flat.
      let p = t
      let paper: PaperPlan | null = null
      if (level && (grounds.length || walls.length)) {
        const appear = t
        const land = appear + 0.45
        const open = land + 0.9
        const flat = open + 0.65
        paper = {
          storey, levelId: level.id, title: level.name, bounds, top: paperTop, rest: paperRest,
          appear, land, open, flat, sinkStart: 0, sinkEnd: 0, fadeStart: Infinity, fadeEnd: Infinity,
        }
        papers.push(paper)
        p = flat + 0.15
      }

      // The floor extrudes out of the plan in the build's order.
      const extrudeStart = p
      let floorEnd = p
      const centre = new THREE.Vector3()
      const floorBox = new THREE.Box3()
      for (const e of onFloor) if (FOOTPRINT.has(e.phase)) floorBox.union(e.box)
      if (floorBox.isEmpty()) for (const e of onFloor) floorBox.union(e.box)
      floorBox.getCenter(centre)
      const sweep = (a: BuildElement, b: BuildElement) => distanceFrom(a, centre) - distanceFrom(b, centre)
      for (const phase of BUILD_ORDER) {
        const group = onFloor.filter((e) => e.phase === phase)
        if (group.length === 0) continue
        let s: Step
        switch (phase) {
          case 'ground': s = { motion: () => ({ kind: 'rise' }), span: 0.45, each: 0.55 }; break
          case 'frame': s = { motion: () => ({ kind: 'rise' }), span: 0.5, each: 0.6 }; break
          case 'walls': s = { motion: () => ({ kind: 'rise' }), span: crowd(group.length, 0.9, 1.9), each: 1, sort: sweep }; break
          case 'stairs': s = { motion: () => ({ kind: 'rise' }), span: 0.6, each: 0.7 }; break
          case 'openings': s = { motion: () => ({ kind: 'pop', overshoot: 1.3 }), span: crowd(group.length, 0.7, 1.4), each: 0.5 }; break
          case 'items': s = { motion: () => ({ kind: 'pop', overshoot: 1.8 }), span: crowd(group.length, 1.1, 2.4), each: 0.6, sort: sweep, overlap: 0.9 }; break
          case 'ceilings': s = { motion: () => ({ kind: 'spread' }), span: 0.6, each: 0.6 }; break
          case 'exterior': s = { motion: () => ({ kind: 'pop', overshoot: 1.2 }), span: 0.8, each: 0.6 }; break
          case 'roof': s = { motion: () => ({ kind: 'drop', height: 2.5 }), span: 1.1, each: 1 }; break
        }
        const step = s
        group.sort(step.sort ?? ((a, b) => a.seed - b.seed))
        stagger(group, p, p + step.span, step.each, (e, start, duration) => {
          tracks.set(e.id, { start, duration, motion: step.motion(e), dust: step.dust })
          floorEnd = Math.max(floorEnd, start + duration)
        })
        p += step.span * (step.overlap ?? 0.7)
      }
      end = Math.max(end, floorEnd)

      // The floor develops into colour from its centre once its pieces are in.
      const start = Math.max(extrudeStart + 0.8, floorEnd - 0.7)
      let radius = 1.5
      for (const x of [floorBox.min.x, floorBox.max.x]) for (const z of [floorBox.min.z, floorBox.max.z]) {
        radius = Math.max(radius, Math.hypot(x - centre.x, z - centre.z) + 1.5)
      }
      const above = bottoms.slice(storey + 1).find((y) => Number.isFinite(y))
      develop.push({
        start, duration: 1.5, x: centre.x, z: centre.z, radius,
        bottom: storey === 0 ? -1e4 : floorBottom - 0.05,
        top: above !== undefined ? above - 0.01 : 1e4,
      })
      end = Math.max(end, start + 1.5)

      // The sheet settles under its slab as the floor rises (it goes when the next one opens: below).
      if (paper) {
        paper.sinkStart = extrudeStart
        paper.sinkEnd = extrudeStart + 0.6
      }

      // The next floor's paper comes once this one's furniture is going in.
      t = Math.max(p, extrudeStart + 1.2)
    }

    const restStart = end + 0.1
    const rest: [number, number] = [restStart, restStart + 1.2]
    // One sheet at a time: each fades out while the next floor's unfolds, and the last one goes
    // with the finale, as the whole house comes into colour.
    papers.forEach((paper, index) => {
      const next = papers[index + 1]
      paper.fadeStart = next ? next.land : rest[0]
      paper.fadeEnd = next ? next.flat : rest[1]
    })
    cameraKeys.push({ time: end - 0.6, box: set.box.clone().expandByScalar(set.radius * 0.15), polar: Math.PI * 0.32 })
    return {
      tracks,
      // A beat on the finished house in colour before the look switches back.
      duration: rest[1] + 1.6,
      noir: { papers, develop, rest },
      cameraKeys,
      orbit: Math.PI / 4,
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 2. Time-lapse: a building site played fast. Slabs poured, wall panels tilted up as a crane
//    swings round, doors and windows fitted, furniture moved in, then the roof lowered on.

const timelapse: AnimationTemplate = {
  id: 'timelapse',
  name: 'Time-lapse',
  tagline: 'A crane swings round: slabs poured, wall panels tilted up, roof lowered on.',
  accent: '#f5a524',
  build(set) {
    const tracks = new Map<string, Track>()
    const around = (a: BuildElement, b: BuildElement) => angleAround(a, set, 0.6) - angleAround(b, set, 0.6)
    const end = floorByFloor(set, tracks, 0.2, (phase, group) => {
      switch (phase) {
        case 'ground': return {
          motion: () => ({ kind: 'spread' }), span: 1, each: 0.8,
          sort: (a, b) => distanceFrom(a, set.center) - distanceFrom(b, set.center),
        }
        case 'frame': return { motion: () => ({ kind: 'drop', height: 3 }), span: 0.9, each: 0.5, sort: around, dust: 0.5 }
        // The crane goes round the floor once: each panel is tilted up where it stands.
        case 'walls': return {
          motion: (e) => ({ kind: 'tilt', ...longAxis(e, set) }), span: crowd(group.length, 2.2, 4.2), each: 0.9,
          sort: around, dust: 0.8, overlap: 0.85,
        }
        case 'stairs': return { motion: (e) => ({ kind: 'extend', ...longAxis(e, set) }), span: 0.8, each: 0.6 }
        case 'openings': return { motion: () => ({ kind: 'pop', overshoot: 1.2 }), span: crowd(group.length, 1, 2), each: 0.55, sort: around }
        case 'items': return {
          motion: () => ({ kind: 'drop', height: 1.6 }), span: crowd(group.length, 1.4, 3), each: 0.8,
          sort: around, dust: 0.25, overlap: 0.9,
        }
        case 'ceilings': return { motion: () => ({ kind: 'spread' }), span: 0.8, each: 0.6 }
        case 'exterior': return { motion: () => ({ kind: 'pop', overshoot: 1 }), span: 0.9, each: 0.5, sort: around }
        case 'roof': return { motion: () => ({ kind: 'drop', height: 4 }), span: 1.4, each: 1.2, dust: 0.6 }
      }
    })
    return { tracks, duration: end + 0.8, orbit: Math.PI * 0.9 }
  },
}

// ---------------------------------------------------------------------------------------------
// 3. Sky drop: every piece falls out of the sky, floor by floor, and lands with a thump.

const skydrop: AnimationTemplate = {
  id: 'skydrop',
  name: 'Sky drop',
  tagline: 'Every piece falls from the sky and lands with a thump and a puff of dust.',
  accent: '#ff5d73',
  build(set) {
    const tracks = new Map<string, Track>()
    const order = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    const sky = Math.max(8, set.size.y * 2.2 + 6)
    const end = crowd(order.length, 6.5, 10)
    stagger(order, 0.2, end, 1.1, (e, start, duration) => tracks.set(e.id, {
      start, duration,
      // Furniture tumbles a little on the way down.
      motion: e.phase === 'items'
        ? { kind: 'drop', height: sky * 0.6, spin: (e.seed - 0.5) * 2 }
        : { kind: 'drop', height: sky * (0.8 + e.seed * 0.4) },
      dust: e.phase === 'ground' || e.phase === 'walls' ? 1 : e.phase === 'items' ? 0.35 : 0.6,
    }))
    return { tracks, duration: end + 1, orbit: Math.PI / 2.5 }
  },
}

// ---------------------------------------------------------------------------------------------
// 4. Magnetic: the house hangs in the air exploded into its parts, then snaps together.

const magnetic: AnimationTemplate = {
  id: 'magnetic',
  name: 'Magnetic',
  tagline: 'The house floats exploded into its parts, then snaps together piece by piece.',
  accent: '#a46bff',
  build(set) {
    const tracks = new Map<string, Track>()
    const reach = set.radius * 1.6 + 3
    const order = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    const end = crowd(order.length, 6, 8.5)
    stagger(order, 1.2, end, 1.6, (e, start, duration) => {
      const dir = new THREE.Vector3(e.center.x - set.center.x, 0, e.center.z - set.center.z)
      if (dir.lengthSq() < 1e-4) dir.set(Math.cos(e.seed * TAU), 0, Math.sin(e.seed * TAU))
      dir.normalize()
      const out = dir.multiplyScalar(reach * (0.55 + e.seed * 0.7))
      out.y = set.size.y * 0.6 + (e.storey + 1) * 2.2 + e.seed * 3 + BUILD_ORDER.indexOf(e.phase) * 0.6
      const axis = new THREE.Vector3(e.seed - 0.5, 0.6, 0.5 - ((e.seed * 7) % 1)).normalize()
      tracks.set(e.id, {
        start, duration,
        motion: { kind: 'fly', from: out, axis, turns: 0.35 + e.seed * 0.5, arc: 1.5 + e.seed * 2, hover: e.seed * TAU },
        showBefore: true,
        dust: e.phase === 'items' ? 0.2 : 0.45,
      })
    })
    return { tracks, duration: end + 1, orbit: Math.PI * 0.75 }
  },
}

// ---------------------------------------------------------------------------------------------
// 5. Ripple: waves cross each floor from where you come onto it (the front door, then the top of
//    the stairs), at that floor's height and no further than its walls. The first raises the
//    floor's shell, the next brings its furniture, the last closes it over with its ceilings and
//    roof, and every wave that passes heaves what is already standing. No rings are drawn: the
//    waves show only in the house moving.

/** How long a later wave's heave lasts on a piece already standing, seconds. */
const RIPPLE_ECHO = 0.9

const ripple: AnimationTemplate = {
  id: 'ripple',
  name: 'Ripple',
  tagline: 'Waves roll across each floor from its entrance and the house springs up behind them.',
  accent: '#2fd4a7',
  build(set) {
    const tracks = new Map<string, Track>()
    let top = 0
    for (const e of set.elements) top = Math.max(top, e.storey)
    const groups: Array<{ phases: BuildPhase[]; bump: number; settle: number; pace: number }> = [
      { phases: ['ground', 'frame', 'walls', 'stairs', 'openings'], bump: 0.35, settle: 1.5, pace: 1 },
      { phases: ['items'], bump: 0.5, settle: 1.1, pace: 1.3 },
      { phases: ['ceilings', 'exterior', 'roof'], bump: 0.3, settle: 1.3, pace: 1.15 },
    ]
    // Per piece: when its own wave reaches it, and when each later wave on its floor does.
    type Arrival = { start: number; settle: number; bump: number; dirX: number; dirZ: number; echoes: number[] }
    const arrivals = new Map<string, Arrival>()

    let t = 0.4
    for (let storey = 0; storey <= top; storey++) {
      const onFloor = set.elements.filter((e) => e.storey === storey)
      if (onFloor.length === 0) continue
      const origin = floorEntrance(set, storey)
      // On the floor's slab when it has one, else under its lowest piece.
      const slabs = onFloor.filter((e) => e.phase === 'ground')
      origin.y = slabs.length > 0
        ? Math.max(...slabs.map((e) => e.box.max.y))
        : storey === 0 ? set.groundY : Math.min(...onFloor.map((e) => e.box.min.y))
      let farthest = 1
      for (const e of onFloor) farthest = Math.max(farthest, distanceFrom(e, origin) + Math.max(e.size.x, e.size.z) / 2)
      // A front takes about 2.5 s to cross the floor, however big it is.
      const speed = Math.max(1.2, farthest / 2.5)
      const floorWaves: Array<{ start: number; speed: number }> = []

      for (const group of groups) {
        const list = onFloor.filter((e) => group.phases.includes(e.phase))
        if (list.length === 0) continue
        const waveSpeed = speed * group.pace
        for (const e of list) {
          // Within a wave the slab leads, the walls follow a beat behind, the openings last.
          const lag = (group.phases.indexOf(e.phase) / group.phases.length) * 0.5
          // The slab is laid as its wave sets off (its rooms grow from their centres); the rest
          // rises just behind the crest, where it reaches it.
          const reached = e.phase === 'ground' ? 0 : distanceFrom(e, origin) / waveSpeed
          const dx = e.center.x - origin.x
          const dz = e.center.z - origin.z
          const away = Math.hypot(dx, dz)
          arrivals.set(e.id, {
            start: t + reached + lag + (e.phase === 'ground' ? 0 : 0.12),
            settle: group.settle, bump: group.bump,
            dirX: away > 1e-3 ? dx / away : 0, dirZ: away > 1e-3 ? dz / away : 0,
            echoes: [],
          })
        }
        floorWaves.push({ start: t, speed: waveSpeed })
        t += (farthest / waveSpeed) * 0.8 + 0.35
      }

      // Every later wave on this floor heaves what is already standing as its crest passes. A
      // piece that rides on another (a door in its wall) gets the heave from it instead.
      for (const e of onFloor) {
        const own = arrivals.get(e.id)
        if (!own || e.parentId) continue
        for (const wave of floorWaves) {
          const at = wave.start + distanceFrom(e, origin) / wave.speed
          if (at > own.start + own.settle * 0.6) own.echoes.push(at - own.start)
        }
      }
    }

    for (const [id, a] of arrivals) {
      const last = a.echoes.length > 0 ? a.echoes[a.echoes.length - 1]! + RIPPLE_ECHO : 0
      tracks.set(id, {
        start: a.start,
        duration: Math.max(a.settle, last),
        motion: { kind: 'ripple', bump: a.bump, dirX: a.dirX, dirZ: a.dirZ, settle: a.settle, echoes: a.echoes, echo: RIPPLE_ECHO },
      })
    }

    let duration = 0
    for (const track of tracks.values()) duration = Math.max(duration, track.start + track.duration)
    return { tracks, duration: duration + 0.8, orbit: Math.PI / 2 }
  },
}

/**
 * Where you come onto a floor: the ground floor's front door (the door farthest out), an upper
 * floor's stairs (the highest flight reaching it), else that floor's door, else the middle.
 */
function floorEntrance(set: BuildSet, storey: number): THREE.Vector3 {
  const outermost = (list: BuildElement[]) =>
    list.sort((a, b) => distanceFrom(b, set.center) - distanceFrom(a, set.center))[0]
  const doors = set.elements.filter((e) => e.kind === 'door' && e.storey === storey)
  const stairs = set.elements
    .filter((e) => e.phase === 'stairs' && (e.storey === storey - 1 || e.storey === storey))
    .sort((a, b) => b.box.max.y - a.box.max.y)
  const pick = storey === 0 ? outermost(doors) : stairs[0] ?? outermost(doors)
  return pick ? pick.center.clone() : set.center.clone()
}

// ---------------------------------------------------------------------------------------------
// 6. Tornado: a twister picks the house up in pieces and puts it down, the slab first, the
//    furniture last, each piece spiralling down out of the funnel into its place.

const tornado: AnimationTemplate = {
  id: 'tornado',
  name: 'Tornado',
  tagline: 'A twister carries every piece round and round, then sets the house down.',
  accent: '#7f8cff',
  build(set) {
    const tracks = new Map<string, Track>()
    const funnel: Funnel = {
      center: set.center.clone(),
      bottom: set.groundY + set.size.y + 3,
      height: Math.max(8, set.size.y * 2.5),
      radius: Math.max(2, set.radius * 0.35),
      flare: 0.45,
    }
    const order = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    const end = crowd(order.length, 7, 10)
    stagger(order, 2.6, end, 1.5, (e, start, duration, index) => {
      // The last to land rides highest; everyone is swept up in the first couple of seconds.
      const level = 0.1 + 0.9 * (order.length > 1 ? index / (order.length - 1) : 0.5)
      tracks.set(e.id, {
        start, duration,
        showFrom: 0.1 + e.seed * 1.8,
        motion: {
          kind: 'vortex', funnel, level, phase: e.seed * TAU * 3,
          axis: new THREE.Vector3(e.seed - 0.5, 0.4, ((e.seed * 13) % 1) - 0.5).normalize(),
        },
        dust: e.phase === 'items' ? 0.3 : 0.8,
      })
    })
    // The storm in frame while it whirls, then down to the house as the last pieces land.
    const storm = set.box.clone()
    storm.max.y = funnel.bottom + funnel.height
    const reach = funnel.radius + funnel.height * funnel.flare
    storm.expandByPoint(new THREE.Vector3(set.center.x - reach, storm.max.y, set.center.z - reach))
    storm.expandByPoint(new THREE.Vector3(set.center.x + reach, storm.max.y, set.center.z + reach))
    const cameraKeys: CameraKey[] = [
      { time: 0, box: storm, polar: Math.PI * 0.42 },
      { time: end - 2.4, box: set.box.clone().expandByScalar(set.radius * 0.2), polar: Math.PI * 0.32 },
    ]
    return { tracks, duration: end + 1.2, cameraKeys, orbit: Math.PI * 0.8 }
  },
}

// ---------------------------------------------------------------------------------------------
// 7. Pop-up book: each floor turns over onto the last like a book's page, and its walls,
//    stairs and furniture fold up off it together, the way a pop-up page stands up as it opens;
//    the roof turns over last and closes the house like a cover. Only transforms: no extra draws.

/** The longer horizontal side of the element, with its end facing the build's centre. */
function inward(element: BuildElement, set: BuildSet): { axis: 'x' | 'z'; side: 1 | -1 } {
  const { axis, side } = longAxis(element, set)
  return { axis, side: side === 1 ? -1 : 1 }
}

const popup: AnimationTemplate = {
  id: 'popup',
  name: 'Pop-up book',
  tagline: 'Each floor turns over like a page, and the walls and furniture fold up off it.',
  accent: '#f08a5d',
  build(set) {
    const tracks = new Map<string, Track>()
    // The pages turn about the house's long side, alternating sides floor by floor like a book.
    const spine: 'x' | 'z' = set.size.x >= set.size.z ? 'x' : 'z'
    const page = (e: BuildElement): Motion => ({ kind: 'page', axis: spine, side: e.storey % 2 === 0 ? -1 : 1 })
    const end = floorByFloor(set, tracks, 0.3, (phase, group) => {
      switch (phase) {
        case 'ground': return { motion: page, span: 0.3, each: 1.3, overlap: 0.9 }
        // A pop-up page stands up all at once: a short spread, each piece folding up from flat.
        case 'frame':
        case 'walls': return {
          motion: (e) => ({ kind: 'tilt', ...inward(e, set) }), span: crowd(group.length, 0.6, 1.4), each: 1,
          sort: (a, b) => distanceFrom(a, set.center) - distanceFrom(b, set.center), overlap: 0.8,
        }
        case 'stairs': return { motion: (e) => ({ kind: 'tilt', ...inward(e, set) }), span: 0.5, each: 0.9 }
        case 'openings': return { motion: () => ({ kind: 'pop', overshoot: 1.6 }), span: crowd(group.length, 0.6, 1.4), each: 0.5 }
        case 'items': return {
          motion: (e) => ({ kind: 'tilt', ...inward(e, set) }), span: crowd(group.length, 1, 2.2), each: 0.8,
          sort: (a, b) => distanceFrom(a, set.center) - distanceFrom(b, set.center), overlap: 0.9,
        }
        case 'ceilings': return { motion: page, span: 0.5, each: 1.1 }
        case 'exterior': return { motion: () => ({ kind: 'pop', overshoot: 1.4 }), span: 0.8, each: 0.5 }
        case 'roof': return { motion: (e) => ({ kind: 'page', axis: spine, side: e.seed < 0.5 ? -1 : 1 }), span: 0.6, each: 1.5 }
      }
    })
    return { tracks, duration: end + 0.9, orbit: Math.PI * 0.6 }
  },
}

// ---------------------------------------------------------------------------------------------
// 8. Room by room: the camera visits each room in turn while its walls rise, its doors and
//    windows open up and its furniture moves in; then it pulls out as the roof goes on.

function roomOf(element: BuildElement, rooms: readonly BuildRoom[]): BuildRoom | null {
  const sameStorey = rooms.filter((room) => room.storey === element.storey)
  if (element.phase === 'walls' || element.phase === 'frame') {
    // A wall belongs to the first room it bounds.
    for (const room of sameStorey) {
      if (distanceToOutline(room.outline, element.center.x, element.center.z) < 0.45) return room
    }
  }
  for (const room of sameStorey) {
    if (insideOutline(room.outline, element.center.x, element.center.z)) return room
  }
  if (element.phase === 'openings') {
    for (const room of sameStorey) {
      if (distanceToOutline(room.outline, element.center.x, element.center.z) < 0.45) return room
    }
  }
  return null
}

const rooms: AnimationTemplate = {
  id: 'rooms',
  name: 'Room tour',
  tagline: 'The camera walks you through each room as it is built and furnished.',
  accent: '#4cc3ff',
  build(set) {
    const tracks = new Map<string, Track>()
    const captions: Caption[] = []
    const cameraKeys: CameraKey[] = [{ time: 0, box: set.box.clone(), polar: Math.PI * 0.27 }]
    const ordered = [...set.rooms].sort((a, b) => a.storey - b.storey ||
      (a.box.min.x + a.box.min.z) - (b.box.min.x + b.box.min.z))
    const byRoom = new Map<string, BuildElement[]>()
    const later: BuildElement[] = []
    const ground: BuildElement[] = []
    for (const e of set.elements) {
      if (e.phase === 'ground' && e.storey === 0) {
        ground.push(e)
        continue
      }
      // Ceilings would hide the room from the camera above it: they close over with the roof.
      const room = e.phase === 'roof' || e.phase === 'exterior' || e.phase === 'ceilings' ? null : roomOf(e, ordered)
      if (!room) {
        later.push(e)
        continue
      }
      const list = byRoom.get(room.id)
      if (list) list.push(e)
      else byRoom.set(room.id, [e])
    }

    let t = 0.3
    stagger(ground, t, t + 1.2, 1, (e, start, duration) => tracks.set(e.id, { start, duration, motion: { kind: 'spread' } }))
    t += 1.4
    const visited = ordered.filter((room) => byRoom.has(room.id))
    visited.forEach((room, index) => {
      const list = byRoom.get(room.id)!
      const span = Math.min(4.2, 2.4 + list.length * 0.06)
      cameraKeys.push({ time: t - 0.3, box: room.box.clone().expandByScalar(0.6), polar: Math.PI * 0.2 })
      const name = room.name || `Room ${index + 1}`
      captions.push({
        start: t, end: t + span - 0.2, title: name,
        sub: `${index + 1} of ${visited.length}${room.area > 0.5 ? ` · ${room.area.toFixed(1)} m²` : ''}`,
      })
      const structure = list.filter((e) => e.phase !== 'items' && e.phase !== 'openings')
        .sort((a, b) => BUILD_ORDER.indexOf(a.phase) - BUILD_ORDER.indexOf(b.phase) || a.seed - b.seed)
      const openings = list.filter((e) => e.phase === 'openings')
      const items = list.filter((e) => e.phase === 'items').sort((a, b) => a.box.min.y - b.box.min.y || a.seed - b.seed)
      stagger(structure, t, t + span * 0.4, 0.8, (e, start, duration) =>
        tracks.set(e.id, { start, duration, motion: e.phase === 'ground' ? { kind: 'spread' } : { kind: 'rise', overshoot: 0.5 }, dust: 0.25 }))
      stagger(openings, t + span * 0.3, t + span * 0.55, 0.5, (e, start, duration) =>
        tracks.set(e.id, { start, duration, motion: { kind: 'pop', overshoot: 1.4 } }))
      stagger(items, t + span * 0.45, t + span * 0.95, 0.6, (e, start, duration) =>
        tracks.set(e.id, { start, duration, motion: { kind: 'drop', height: 1.2 }, dust: 0.2 }))
      t += span
    })

    // Out to the whole house for the shell: anything no room claimed, then the roof.
    cameraKeys.push({ time: t - 0.2, box: set.box.clone().expandByScalar(set.radius * 0.35), polar: Math.PI * 0.33 })
    later.sort((a, b) => byRank(a, b) || a.box.min.y - b.box.min.y)
    const end = t + crowd(later.length, 1.6, 3)
    stagger(later, t, end, 0.9, (e, start, duration) => tracks.set(e.id, {
      start, duration,
      motion: e.phase === 'roof' ? { kind: 'drop', height: 2.5 } : e.phase === 'items' ? { kind: 'pop' } : { kind: 'rise' },
      dust: e.phase === 'roof' ? 0.5 : 0,
    }))
    captions.push({ start: end - 0.6, end: end + 1.6, title: 'Home', sub: `${visited.length} rooms` })
    return { tracks, duration: end + 1.6, captions, cameraKeys, orbit: Math.PI * 0.35 }
  },
}

// ---------------------------------------------------------------------------------------------
// 9. Agents: a crew of cursors builds the house together, as collaborators would in a design
//    tool. Each one goes to the nearest piece nobody has taken, drags its box out on the floor
//    from corner to corner, and pulls the box up to the piece's full height while the piece grows
//    inside it. Floor by floor, in the build order; a piece set in another (a door in its wall)
//    waits for that one to be up. The crew's size (2 to 20, 5 by default) and colours (each its
//    own, or all one) are viewer settings the project's managers choose in Customize; visitors
//    can't change them.

/** A crew's colours, one per cursor, far enough apart to tell twenty of them apart. */
const CREW_COLORS = [
  '#4c8dff', '#ff5c7a', '#22c55e', '#f59e0b', '#a855f7', '#06b6d4', '#ef4444', '#84cc16', '#ec4899', '#14b8a6',
  '#f97316', '#6366f1', '#eab308', '#0ea5e9', '#d946ef', '#10b981', '#fb7185', '#3b82f6', '#c084fc', '#65a30d',
]

export const CREW_MIN = 2
export const CREW_MAX = 20

const agents: AnimationTemplate = {
  id: 'agents',
  name: 'Agents',
  tagline: 'A crew of cursors drags out every piece’s box and pulls it up into 3D.',
  accent: '#4c8dff',
  build(set, options) {
    const crew = Math.round(THREE.MathUtils.clamp(options?.agents ?? 5, CREW_MIN, CREW_MAX))
    const tracks = new Map<string, Track>()
    const pieces = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    // About 1.8 s a piece for one cursor; a small crew on a big house works faster, so the whole
    // build stays under about 40 s.
    const pace = THREE.MathUtils.clamp(40 / Math.max(1, (pieces.length * 1.8) / crew), 0.3, 1)
    const DRAG = 0.45 * pace
    const EXTRUDE = 0.6 * pace
    const PAUSE = 0.12 * pace

    // The crew waits in a ring around the house, a little above it.
    const position: THREE.Vector3[] = []
    const free: number[] = []
    const paths: CursorKey[][] = []
    for (let i = 0; i < crew; i++) {
      const angle = (i / crew) * TAU + 0.4
      const p = new THREE.Vector3(
        set.center.x + Math.cos(angle) * set.radius * 1.25,
        set.groundY + set.size.y * 0.6 + 0.5,
        set.center.z + Math.sin(angle) * set.radius * 1.25,
      )
      position.push(p)
      free.push(0.35 + i * 0.06)
      paths.push([{ time: 0, x: p.x, y: p.y, z: p.z }])
    }

    const ends = new Map<string, number>()
    const boxes: CrewBox[] = []
    const key = (agent: number, time: number, x: number, y: number, z: number) => paths[agent]!.push({ time, x, y, z })
    let index = 0
    while (index < pieces.length) {
      // One group at a time (a floor's walls, its furniture...), shared out among the crew.
      const rank = buildRank(pieces[index]!)
      const pool: BuildElement[] = []
      while (index < pieces.length && buildRank(pieces[index]!) === rank) pool.push(pieces[index++]!)
      while (pool.length > 0) {
        // The cursor that is free first takes the piece nearest it.
        let agent = 0
        for (let i = 1; i < crew; i++) if (free[i]! < free[agent]!) agent = i
        const at = position[agent]!
        let pick = 0
        let best = Infinity
        pool.forEach((e, i) => {
          const d = Math.hypot(e.center.x - at.x, e.box.min.y - at.y, e.center.z - at.z)
          if (d < best) {
            best = d
            pick = i
          }
        })
        const e = pool.splice(pick, 1)[0]!
        // From the footprint's corner nearest the cursor to the opposite one.
        const corners: Array<[number, number]> = [
          [e.box.min.x, e.box.min.z], [e.box.max.x, e.box.min.z], [e.box.max.x, e.box.max.z], [e.box.min.x, e.box.max.z],
        ]
        let from = 0
        for (let i = 1; i < 4; i++) {
          if (Math.hypot(corners[i]![0] - at.x, corners[i]![1] - at.z) < Math.hypot(corners[from]![0] - at.x, corners[from]![1] - at.z)) from = i
        }
        const [ax, az] = corners[from]!
        const [bx, bz] = corners[(from + 2) % 4]!
        const minY = e.box.min.y
        const maxY = Math.max(e.box.max.y, minY + 0.02)
        const travel = THREE.MathUtils.clamp(Math.hypot(ax - at.x, minY - at.y, az - at.z) / 7, 0.25, 0.9) * pace
        const arrive = free[agent]! + travel
        const down = Math.max(arrive, e.parentId ? (ends.get(e.parentId) ?? 0) : 0)
        const rise = down + DRAG
        const top = rise + EXTRUDE
        key(agent, free[agent]!, at.x, at.y, at.z)
        key(agent, arrive, ax, minY, az)
        if (down > arrive) key(agent, down, ax, minY, az)
        key(agent, rise, bx, minY, bz)
        key(agent, top, bx, maxY, bz)
        tracks.set(e.id, { start: rise, duration: EXTRUDE, motion: { kind: 'rise', inOut: true } })
        ends.set(e.id, top)
        boxes.push({ agent, ax, az, bx, bz, minY, maxY, down, drag: DRAG, rise, extrude: EXTRUDE, fade: top + 0.2, gone: top + 0.8 })
        at.set(bx, maxY, bz)
        free[agent] = top + PAUSE
      }
    }

    let end = 0
    for (const f of free) end = Math.max(end, f)
    // Done: each cursor drifts up and away from its last piece as the crew fades out.
    paths.forEach((path, i) => {
      const p = position[i]!
      path.push({ time: free[i]!, x: p.x, y: p.y, z: p.z })
      path.push({ time: end + 1, x: p.x, y: p.y + 0.8, z: p.z })
    })
    return {
      tracks,
      duration: end + 1.4,
      orbit: Math.PI * 0.45,
      crew: {
        agents: paths.map((path, i) => ({
          name: `Agent ${i + 1}`,
          color: options?.agentColor ?? CREW_COLORS[i % CREW_COLORS.length]!,
          path,
        })),
        boxes,
        start: 0.05,
        end: end + 0.3,
      },
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 10. Model kit: the house comes as a kit. Every part lies flat on a sheet beside the plot, in
//     rows by kind (slabs, walls, stairs, doors and windows, furniture, ceilings, roof); one by
//     one, in the build order, each lifts off the sheet, turns upright and flies to its place.
//     A door or window stays set in its wall, as it would on a real sprue.

const KIT_ORDER: readonly BuildPhase[] = ['ground', 'frame', 'walls', 'stairs', 'items', 'ceilings', 'exterior', 'roof', 'openings']

const kit: AnimationTemplate = {
  id: 'kit',
  name: 'Model kit',
  tagline: 'Every part lies flat on a kit sheet, then lifts off and flies into place.',
  accent: '#f97316',
  build(set) {
    const tracks = new Map<string, Track>()
    const parts = set.elements.filter((e) => !e.parentId)
    // Each part laid flat: on its long side if it stands taller than it is thick.
    const laid = parts.map((e) => {
      const lay = new THREE.Quaternion()
      let w = e.size.x
      let d = e.size.z
      let thick = e.size.y
      if (e.size.y > Math.min(e.size.x, e.size.z)) {
        if (e.size.x >= e.size.z) {
          lay.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)
          d = e.size.y
          thick = e.size.z
        } else {
          lay.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
          w = e.size.y
          thick = e.size.x
        }
      }
      return { e, lay, w, d, thick }
    })
    // At a scale that makes the kit about the size of the plot.
    let area = 0
    for (const p of laid) area += p.w * p.d
    const scale = THREE.MathUtils.clamp(Math.sqrt((set.size.x * set.size.z * 0.55) / Math.max(0.01, area)), 0.12, 0.7)
    const pad = Math.max(0.08, set.radius * 0.012)
    const sheetWidth = Math.max(set.size.x, 6)
    const minX = set.center.x - sheetWidth / 2
    const startZ = set.box.max.z + 1.5 + set.radius * 0.15
    const y = set.groundY + 0.02

    // Shelf packing, a new row for each kind of part.
    laid.sort((a, b) => KIT_ORDER.indexOf(a.e.phase) - KIT_ORDER.indexOf(b.e.phase) || b.w * b.d - a.w * a.d)
    let x = minX + pad
    let z = startZ + pad
    let rowDepth = 0
    let phase: BuildPhase | null = null
    const rails: number[] = []
    let maxX = minX + sheetWidth
    for (const p of laid) {
      const w = p.w * scale
      const d = p.d * scale
      const newKind = phase !== null && p.e.phase !== phase
      if (newKind || (x + w > minX + sheetWidth - pad && x > minX + pad)) {
        z += rowDepth + pad
        if (newKind) {
          rails.push(z)
          z += pad
        }
        x = minX + pad
        rowDepth = 0
      }
      phase = p.e.phase
      const slot = new THREE.Vector3(x + w / 2, y + (p.thick * scale) / 2, z + d / 2)
      maxX = Math.max(maxX, x + w + pad)
      x += w + pad
      rowDepth = Math.max(rowDepth, d)
      const from = slot.sub(p.e.center)
      const arc = 1.2 + set.size.y * 0.35 + p.e.seed * 0.8
      tracks.set(p.e.id, { start: 0, duration: 1, motion: { kind: 'kit', from, lay: p.lay, scale, arc }, showBefore: true, dust: 0.25 })
    }
    const maxZ = z + rowDepth + pad

    // A moment to take the kit in, then the parts go, in the build order.
    const order = [...parts].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    const from = 2.2
    const span = THREE.MathUtils.clamp(order.length * 0.14, 9, 24)
    let end = from
    stagger(order, from, from + span, 1.15, (e, start, duration) => {
      const track = tracks.get(e.id)!
      track.start = start
      track.duration = duration
      end = Math.max(end, start + duration)
    })

    const whole = set.box.clone().union(new THREE.Box3(new THREE.Vector3(minX, y, startZ), new THREE.Vector3(maxX, y + 0.5, maxZ)))
    return {
      tracks,
      duration: end + 1.2,
      orbit: Math.PI * 0.2,
      board: { minX, maxX, minZ: startZ, maxZ, y, rails, fadeStart: end - 0.4, fadeEnd: end + 0.6 },
      cameraKeys: [
        { time: 0, box: whole.clone().expandByScalar(set.radius * 0.05), polar: Math.PI * 0.3 },
        { time: end - 0.6, box: set.box.clone().expandByScalar(set.radius * 0.25), polar: Math.PI * 0.32 },
      ],
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 11. Code build: the house is written as code. The screen splits: on one side a conversation
//     (`CodeChat.tsx`) where the person asks for the house and the reply types the build script
//     out line by line, floor by floor, from the project's own pieces (their names and sizes); on
//     the other the 3D view, where each piece appears as its line is done.

const CODE_CALL: Record<string, string> = {
  wall: 'wall', slab: 'slab', door: 'door', window: 'window', item: 'place', roof: 'roof',
  stair: 'stairs', ceiling: 'ceiling', column: 'column', fence: 'fence', zone: 'zone',
}

const m = (n: number) => (Math.round(n * 100) / 100).toFixed(2)

function codeLine(e: BuildElement): string {
  const call = CODE_CALL[e.kind] ?? (e.kind.replace(/[^A-Za-z]/g, '') || 'part')
  const name = e.name ? `"${e.name.replace(/"/g, "'").slice(0, 28)}", ` : ''
  const long = Math.max(e.size.x, e.size.z)
  switch (e.phase) {
    case 'walls':
    case 'frame':
      return `${call}(${name}${m(long)}, ${m(e.size.y)})`
    case 'ground':
    case 'ceilings':
      return `${call}(${name}${m(e.size.x)}, ${m(e.size.z)})`
    case 'openings':
      return `${call}(${name}${m(long)}, ${m(e.size.y)})`
    case 'items':
      return `${call}(${name || '"item", '}at(${m(e.center.x)}, ${m(e.center.z)}))`
    default:
      return `${call}(${name}${m(e.size.x)}, ${m(e.size.y)}, ${m(e.size.z)})`
  }
}

const code: AnimationTemplate = {
  id: 'code',
  name: 'Code build',
  tagline: 'The screen splits: a conversation writes the house as code, and each piece appears as its line runs.',
  accent: '#82aaff',
  build(set) {
    const tracks = new Map<string, Track>()
    const lines: CodePlan['lines'] = []
    const pieces = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    // About 40 s of typing at most, however big the house.
    const chars = pieces.reduce((sum, e) => sum + codeLine(e).length, 0)
    const perChar = Math.min(0.03, 40 / Math.max(1, chars + pieces.length * 6))
    // After the request and the reply's first words.
    let t = 2.4
    const say = (text: string, pause = 0.05) => {
      const start = t
      const end = t + Math.max(0.08, text.length * perChar)
      lines.push({ text, start, end })
      t = end + pause
      return end
    }
    say(`const house = await pascal.project()`, 0.25)
    let storey = -1
    for (const e of pieces) {
      if (e.storey !== storey) {
        storey = e.storey
        const level = set.levels[storey]
        say(`// ${level?.name || (storey === 0 ? 'Ground floor' : `Floor ${storey}`)}`, 0.1)
      }
      const done = say(codeLine(e))
      tracks.set(e.id, {
        start: done,
        duration: e.phase === 'items' || e.phase === 'openings' ? 0.45 : 0.6,
        motion: e.phase === 'items' || e.phase === 'openings' ? { kind: 'pop', overshoot: 1.5 } : { kind: 'rise', inOut: true },
      })
    }
    const last = say(`house.build()  // ${pieces.length} pieces`, 0.3)
    return {
      tracks,
      duration: last + 2,
      orbit: Math.PI * 0.4,
      code: { title: 'build.ts', lines, start: 0.2, end: last + 1.1 },
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 12. Scan: a scanner's beam sweeps across the plot and leaves a point cloud in the exact shape
//     of the house, sampled from its real surfaces; then, floor by floor in the build order, each
//     piece solidifies out of its points.

const scan: AnimationTemplate = {
  id: 'scan',
  name: 'Scan',
  tagline: 'A scanner beam sweeps the plot into a point cloud, and the house solidifies out of it.',
  accent: '#38bdf8',
  build(set) {
    const tracks = new Map<string, Track>()
    const solid = new Map<string, number>()
    const sweepStart = 0.5
    const sweepEnd = sweepStart + THREE.MathUtils.clamp(set.size.x / 3, 3, 6)
    const order = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
    const from = sweepEnd + 0.8
    const span = THREE.MathUtils.clamp(order.length * 0.05, 4, 16)
    let end = from
    stagger(order, from, from + span, 0.7, (e, start, duration) => {
      tracks.set(e.id, { start, duration, motion: { kind: 'rise', inOut: true } })
      solid.set(e.id, start)
      end = Math.max(end, start + duration)
    })
    return {
      tracks,
      duration: end + 1.4,
      orbit: Math.PI * 0.35,
      scan: {
        solid,
        sweepStart,
        sweepEnd,
        fromX: set.box.min.x - 0.4,
        toX: set.box.max.x + 0.4,
        minY: set.groundY,
        maxY: set.box.max.y,
        minZ: set.box.min.z,
        maxZ: set.box.max.z,
        pointSize: THREE.MathUtils.clamp(set.radius * 0.0045, 0.025, 0.07),
        end: end + 1,
      },
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 13. Night draft: in the Noir look, the house is drawn as its wireframe, line by line. Piece by
//     piece in the build order, each piece's real edges are joined end to end as a hand would and
//     every line grows out from its start; a few pieces are on the go at once. As each piece's
//     drawing is finished its frosted body fills in behind the ink, and the ink cools into the
//     Noir edges. Once the whole house is drawn, brush strokes paint the rendered view over the
//     sketch (`outro: 'paint'`).

const sketchbook: AnimationTemplate = {
  id: 'sketch',
  name: 'Night draft',
  tagline: 'The house is drawn as a wireframe, line by line, then painted into the rendered view.',
  accent: '#e0a526',
  look: 'noir',
  outro: 'paint',
  build(set) {
    const tracks = new Map<string, Track>()
    const vertices: number[] = []
    const origins: number[] = []
    const times: number[] = []

    const order = handOrder(set)

    // Each piece's lines, and how long it takes to draw: more line, longer, but not in proportion.
    const wires = order.map((e) => pieceWire(e))
    let budget = RUN_SEGMENTS
    const lengths = wires.map((runs) => {
      let length = 0
      for (const run of runs) for (let i = 3; i < run.length; i += 3) {
        length += Math.hypot(run[i]! - run[i - 3]!, run[i + 1]! - run[i - 2]!, run[i + 2]! - run[i - 1]!)
      }
      return length
    })
    const weights = lengths.map((l) => Math.sqrt(l) + 0.6)
    const total = weights.reduce((sum, w) => sum + w, 0)
    // About 30 s of drawing at most, however big the house.
    const drawing = THREE.MathUtils.clamp(order.length * 0.55, 6, 30)
    const start = 0.9
    // A piece starts once the one before it is half drawn, so a few are on the go at once.
    const OVERLAP = 0.5
    let t = start
    let end = start
    order.forEach((e, index) => {
      const runs = wires[index]!
      const span = (drawing * weights[index]!) / total / OVERLAP
      const from = t
      t += span * OVERLAP
      const segmentsFrom = times.length
      // The time goes to each line by its length, with a beat between lines that don't touch.
      const gap = 0.12 * Math.max(0.02, lengths[index]!) / Math.max(1, runs.length)
      const share = span / Math.max(1e-3, lengths[index]! + gap * runs.length)
      let u = from
      for (const run of runs) {
        u += gap * share
        for (let i = 3; i < run.length && budget > 0; i += 3, budget--) {
          const ax = run[i - 3]!
          const ay = run[i - 2]!
          const az = run[i - 1]!
          const bx = run[i]!
          const by = run[i + 1]!
          const bz = run[i + 2]!
          const done = u + Math.hypot(bx - ax, by - ay, bz - az) * share
          vertices.push(ax, ay, az, bx, by, bz)
          origins.push(ax, ay, az, ax, ay, az)
          times.push(u, done, 0, u, done, 0)
          u = done
        }
      }
      // Drawn: the frosted body fills in behind the ink, and the ink fades into the Noir edges.
      const fill = Math.max(from + span * 0.85, u - 0.1)
      tracks.set(e.id, {
        start: fill,
        duration: e.phase === 'openings' || e.phase === 'items' ? 0.4 : 0.5,
        // Never 'spread': a spreading slab is laid as room tiles in its own colours (`RoomFloors`),
        // which the Noir look would show in colour before the painting.
        motion: { kind: 'rise', inOut: true },
      })
      for (let i = segmentsFrom + 2; i < times.length; i += 3) times[i] = fill + 0.35
      end = Math.max(end, fill + 0.6, u)
    })

    return {
      tracks,
      // A beat on the finished drawing before it is painted.
      duration: end + 1,
      orbit: Math.PI * 0.4,
      // The Noir look throughout, never developed: the painting at the end brings the colour.
      noir: { papers: [], develop: [], rest: [1e6, 1e6 + 1] },
      sketch: {
        vertices: new Float32Array(vertices),
        origins: new Float32Array(origins),
        times: new Float32Array(times),
        // Wet ink glows warm, cools to the wireframe's white and gives way to the Noir edges.
        fresh: '#ffcc6b', ink: '#f2f4f8', opacity: 0.95, through: 0.18,
        start,
        inkEnd: end + 1.5,
      },
    }
  },
}

// ---------------------------------------------------------------------------------------------
// 14. Draftsman: Night draft's twin on paper. The Noir look in its paper palette: graphite lines on a
//     cream sheet and no faces at all, a drawing rather than a model. The house is sketched piece by
//     piece in the build order, loosely, as a hand draws: lines run a little past the corners and
//     wander off true, the longer outlines are gone over a second time, and each floor's rooms and
//     each wall's faces are hatched across. Once a piece is drawn its own wireframe edges come in
//     under the pencil; its outlines stay on, faint, and its hatching to the end. Once the whole
//     house is drawn, brush strokes paint the rendered view over the drawing (`outro: 'paint'`).

/** A wobble the same for every line through a point: from -1 to 1, per axis. */
function wobble(x: number, y: number, z: number, salt: number, out: THREE.Vector3): THREE.Vector3 {
  const h = (k: number) => {
    const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + salt * 19.19 + k * 4.1) * 43758.5453
    return (v - Math.floor(v)) * 2 - 1
  }
  return out.set(h(1), h(2), h(3))
}

/** Draftsman's outlines, and its hatching (a light shade that stays to the end). */
const OUTLINE_OPACITY = 0.9
const HATCH_OPACITY = 0.3

const pencil: AnimationTemplate = {
  id: 'pencil',
  name: 'Draftsman',
  tagline: 'Sketched loosely in pencil on paper, lines only, then painted into the rendered view.',
  accent: '#8a8f98',
  look: 'noir',
  outro: 'paint',
  build(set) {
    const tracks = new Map<string, Track>()
    const vertices: number[] = []
    const origins: number[] = []
    const times: number[] = []
    const alphas: number[] = []
    const order = handOrder(set)
    const jitter = THREE.MathUtils.clamp(set.radius * 0.004, 0.01, 0.04)
    const overshoot = THREE.MathUtils.clamp(set.radius * 0.012, 0.05, 0.22)
    const _w = new THREE.Vector3()
    let budget = RUN_SEGMENTS

    /** A run as a hand draws it: each point off true a little, and running past both ends. */
    const loose = (run: number[], salt: number): number[] => {
      const points: number[] = []
      for (let i = 0; i < run.length; i += 3) {
        wobble(run[i]!, run[i + 1]!, run[i + 2]!, salt, _w)
        points.push(run[i]! + _w.x * jitter, run[i + 1]! + _w.y * jitter * 0.5, run[i + 2]! + _w.z * jitter)
      }
      if (points.length < 6) return points
      const extend = (from: number, toward: number, amount: number) => {
        const dx = points[from]! - points[toward]!
        const dy = points[from + 1]! - points[toward + 1]!
        const dz = points[from + 2]! - points[toward + 2]!
        const l = Math.hypot(dx, dy, dz)
        if (l < 1e-4) return null
        const k = Math.min(amount, l * 0.4) / l
        return [points[from]! + dx * k, points[from + 1]! + dy * k, points[from + 2]! + dz * k]
      }
      wobble(run[0]!, run[1]!, run[2]!, salt + 7, _w)
      const head = extend(0, 3, overshoot * (0.4 + Math.abs(_w.x) * 0.8))
      const n = points.length
      const tail = extend(n - 3, n - 6, overshoot * (0.6 + Math.abs(_w.y) * 0.9))
      return [...(head ?? []), ...points, ...(tail ?? [])]
    }

    /** Each floor's rooms, hatched across at 45°: strokes clipped to the room's outline. */
    const hatched = new Set<number>()
    const hatch = (storey: number, y: number): number[][] => {
      if (hatched.has(storey)) return []
      hatched.add(storey)
      const strokes: number[][] = []
      const gap = THREE.MathUtils.clamp(set.radius * 0.045, 0.22, 0.7)
      for (const room of set.rooms) {
        if (room.storey !== storey || room.outline.length < 3) continue
        const { min, max } = room.box
        const step = gap / 4
        let n = 0
        for (let k = min.x + min.z + gap * 0.5; k < max.x + max.z && n < 40; k += gap, n++) {
          // Along x + z = k, kept where it is inside the room.
          const ax = Math.max(min.x, k - max.z)
          const bx = Math.min(max.x, k - min.z)
          let stroke: number[] = []
          for (let x = ax; x <= bx + 1e-6; x += step) {
            const z = k - x
            if (insideOutline(room.outline, x, z)) stroke.push(x, y, z)
            else if (stroke.length) {
              if (stroke.length >= 6) strokes.push(stroke)
              stroke = []
            }
          }
          if (stroke.length >= 6) strokes.push(n % 2 ? stroke : reverseRun(stroke))
        }
      }
      return strokes
    }

    /**
     * A wall's two faces, hatched across at 45° like its floor, just off each face, and kept clear of
     * the doors and windows set in it. The wall's own frame comes from its shape: the long way along
     * its footprint (so a wall at an angle is hatched along itself), its thickness across.
     */
    const openingsIn = new Map<string, THREE.Box3[]>()
    for (const e of set.elements) {
      if (!e.parentId) continue
      const list = openingsIn.get(e.parentId) ?? []
      list.push(e.box.clone().expandByScalar(0.04))
      openingsIn.set(e.parentId, list)
    }
    const _p = new THREE.Vector3()
    const wallHatch = (e: BuildElement): number[][] => {
      const points: THREE.Vector3[] = []
      e.object.updateWorldMatrix(true, true)
      e.object.traverse((child) => {
        const mesh = child as THREE.Mesh
        const position = mesh.isMesh ? mesh.geometry?.getAttribute('position') : null
        if (!position) return
        const stride = Math.max(1, Math.floor(position.count / 400))
        for (let i = 0; i < position.count; i += stride) points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld))
      })
      if (points.length < 4) return []
      // The long way along the footprint: the main axis of its points on the ground.
      let mx = 0
      let mz = 0
      for (const q of points) {
        mx += q.x
        mz += q.z
      }
      mx /= points.length
      mz /= points.length
      let xx = 0
      let xz = 0
      let zz = 0
      for (const q of points) {
        xx += (q.x - mx) ** 2
        xz += (q.x - mx) * (q.z - mz)
        zz += (q.z - mz) ** 2
      }
      const angle = 0.5 * Math.atan2(2 * xz, xx - zz)
      const ax = Math.cos(angle)
      const az = Math.sin(angle)
      let a0 = Infinity
      let a1 = -Infinity
      let c0 = Infinity
      let c1 = -Infinity
      let y0 = Infinity
      let y1 = -Infinity
      for (const q of points) {
        const along = (q.x - mx) * ax + (q.z - mz) * az
        const across = -(q.x - mx) * az + (q.z - mz) * ax
        a0 = Math.min(a0, along)
        a1 = Math.max(a1, along)
        c0 = Math.min(c0, across)
        c1 = Math.max(c1, across)
        y0 = Math.min(y0, q.y)
        y1 = Math.max(y1, q.y)
      }
      if (a1 - a0 < 0.3 || y1 - y0 < 0.3) return []
      const holes = openingsIn.get(e.id) ?? []
      const gap = THREE.MathUtils.clamp(set.radius * 0.045, 0.22, 0.7)
      const step = gap / 4
      const strokes: number[][] = []
      for (const across of [c0 - 0.006, c1 + 0.006]) {
        const at = (along: number, y: number) =>
          _p.set(mx + ax * along - az * across, y, mz + az * along + ax * across)
        let n = 0
        // Along along + y = k, kept off the openings.
        for (let k = a0 + y0 + gap * 0.5; k < a1 + y1 && n < 80; k += gap, n++) {
          const from = Math.max(a0, k - y1)
          const to = Math.min(a1, k - y0)
          let stroke: number[] = []
          for (let along = from; along <= to + 1e-6; along += step) {
            const q = at(along, k - along)
            if (!holes.some((box) => box.containsPoint(q))) stroke.push(q.x, q.y, q.z)
            else if (stroke.length) {
              if (stroke.length >= 6) strokes.push(stroke)
              stroke = []
            }
          }
          if (stroke.length >= 6) strokes.push(n % 2 ? stroke : reverseRun(stroke))
        }
      }
      return strokes
    }

    // Each piece's strokes: its wireframe loosely, the long outlines again, then its hatching (a
    // floor's rooms, a wall's faces), which stays on to the end.
    const strokesOf = order.map((e) => {
      const runs = pieceWire(e)
      const strokes = runs.map((run) => ({ points: loose(run, 1), keep: false }))
      for (const run of runs) if (runLength(run) > 1.2) strokes.push({ points: loose(run, 2), keep: false })
      const hatching = e.phase === 'ground' ? hatch(e.storey, e.box.max.y + 0.012) : e.phase === 'walls' ? wallHatch(e) : []
      for (const points of hatching) strokes.push({ points, keep: true })
      return strokes
    })
    const lengths = strokesOf.map((strokes) => strokes.reduce((sum, s) => sum + runLength(s.points), 0))
    const weights = lengths.map((l) => Math.sqrt(l) + 0.6)
    const total = weights.reduce((sum, w) => sum + w, 0)
    const drawing = THREE.MathUtils.clamp(order.length * 0.6, 7, 32)
    const start = 0.9
    const OVERLAP = 0.5
    let t = start
    let end = start
    order.forEach((e, index) => {
      const strokes = strokesOf[index]!
      const span = (drawing * weights[index]!) / total / OVERLAP
      const from = t
      t += span * OVERLAP
      const segmentsFrom = times.length
      // A beat between strokes as the pencil lifts.
      const gap = 0.1 * Math.max(0.02, lengths[index]!) / Math.max(1, strokes.length)
      const share = span / Math.max(1e-3, lengths[index]! + gap * strokes.length)
      let u = from
      const kept: boolean[] = []
      for (const { points: stroke, keep } of strokes) {
        u += gap * share
        for (let i = 3; i < stroke.length && budget > 0; i += 3, budget--) {
          const ax = stroke[i - 3]!
          const ay = stroke[i - 2]!
          const az = stroke[i - 1]!
          const bx = stroke[i]!
          const by = stroke[i + 1]!
          const bz = stroke[i + 2]!
          const done = u + Math.hypot(bx - ax, by - ay, bz - az) * share
          vertices.push(ax, ay, az, bx, by, bz)
          origins.push(ax, ay, az, ax, ay, az)
          times.push(u, done, 0, u, done, 0)
          // The hatching is a light shade; the outlines are the pencil's full grey.
          const alpha = keep ? HATCH_OPACITY : OUTLINE_OPACITY
          alphas.push(alpha, alpha)
          kept.push(keep)
          u = done
        }
      }
      // Drawn: its own wireframe edges come in under the pencil, which stays on, faint; the hatching stays.
      const fill = Math.max(from + span * 0.85, u - 0.1)
      tracks.set(e.id, { start: fill, duration: e.phase === 'openings' || e.phase === 'items' ? 0.45 : 0.55, motion: { kind: 'rise', inOut: true } })
      kept.forEach((keep, k) => {
        const at = segmentsFrom + k * 6
        times[at + 2] = times[at + 5] = keep ? 1e6 : fill + 0.4
      })
      end = Math.max(end, fill + 0.6, u)
    })

    return {
      tracks,
      // A beat on the finished drawing before it is painted.
      duration: end + 1.2,
      orbit: Math.PI * 0.4,
      noir: { papers: [], develop: [], rest: [1e6, 1e6 + 1] },
      sketch: {
        vertices: new Float32Array(vertices),
        origins: new Float32Array(origins),
        times: new Float32Array(times),
        // Soft graphite: darkest as it is laid down, then a lighter grey that stays.
        fresh: '#141418', ink: '#4a4a52', opacity: OUTLINE_OPACITY, through: 0.12, rest: 0.45,
        alphas: new Float32Array(alphas),
        start,
        inkEnd: end + 2,
      },
    }
  },
}

function runLength(run: readonly number[]): number {
  let length = 0
  for (let i = 3; i < run.length; i += 3) length += Math.hypot(run[i]! - run[i - 3]!, run[i + 1]! - run[i - 2]!, run[i + 2]! - run[i - 1]!)
  return length
}

function reverseRun(run: readonly number[]): number[] {
  const out: number[] = []
  for (let i = run.length - 3; i >= 0; i -= 3) out.push(run[i]!, run[i + 1]!, run[i + 2]!)
  return out
}

/** The build order; within a group, the piece nearest the last one next, as a hand would go. */
function handOrder(set: BuildSet): BuildElement[] {
  const ranked = [...set.elements].sort((a, b) => byRank(a, b) || a.seed - b.seed)
  const order: BuildElement[] = []
  const at = new THREE.Vector3(set.center.x, set.groundY, set.center.z)
  for (let i = 0; i < ranked.length;) {
    const rank = buildRank(ranked[i]!)
    const pool: BuildElement[] = []
    while (i < ranked.length && buildRank(ranked[i]!) === rank) pool.push(ranked[i++]!)
    while (pool.length > 0) {
      let pick = 0
      let best = Infinity
      pool.forEach((e, k) => {
        const d = Math.hypot(e.center.x - at.x, e.box.min.y - at.y, e.center.z - at.z)
        if (d < best) {
          best = d
          pick = k
        }
      })
      const e = pool.splice(pick, 1)[0]!
      order.push(e)
      at.set(e.center.x, e.box.min.y, e.center.z)
    }
  }
  return order
}

export const TEMPLATES: readonly AnimationTemplate[] = [
  blueprint, timelapse, skydrop, magnetic, ripple, tornado, popup, rooms, agents, kit, code, scan, sketchbook, pencil,
]


export function templateById(id: TemplateId): AnimationTemplate {
  return TEMPLATES.find((template) => template.id === id) ?? blueprint
}
