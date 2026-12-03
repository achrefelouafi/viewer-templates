import { useViewer } from '@pascal-app/viewer'
import type { ViewerSource } from '@pascal-app/viewer/ui'
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { passWheel } from '../passWheel'
import { useRoomHover } from './roomHover'
import { type Area, placeTags } from './tagLayout'

/* The rooms' tags, as minimal's (`minimal/src/ui/Marks.tsx` `RoomTags`; `tagLayout.ts` is a copy of
   minimal's `ui/tagLayout.ts`, keep the two the same): each room of
   the floor shown carries its name and area, pinned on a point inside it, about a table's height over
   its floor. Tags never overlap: the picked room's places first, then the larger rooms, each on its
   point or one tag up or down; one with no clear spot folds to a dot on its point, and the dot goes
   too where it would land on a tag or another dot. Rooms under 3 m² are dots until zoomed in. A dot
   pointed at (or its room's row in the explore panel) opens out over the others without moving them.
   Placement is decided on the view as it last stood still, so tags ride their points while the
   camera moves instead of flipping every frame. Here tags also keep off the panels, and a device pin
   that lands under a tag shown hides until zoomed in (`shownTags`, read by `PinTracker`). */

/** How high over its floor a room's tag pins (m), as minimal's `TAG_HEIGHT`: clear of the floor. */
const TAG_HEIGHT = 0.9
/** A dot's size as drawn (px): `tagLayout`'s `PIN`. */
const DOT = 12
/** Rooms smaller than this (m²) show as a dot… */
const SMALL_ROOM = 3
/** …until zoomed in so far that the room spans this many pixels across. */
const ZOOMED_IN = 140
/** How long (ms) the view must stand still before the tags are placed again. */
const SETTLE_MS = 150

/** How a room shows: its tag (moved `nudge` px from its point), a dot on its point, or nothing. */
type Layout = { mode: 'tag' | 'dot' | 'hidden'; nudge: number }

/** The screen the panels cover, which tags keep off (px, from the canvas). */
function takenRects(canvas: DOMRect): Area[] {
  return [...document.querySelectorAll<HTMLElement>('[data-label-avoid]')].flatMap((el) => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return []
    return [{ left: r.left - canvas.left, right: r.right - canvas.left, top: r.top - canvas.top, bottom: r.bottom - canvas.top }]
  })
}

type ZoneNode = { id: string; type: string; name?: string; parentId?: string | null; polygon?: [number, number][] | { points?: [number, number][] }; holes?: [number, number][][] }
type Room = { id: string; name: string; point: [number, number]; area: number }

function inside(polygon: [number, number][], x: number, z: number): boolean {
  let hit = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i]!
    const [xj, zj] = polygon[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit
  }
  return hit
}

/** The room's area (m²), its outline less its holes. */
function areaOf(polygon: [number, number][], holes: [number, number][][]): number {
  const of = (p: [number, number][]) => Math.abs(p.reduce((s, [x1, z1], i) => {
    const [x2, z2] = p[(i + 1) % p.length]!
    return s + x1 * z2 - x2 * z1
  }, 0)) / 2
  return Math.max(0, of(polygon) - holes.reduce((s, h) => s + of(h), 0))
}

/** Where a room's tag pins, in its level's frame: the outline's centroid, or for an L or a U the
    nearest point inside it (minimal's `labelPoint`). */
function labelPoint(polygon: [number, number][], holes: [number, number][][]): [number, number] {
  const within = (x: number, z: number) => inside(polygon, x, z) && !holes.some((h) => inside(h, x, z))
  let twice = 0
  let cx = 0
  let cz = 0
  polygon.forEach(([x1, z1], i) => {
    const [x2, z2] = polygon[(i + 1) % polygon.length]!
    const cross = x1 * z2 - x2 * z1
    twice += cross
    cx += (x1 + x2) * cross
    cz += (z1 + z2) * cross
  })
  const n = polygon.length
  const centroid: [number, number] = Math.abs(twice) > 1e-9
    ? [cx / (3 * twice), cz / (3 * twice)]
    : [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n]
  if (within(centroid[0], centroid[1])) return centroid
  const xs = polygon.map(([x]) => x)
  const zs = polygon.map(([, z]) => z)
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
  const step = Math.max(maxX - minX, maxZ - minZ) / 24
  let best = polygon[0]!
  let bestDistance = Number.POSITIVE_INFINITY
  for (let x = minX + step / 2; x < maxX; x += step) {
    for (let z = minZ + step / 2; z < maxZ; z += step) {
      const d = Math.hypot(x - centroid[0], z - centroid[1])
      if (d < bestDistance && within(x, z)) {
        best = [x, z]
        bestDistance = d
      }
    }
  }
  return best
}

