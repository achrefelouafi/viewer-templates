import { useViewer } from '@pascal-app/viewer'
import type { ViewerSource } from '@pascal-app/viewer/ui'
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useRoomHover } from './roomHover'

/** How high over its floor a room's dot sits, in metres. */
const DOT_Y = 0.05
/** How high over its floor a room's label stands, above the walls, in metres. */
const LABEL_Y = 3.6
/** Space kept between two labels on screen, in pixels. */
const GAP = 4
/** How far a label may climb over the others (px) before it shrinks instead. */
const MAX_LIFT = 72
/** A crowded label's size, against its full size. */
const SMALL = 0.78
/** How much of the way to its new place a label goes each frame: it glides, never jumps. */
const EASE = 0.25

type Rect = { l: number; r: number; t: number; b: number }
/** Where a label is drawn now, easing toward where the layout wants it. */
type Placement = { lift: number; scale: number; small: boolean }

/**
 * How far up (px) a label of `w` × `h` whose bottom middle is at (`x`, `y`) must climb to clear
 * the labels already placed: up past each one in its way, until none is.
 */
function climb(x: number, y: number, w: number, h: number, placed: readonly Rect[]): number {
  const l = x - w / 2
  const r = x + w / 2
  let b = y
  for (let guard = 0; guard <= placed.length; guard++) {
    const hit = placed.find((p) => l < p.r + GAP && r > p.l - GAP && b > p.t - GAP && b - h < p.b + GAP)
    if (!hit) break
    b = hit.t - GAP
  }
  return y - b
}

type ZoneNode = { id: string; type: string; name?: string; parentId?: string | null; polygon?: [number, number][] | { points?: [number, number][] } }
type Room = { id: string; name: string; centre: [number, number]; polygon: [number, number][] }

/** The middle of a room's outline, in its level's own frame. */
function centreOf(polygon: [number, number][]): [number, number] {
  let area = 0
  let x = 0
  let z = 0
  polygon.forEach(([x1, z1], i) => {
    const [x2, z2] = polygon[(i + 1) % polygon.length]!
    const cross = x1 * z2 - x2 * z1
    area += cross
    x += (x1 + x2) * cross
    z += (z1 + z2) * cross
  })
  if (Math.abs(area) < 1e-6) {
    const n = polygon.length
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n]
  }
  return [x / (3 * area), z / (3 * area)]
}

function hide(...elements: (HTMLElement | SVGElement | undefined)[]) {
  for (const el of elements) if (el) el.style.visibility = 'hidden'
}

/** Where the labels' overlay sits: the canvas's top left corner, whatever the camera does. */
const TOP_LEFT = (): [number, number] => [0, 0]

/**
 * Inside the viewer's canvas: the name of each room of the floor shown, standing in 3D over the
 * middle of its room, above the walls, on a stick that rises straight up from a dot on its floor. As
 * the camera turns, label and stick stay where they are in the room, so the stick is vertical in
 * the world, not on the screen. A label picks its room as the explore panel's list does, and lights up while it or the room's row in the panel is pointed
 * at (`useRoomHover`).
 */
