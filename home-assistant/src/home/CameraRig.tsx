import { emitter } from '@pascal-app/core'
import { framedLookAt } from '@pascal-app/viewer/ui'
import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import type { HomeDevice } from './entities'

/** Where the camera rests: looking from `position` at `target`. */
export type CameraView = { position: THREE.Vector3; target: THREE.Vector3 }

/** A device's view tilts within this (radians from straight down): near enough to the current one,
    never looking straight down on it nor flat along the floor. */
const DEVICE_TILT = [0.55, 1.2] as const
/** A framed room's view tilts within this. */
const FRAME_TILT = [0.35, 1.25] as const
/** At most this much (radians) a wall device turns the view towards its face. */
const WALL_TURN = 0.5
/** A device's view is never nearer than this (metres). */
const MIN_CLOSE = 1.6

/** A view as heading (radians round the vertical, as `atan2(dx, dz)`), tilt from straight down, and distance. */
function viewFrom({ position, target }: CameraView): { heading: number; tilt: number; distance: number } {
  const d = position.clone().sub(target)
  const distance = Math.max(d.length(), 1e-6)
  return {
    heading: Math.hypot(d.x, d.z) > 1e-6 ? Math.atan2(d.x, d.z) : Math.PI / 4,
    tilt: Math.acos(THREE.MathUtils.clamp(d.y / distance, -1, 1)),
    distance,
  }
}

/** `heading` turned towards `goal` by at most `most` radians, the short way round. */
function turnToward(heading: number, goal: number, most: number): number {
  const diff = Math.atan2(Math.sin(goal - heading), Math.cos(goal - heading))
  return heading + THREE.MathUtils.clamp(diff, -most, most)
}

/** Sets `out` to the eye `distance` from `target` at `heading` and `tilt`. */
function placeAround(out: THREE.Vector3, target: THREE.Vector3, heading: number, tilt: number, distance: number) {
  const flat = Math.sin(tilt) * distance
  out.set(target.x + Math.sin(heading) * flat, target.y + Math.cos(tilt) * distance, target.z + Math.cos(heading) * flat)
}

/** Orbit controls that fly closer to the chosen device (from the side the camera already looks, at
    nearly the same tilt) and back out again,
    close in on a group of pins until they separate, or frame what Pascal's viewer asks to frame (a
    room, a floor, the building, from the explore panel) with Pascal's own framing. Shared by the lab
    and the project viewer. */