/** As minimal shows an area: one decimal under 10 m². */
function formatArea(area: number) {
  return `${area.toLocaleString('en', { maximumFractionDigits: area < 10 ? 1 : 0 })} m²`
}

/** The tags shown this frame (px, from the canvas): a device pin under one hides until zoomed in
    (`PinTracker`), as a tag folds when it has no room. */
export const shownTags: Area[] = []

function hide(...elements: (HTMLElement | undefined)[]) {
  for (const el of elements) if (el) el.style.visibility = 'hidden'
}

/** Where the tags' overlay sits: the canvas's top left corner, whatever the camera does. */
const TOP_LEFT = (): [number, number] => [0, 0]

type Shown = { room: Room; tag: HTMLButtonElement; at: { x: number; y: number }; w: number; h: number; span: number }

/**
 * Inside the viewer's canvas: the tags of the rooms of the floor shown (none with every floor
 * shown, as in minimal: the rooms are under the roof). A tag picks its room as the explore panel's
 * list does, and lights up while it, its dot or the room's row in the panel is pointed at
 * (`useRoomHover`).
 */
export function RoomLabels({ source, roomId, onPick }: { source: ViewerSource; roomId: string | null; onPick: (zoneId: string) => void }) {
  const levelId = useViewer((s) => s.selection.levelId)
  const size = useThree((s) => s.size)
  const gl = useThree((s) => s.gl)
  const invalidate = useThree((s) => s.invalidate)
  const rooms = useMemo<Room[]>(() => {
    if (!levelId) return []
    return Object.values(source.nodes as unknown as Record<string, ZoneNode | undefined>).flatMap((n) => {
      if (n?.type !== 'zone' || n.parentId !== levelId || !n.name) return []
      const polygon = Array.isArray(n.polygon) ? n.polygon : (n.polygon?.points ?? [])
      const holes = n.holes ?? []
      return polygon.length < 3 ? [] : [{ id: n.id, name: n.name, point: labelPoint(polygon, holes), area: areaOf(polygon, holes) }]
    })
  }, [levelId, source.nodes])

  const tags = useRef(new Map<string, HTMLButtonElement>())
  const dots = useRef(new Map<string, HTMLButtonElement>())
  const scratch = useMemo(() => ({ v: new THREE.Vector3() }), [])
  /** Each tag's size, kept by a ResizeObserver: never read from the layout in a frame. */
  const sizes = useRef(new Map<string, { w: number; h: number }>())
  const sized = useRef(0)
  const observer = useMemo(
    () =>
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const entry of entries) {
              const id = (entry.target as HTMLElement).dataset.room
              const box = entry.borderBoxSize?.[0]
              if (!id || !box || box.inlineSize <= 0) continue
              const before = sizes.current.get(id)
              if (before && Math.abs(before.w - box.inlineSize) < 1 && Math.abs(before.h - box.blockSize) < 1) continue
              sizes.current.set(id, { w: box.inlineSize, h: box.blockSize })
              sized.current++
            }
            invalidate()
          }),
    [invalidate],
  )
  useEffect(() => () => observer?.disconnect(), [observer])

  /** The layout as last decided, and what for. */
  const layout = useRef(new Map<string, Layout>())
  const decided = useRef({ key: '', view: Number.NaN })
  const still = useRef({ view: Number.NaN, since: 0, timer: 0 })
  /** What the panels covered when the tags were last placed. */
  const panels = useRef<Area[]>([])
  /** The tags shown as the pins last saw them. */
  const drawn = useRef('')
  useEffect(() => () => {
    clearTimeout(still.current.timer)
    // labels off: no pin stays hidden under a tag that is gone
    shownTags.length = 0
  }, [])
  // a room pointed at elsewhere (its row in the panel) opens its tag: draw again
  useEffect(() => useRoomHover.subscribe(() => invalidate()), [invalidate])

  useFrame(({ camera }) => {
    const level = levelId ? source.objectFor(levelId) : undefined
    if (!level) {
      shownTags.length = 0
      return
    }
    const { v } = scratch
    const { width, height } = size
    const toScreen = (x: number, z: number) => {
      v.set(x, TAG_HEIGHT, z).applyMatrix4(level.matrixWorld).project(camera)
      return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height, front: Math.abs(v.z) <= 1 }
    }

    const shown: Shown[] = []
    for (const room of rooms) {
      const tag = tags.current.get(room.id)
      if (!tag) continue
      const at = toScreen(room.point[0], room.point[1])
      // a room whose point is off the screen (or behind the camera) has no tag
      if (!at.front || at.x < 0 || at.x > width || at.y < 0 || at.y > height) {
        hide(tag, dots.current.get(room.id))
        continue
      }
      // how wide the room looks: a small room stays a dot until it is this big on screen
      const across = toScreen(room.point[0] + Math.sqrt(room.area), room.point[1])
      const known = sizes.current.get(room.id) ?? { w: tag.offsetWidth, h: tag.offsetHeight }
      shown.push({ room, tag, at, w: known.w, h: known.h, span: Math.hypot(across.x - at.x, across.y - at.y) })
    }

    // the view as one number: when it changes, the layout waits until it has stood still
    camera.updateMatrixWorld()
    let view = width * 7 + height * 13
    const me = camera.matrixWorldInverse.elements
    const pe = camera.projectionMatrix.elements
    for (let i = 0; i < 16; i++) view += (i + 1) * (me[i]! * 1.37 + pe[i]! * 0.71)
    const now = performance.now()
    if (view !== still.current.view) {
      still.current.view = view
      still.current.since = now
      clearTimeout(still.current.timer)
      // the viewer draws on demand: ask for the frame that places the tags once it stands still
      still.current.timer = window.setTimeout(() => invalidate(), SETTLE_MS + 20)
    }
    // what changes the set (rooms on screen, the picked room, a size) places at once
    const key = `${shown.map((s) => s.room.id).join()}|${roomId}|${sized.current}`
    if (key !== decided.current.key || (now - still.current.since >= SETTLE_MS && decided.current.view !== view)) {
      decided.current = { key, view }
      panels.current = takenRects(gl.domElement.getBoundingClientRect())
      layout.current = place(shown, roomId, panels.current)
    } else if (decided.current.view !== view) {
      // moving (a tilt draws points together as a zoom does not): the tags shown keep clear of each
      // other every frame, by stepping a tag up or down or folding it, and none opens until it stands
      // still. The panels as last measured: they do not move with the camera, and measuring them
      // every frame would make the browser lay the page out every frame
      layout.current = keepClear(shown, layout.current, roomId, panels.current)
    }

    const hotId = useRoomHover.getState().id
    shownTags.length = 0
    for (const s of shown) {
      const id = s.room.id
      const picked = id === roomId
      const hot = !picked && hotId === id
      const at = layout.current.get(id) ?? { mode: 'dot', nudge: 0 }
      const dot = dots.current.get(id)
      // with a room picked, the others step back
      const dim = roomId !== null && !picked && !hot
      // a dot pointed at opens out on its point, over the others
      const mode = picked || hot ? 'tag' : at.mode
      if (mode !== 'tag') {
        hide(s.tag)
        if (dot) {
          dot.style.transform = `translate(${s.at.x - DOT / 2}px, ${s.at.y - DOT / 2}px)`
          dot.style.visibility = mode === 'dot' ? 'visible' : 'hidden'
          dot.style.opacity = dim ? '0.55' : ''
        }
        continue
      }
      hide(dot)
      const nudge = at.mode === 'tag' ? at.nudge : 0
      // on its point every frame; the nudge is its own `translate`, a CSS transition as minimal's
      // `--nudge`, so a tag moving to a new spot slides there
      s.tag.style.transform = `translate(${s.at.x - s.w / 2}px, ${s.at.y - s.h / 2}px)`
      s.tag.style.translate = `0 ${nudge}px`
      shownTags.push({ left: s.at.x - s.w / 2, right: s.at.x + s.w / 2, top: s.at.y - s.h / 2 + nudge, bottom: s.at.y + s.h / 2 + nudge })
      s.tag.style.visibility = 'visible'
      s.tag.style.opacity = dim ? '0.55' : ''
      s.tag.style.zIndex = picked ? '2' : hot ? '3' : ''
    }
    // the pins read the tags shown (`PinTracker`), and may have run before this in the frame: when
    // they changed, draw once more, or a pin stays over a tag placed in the frame the view settled
    let mark = ''
    for (const t of shownTags) mark += `${Math.round(t.left)},${Math.round(t.top)},${Math.round(t.right)};`
    if (mark !== drawn.current) {
      drawn.current = mark
      invalidate()
    }
  })

  if (!levelId || !rooms.length) return null
  return (
    // under the panels and cards (z-20 and up), over the plan
    <Html calculatePosition={TOP_LEFT} zIndexRange={[15, 0]}>
      <div className="pointer-events-none absolute top-0 left-0" style={{ width: size.width, height: size.height }}>
        {rooms.map((room) => (
          <RoomDot
            dotRef={(el) => (el ? dots.current.set(room.id, el) : dots.current.delete(room.id))}
            key={`dot-${room.id}`}
            name={room.name}
            area={room.area}
            onPick={onPick}
            roomId={room.id}
          />
        ))}
        {rooms.map((room) => (
          <RoomTag
            area={room.area}
            key={room.id}
            name={room.name}
            onPick={onPick}
            picked={room.id === roomId}
            roomId={room.id}
            tagRef={(el) => {
              const before = tags.current.get(room.id)
              if (before && before !== el) observer?.unobserve(before)
              if (el) {
                tags.current.set(room.id, el)
                observer?.observe(el)
              } else {
                tags.current.delete(room.id)
              }
            }}
          />
        ))}
      </div>
    </Html>
  )
}