export function RoomLabels({ source, roomId, onPick }: { source: ViewerSource; roomId: string | null; onPick: (zoneId: string) => void }) {
  const levelId = useViewer((s) => s.selection.levelId)
  const size = useThree((s) => s.size)
  const rooms = useMemo<Room[]>(() => {
    if (!levelId) return []
    return Object.values(source.nodes as unknown as Record<string, ZoneNode | undefined>).flatMap((n) => {
      if (n?.type !== 'zone' || n.parentId !== levelId || !n.name) return []
      const polygon = Array.isArray(n.polygon) ? n.polygon : (n.polygon?.points ?? [])
      return polygon.length < 3 ? [] : [{ id: n.id, name: n.name, centre: centreOf(polygon), polygon }]
    })
  }, [levelId, source.nodes])

  const pills = useRef(new Map<string, HTMLButtonElement>())
  const lines = useRef(new Map<string, SVGLineElement>())
  const dots = useRef(new Map<string, SVGCircleElement>())
  const scratch = useMemo(() => ({ v: new THREE.Vector3() }), [])
  const invalidate = useThree((s) => s.invalidate)
  /** Each label's size at full scale, kept by a ResizeObserver: never read from the layout in a frame. */
  const sizes = useRef(new Map<string, { w: number; h: number }>())
  const placements = useRef(new Map<string, Placement>())
  const observer = useMemo(
    () =>
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const entry of entries) {
              const id = (entry.target as HTMLElement).dataset.room
              const box = entry.borderBoxSize?.[0]
              if (id && box) sizes.current.set(id, { w: box.inlineSize, h: box.blockSize })
            }
            invalidate()
          }),
    [invalidate],
  )
  useEffect(() => () => observer?.disconnect(), [observer])
  const sizeOf = (id: string, pill: HTMLElement) => {
    let known = sizes.current.get(id)
    if (!known) {
      // once, before the observer has reported
      known = { w: pill.offsetWidth, h: pill.offsetHeight }
      sizes.current.set(id, known)
    }
    return known
  }
  const hovered = useRoomHover((s) => s.id)

  useFrame(({ camera }) => {
    const level = levelId ? source.objectFor(levelId) : undefined
    if (!level) return
    const { v } = scratch
    const { width, height } = size
    const toScreen = (x: number, y: number, z: number) => {
      v.set(x, y, z).applyMatrix4(level.matrixWorld).project(camera)
      return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height, front: v.z < 1 }
    }
    // a room whose middle is off the screen (behind the camera, or zoomed past) has no label
    const onScreen = (d: { x: number; y: number; front: boolean }) => d.front && d.x >= 0 && d.x <= width && d.y >= 0 && d.y <= height

    type Shown = { room: Room; pill: HTMLButtonElement; foot: { x: number; y: number }; head: { x: number; y: number }; w: number; h: number; first: boolean }
    const shown: Shown[] = []
    for (const room of rooms) {
      const pill = pills.current.get(room.id)
      if (!pill) continue
      const foot = toScreen(room.centre[0], DOT_Y, room.centre[1])
      const head = toScreen(room.centre[0], LABEL_Y, room.centre[1])
      if (!onScreen(foot) || !head.front) {
        hide(pill, lines.current.get(room.id), dots.current.get(room.id))
        placements.current.delete(room.id)
        continue
      }
      const { w, h } = sizeOf(room.id, pill)
      shown.push({ room, pill, foot, head, w, h, first: room.id === roomId || room.id === hovered })
    }

    // The picked (or pointed at) label keeps its place; the others from the bottom of the screen up,
    // the nearest rooms first. Each climbs over the labels already placed, and one that would climb
    // too far shrinks instead (and grows back once there is room again).
    shown.sort((a, b) => Number(b.first) - Number(a.first) || b.head.y - a.head.y)
    const placed: Rect[] = []
    let moving = false
    for (const s of shown) {
      const now = placements.current.get(s.room.id) ?? { lift: 0, scale: 1, small: false }
      let lift = climb(s.head.x, s.head.y, s.w, s.h, placed)
      const small = !s.first && (now.small ? lift > MAX_LIFT * 0.6 : lift > MAX_LIFT)
      if (small) lift = climb(s.head.x, s.head.y, s.w * SMALL, s.h * SMALL, placed)
      const scale = small ? SMALL : 1
      const w = s.w * scale
      const h = s.h * scale
      const bottom = s.head.y - lift
      placed.push({ l: s.head.x - w / 2, r: s.head.x + w / 2, t: bottom - h, b: bottom })

      // glide toward that place
      const next: Placement = { lift: now.lift + (lift - now.lift) * EASE, scale: now.scale + (scale - now.scale) * EASE, small }
      if (Math.abs(lift - next.lift) < 0.5) next.lift = lift
      if (Math.abs(scale - next.scale) < 0.005) next.scale = scale
      if (next.lift !== lift || next.scale !== scale) moving = true
      placements.current.set(s.room.id, next)

      const top = s.head.y - next.lift
      // the label's bottom middle on the stick's top, scaled about its own top left corner
      s.pill.style.transformOrigin = '0 0'
      s.pill.style.transform = `translate(${s.head.x - (s.w * next.scale) / 2}px, ${top - s.h * next.scale}px) scale(${next.scale})`
      s.pill.style.visibility = 'visible'
      const line = lines.current.get(s.room.id)
      if (line) {
        line.setAttribute('x1', String(s.head.x))
        line.setAttribute('y1', String(top))
        line.setAttribute('x2', String(s.foot.x))
        line.setAttribute('y2', String(s.foot.y))
        line.style.visibility = 'visible'
      }
      const dot = dots.current.get(s.room.id)
      if (dot) {
        dot.setAttribute('cx', String(s.foot.x))
        dot.setAttribute('cy', String(s.foot.y))
        dot.style.visibility = 'visible'
      }
    }
    // the viewer draws on demand: ask for the frames the glide needs
    if (moving) invalidate()
  })

  if (!levelId || !rooms.length) return null
  return (
    // under the panels and cards (z-20 and up), over the plan
    <Html calculatePosition={TOP_LEFT} zIndexRange={[15, 0]}>
      <div className="pointer-events-none absolute top-0 left-0" style={{ width: size.width, height: size.height }}>
        <svg aria-hidden="true" className="absolute inset-0 overflow-visible text-foreground" height={size.height} width={size.width}>
          {rooms.map((room) => (
            <RoomLead
              dotRef={(el) => (el ? dots.current.set(room.id, el) : dots.current.delete(room.id))}
              key={room.id}
              lineRef={(el) => (el ? lines.current.set(room.id, el) : lines.current.delete(room.id))}
              picked={room.id === roomId}
              roomId={room.id}
            />
          ))}
        </svg>
        {rooms.map((room) => (
          <RoomPill
            key={room.id}
            name={room.name}
            onPick={onPick}
            picked={room.id === roomId}
            pillRef={(el) => {
              const before = pills.current.get(room.id)
              if (before && before !== el) observer?.unobserve(before)
              if (el) {
                pills.current.set(room.id, el)
                observer?.observe(el)
              } else {
                pills.current.delete(room.id)
              }
            }}
            roomId={room.id}
          />
        ))}
      </div>
    </Html>
  )
}