export function CameraRig({ device, group, home }: { device: HomeDevice | null; group: THREE.Vector3[] | null; home: CameraView }) {
  const controls = useRef<OrbitControlsImpl>(null)
  const camera = useThree((s) => s.camera)
  const invalidate = useThree((s) => s.invalidate)
  const flying = useRef(0)
  const wantPos = useMemo(() => new THREE.Vector3(), [])
  const wantTgt = useMemo(() => new THREE.Vector3(), [])
  /** Where the camera was before it went to a device (a room, say): where Back brings it. */
  const before = useRef<CameraView | null>(null)
  /** The view now, or, mid-flight, the one it is flying to: a new move starts from there. */
  const currentView = (c: OrbitControlsImpl | null): CameraView =>
    flying.current > 0 || !c
      ? { position: wantPos.clone(), target: wantTgt.clone() }
      : { position: camera.position.clone(), target: c.target.clone() }

  useEffect(() => {
    if (device) {
      // from one device to the next keeps the view from before the first; mid-flight, where it was going
      const c = controls.current
      if (!before.current && c) {
        const moving = flying.current > 0
        before.current = {
          position: (moving ? wantPos : camera.position).clone(),
          target: (moving ? wantTgt : c.target).clone(),
        }
      }
      const [x, y, z] = device.anchor.position
      const mount = device.anchor.mount
      // closer to it from where the camera already looks: the same side and tilt, eased a little.
      // Never further out than it is, nearer for wall devices, further back for ceiling fittings
      const reach = mount === 'ceiling' ? 4.2 : mount === 'wall' ? 3 : 3.4
      wantTgt.set(x, mount === 'ceiling' ? y - 0.9 : y - 0.2, z)
      const from = currentView(controls.current)
      const view = viewFrom(from)
      // a wall device turns the view at most a little towards its face, so it isn't seen from behind
      // (`rotationY` 0 faces +x, as the anchor's own frame)
      const front = mount === 'wall' ? Math.atan2(Math.cos(device.anchor.rotationY), -Math.sin(device.anchor.rotationY)) : null
      const heading = front === null ? view.heading : turnToward(view.heading, front, WALL_TURN)
      const tilt = THREE.MathUtils.clamp(view.tilt, DEVICE_TILT[0], DEVICE_TILT[1])
      const dist = THREE.MathUtils.clamp(Math.min(view.distance, reach), MIN_CLOSE, reach)
      placeAround(wantPos, wantTgt, heading, tilt, dist)
    } else if (before.current) {
      // back from a device: to the view it was opened from, not the whole home
      wantPos.copy(before.current.position)
      wantTgt.copy(before.current.target)
      before.current = null
    } else {
      wantPos.copy(home.position)
      wantTgt.copy(home.target)
    }
    flying.current = 1.4
    invalidate()
  }, [device, home, camera, wantPos, wantTgt, invalidate])

  useEffect(() => {
    const c = controls.current
    if (!group?.length || !c) return
    // keep looking from the same side, just closer: near enough that pins a few
    // centimetres apart sit a pin's width apart on screen
    const centre = group.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(group.length)
    const spread = Math.max(...group.map((p) => p.distanceTo(centre)))
    const dir = camera.position.clone().sub(c.target).normalize()
    wantTgt.copy(centre)
    wantPos.copy(centre).addScaledVector(dir, THREE.MathUtils.clamp(spread * 5 + 1.2, 1.4, 9))
    flying.current = 1.4
    invalidate()
  }, [group, camera, wantPos, wantTgt, invalidate])

  // Pascal's framing requests (`frameViewerNode`): this rig owns the camera, so it flies there itself
  useEffect(() => {
    const onFrame = (event: Parameters<typeof framedLookAt>[0]) => {
      const c = controls.current
      if (!c) return
      const fov = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? (camera as THREE.PerspectiveCamera).fov : undefined
      const from = currentView(c)
      const pose = framedLookAt(event, { position: from.position.toArray(), target: from.target.toArray() }, fov)
      if (!pose) return
      wantTgt.set(...pose.target)
      if (event.pose) {
        // an exact view asked for (a saved one): exactly there
        wantPos.set(...pose.position)
      } else {
        // Pascal's framing keeps the heading but sets a 45° tilt; here the tilt stays too (eased
        // into a range that still shows the room), only the distance is Pascal's, to fit it
        const view = viewFrom(from)
        const distance = wantPos.set(...pose.position).distanceTo(wantTgt)
        placeAround(wantPos, wantTgt, view.heading, THREE.MathUtils.clamp(view.tilt, FRAME_TILT[0], FRAME_TILT[1]), distance)
      }
      // framed while a device is open (another room picked): leaving the device stays on this
      if (before.current) before.current = { position: wantPos.clone(), target: wantTgt.clone() }
      flying.current = 1.4
      invalidate()
    }
    emitter.on('camera-controls:frame', onFrame)
    return () => emitter.off('camera-controls:frame', onFrame)
  }, [camera, wantPos, wantTgt, invalidate])

  useEffect(() => {
    camera.position.copy(home.position)
    controls.current?.target.copy(home.target)
    invalidate()
  }, [camera, home, invalidate])

  useFrame((_, delta) => {
    const c = controls.current
    if (!c || flying.current <= 0) return
    // the viewer draws on demand: without the daylight sky nothing else asks for frames, so the
    // flight asks for each one itself, and a long gap between frames is never one big jump
    const dt = Math.min(delta, 1 / 30)
    flying.current -= dt
    const k = 1 - Math.exp(-dt * 3.5)
    camera.position.lerp(wantPos, k)
    c.target.lerp(wantTgt, k)
    c.update()
    invalidate()
  })

  return <OrbitControls ref={controls} makeDefault maxPolarAngle={Math.PI / 2.05} minDistance={1} maxDistance={80} onStart={() => (flying.current = 0)} />
}