/**
 * Where each tag goes, through minimal's `placeTags`: the picked room's first and kept on its point,
 * then the larger rooms, each on its point or one tag up or down wherever it clears the tags placed
 * before it and the panels; otherwise a dot, or nothing where even the dot would land on
 * something. Rooms under 3 m² are dots until zoomed in.
 */
function place(shown: readonly Shown[], roomId: string | null, taken: readonly Area[]): Map<string, Layout> {
  const placement = placeTags(
    shown.map((s) => {
      const picked = s.room.id === roomId
      return {
        id: s.room.id, x: s.at.x, y: s.at.y, width: s.w, height: s.h,
        priority: picked ? Number.MAX_VALUE : s.room.area,
        small: !picked && s.room.area < SMALL_ROOM && s.span < ZOOMED_IN,
        keep: picked,
      }
    }),
    taken,
  )
  const layout = new Map<string, Layout>()
  for (const [id, at] of placement) layout.set(id, typeof at === 'number' ? { mode: 'tag', nudge: at } : { mode: at === 'pin' ? 'dot' : 'hidden', nudge: 0 })
  return layout
}

/** `tagLayout`'s gap kept between two tags (px). */
const GAP = 4

/**
 * While the view moves: the layout last decided, kept clear at the points as they are now. The same
 * order and rules as `placeTags`, but only ever folding: a tag shown stays where it is if that is
 * clear, else tries its point and one tag up or down, else folds to a dot; a dot or a hidden room
 * does not open into a tag (that waits for the view to stand still), so tags do not flicker in.
 */