function RoomLead({ roomId, picked, lineRef, dotRef }: {
  roomId: string
  picked: boolean
  lineRef: (el: SVGLineElement | null) => void
  dotRef: (el: SVGCircleElement | null) => void
}) {
  const lit = useRoomHover((s) => s.id === roomId) || picked
  return (
    <g className="transition-opacity" opacity={lit ? 0.95 : 0.55}>
      <line ref={lineRef} stroke="currentColor" strokeWidth={lit ? 1.25 : 1} />
      <circle className="fill-background" r={3.5} ref={dotRef} stroke="currentColor" strokeWidth={1.25} />
    </g>
  )
}

function RoomPill({ roomId, name, picked, onPick, pillRef }: {
  roomId: string
  name: string
  picked: boolean
  onPick: (zoneId: string) => void
  pillRef: (el: HTMLButtonElement | null) => void
}) {
  const lit = useRoomHover((s) => s.id === roomId)
  return (
    <button
      aria-pressed={picked}
      className={`pointer-events-auto absolute top-0 left-0 whitespace-nowrap rounded-full border px-4 py-1.5 font-medium text-sm shadow-sm backdrop-blur transition-colors ${
        picked || lit
          ? 'border-foreground bg-foreground text-background'
          : 'border-border/60 bg-background/70 text-foreground hover:bg-background'
      }`}
      onClick={() => onPick(roomId)}
      onPointerEnter={() => useRoomHover.getState().set(roomId)}
      onPointerLeave={() => {
        if (useRoomHover.getState().id === roomId) useRoomHover.getState().set(null)
      }}
      data-room={roomId}
      ref={pillRef}
      // placed by the frame loop; hidden until then
      style={{ visibility: 'hidden' }}
      type="button"
    >
      {name}
    </button>
  )
}