function keepClear(shown: readonly Shown[], before: ReadonlyMap<string, Layout>, roomId: string | null, taken: readonly Area[]): Map<string, Layout> {
  const box = (x: number, y: number, w: number, h: number): Area => ({ left: x - w / 2 - GAP / 2, right: x + w / 2 + GAP / 2, top: y - h / 2 - GAP / 2, bottom: y + h / 2 + GAP / 2 })
  const clear = (b: Area, placed: readonly Area[]) => placed.every((o) => b.right <= o.left || b.left >= o.right || b.bottom <= o.top || b.top >= o.bottom)
  const placed: Area[] = [...taken]
  const ordered = [...shown].sort((a, b) => {
    const pa = a.room.id === roomId ? Number.MAX_VALUE : a.room.area
    const pb = b.room.id === roomId ? Number.MAX_VALUE : b.room.area
    return pb - pa || a.room.id.localeCompare(b.room.id)
  })
  const layout = new Map<string, Layout>()
  for (const s of ordered) {
    const was = before.get(s.room.id)
    if (s.room.id === roomId) {
      layout.set(s.room.id, { mode: 'tag', nudge: 0 })
      placed.push(box(s.at.x, s.at.y, s.w, s.h))
      continue
    }
    layout.set(s.room.id, { mode: 'dot', nudge: 0 })
    if (was?.mode !== 'tag') continue
    const step = s.h + GAP
    for (const nudge of new Set([was.nudge, 0, -step, step])) {
      const b = box(s.at.x, s.at.y + nudge, s.w, s.h)
      if (!clear(b, placed)) continue
      layout.set(s.room.id, { mode: 'tag', nudge })
      placed.push(b)
      break
    }
  }
  for (const s of ordered) {
    if (layout.get(s.room.id)?.mode !== 'dot') continue
    const b = box(s.at.x, s.at.y, DOT, DOT)
    if (clear(b, placed)) placed.push(b)
    else layout.set(s.room.id, { mode: 'hidden', nudge: 0 })
  }
  return layout
}

/** Pointing at a room's tag or dot lights it, as its row in the panel does. */
const hover = (roomId: string) => ({
  onPointerEnter: () => useRoomHover.getState().set(roomId),
  onPointerLeave: () => {
    if (useRoomHover.getState().id === roomId) useRoomHover.getState().set(null)
  },
})

function RoomTag({ roomId, name, area, picked, onPick, tagRef }: {
  roomId: string
  name: string
  area: number
  picked: boolean
  onPick: (zoneId: string) => void
  tagRef: (el: HTMLButtonElement | null) => void
}) {
  const lit = useRoomHover((s) => s.id === roomId)
  return (
    <button
      aria-pressed={picked}
      className={`pointer-events-auto absolute top-0 left-0 flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 font-medium text-[13px] shadow-sm backdrop-blur transition-[translate,background-color,border-color,color,opacity] duration-[160ms] ease-out ${
        picked
          ? 'border-foreground bg-foreground text-background'
          : lit
            ? 'border-foreground bg-background text-foreground'
            : 'border-border/60 bg-background/80 text-foreground hover:bg-background'
      }`}
      data-room={roomId}
      onClick={() => onPick(roomId)}
      ref={tagRef}
      // placed by the frame loop; hidden until then
      style={{ visibility: 'hidden' }}
      type="button"
      onWheel={passWheel}
      {...hover(roomId)}
    >
      <span>{name}</span>
      <span className={`font-mono font-normal text-[11px] ${picked ? 'text-background/75' : 'text-muted-foreground'}`}>{formatArea(area)}</span>
    </button>
  )
}

/** A folded tag: a dot on the room's point, small to see but not to hit; pointed at, its tag opens. */
function RoomDot({ roomId, name, area, onPick, dotRef }: {
  roomId: string
  name: string
  area: number
  onPick: (zoneId: string) => void
  dotRef: (el: HTMLButtonElement | null) => void
}) {
  return (
    <button
      aria-label={`${name}, ${formatArea(area)}`}
      className="pointer-events-auto absolute top-0 left-0 grid place-items-center rounded-full transition-opacity after:absolute after:-inset-2"
      onClick={() => onPick(roomId)}
      ref={dotRef}
      style={{ visibility: 'hidden', width: DOT, height: DOT }}
      type="button"
      onWheel={passWheel}
      {...hover(roomId)}
    >
      <span className="size-2 rounded-full border-[1.5px] border-background bg-muted-foreground shadow-[0_0_0_0.5px_var(--border)]" />
    </button>
  )
}
