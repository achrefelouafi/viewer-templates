import * as THREE from 'three'
import type { BuildElement } from './elements'
import type { Motion, Track } from './templates'

/**
 * Where a piece is at a moment of its track, as a motion in world space about a world pivot:
 * `M = T(offset) · T(pivot) · R · S · T(-pivot)`. The animator turns it into the object's local
 * transform through its parent's rest frame, so a door inherits whatever its wall is doing.
 */

export type Pose = {
  visible: boolean
  /** True at rest: the object gets its own transform back exactly. */
  rest: boolean
  offset: THREE.Vector3
  pivot: THREE.Vector3
  rotation: THREE.Quaternion
  scale: THREE.Vector3
}

export function createPose(): Pose {
  return {
    visible: true,
    rest: true,
    offset: new THREE.Vector3(),
    pivot: new THREE.Vector3(),
    rotation: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1),
  }
}

const MIN = 1e-3
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3
const easeInQuad = (t: number) => t * t
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
/** GSAP's back.out: goes `s` past the end and comes back. */
const backOut = (t: number, s = 1.70158) => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2

/** Share of a drop spent falling; the rest is the landing. */
export const DROP_FALL = 0.62
/** When each motion makes contact (for its dust), as a share of its duration. */
export function arrivalOf(motion: Motion): number {
  switch (motion.kind) {
    case 'drop': return DROP_FALL
    case 'tilt': return 0.78
    case 'fly': return 0.9
    case 'rise': return 0.85
    case 'vortex': return 0.93
    case 'page': return 0.8
    case 'kit': return 0.92
    default: return 0.6
  }
}

const _axis = new THREE.Vector3()
const _upright = new THREE.Quaternion()

function basePivot(element: BuildElement, out: THREE.Vector3) {
  return out.set(element.center.x, element.box.min.y, element.center.z)
}

/**
 * Turns the piece `angle` radians about the bottom edge on its `side` face across `axis` (the
 * hinge runs along `axis`): at 0 it is at rest, at π/2 it lies flat that way, at π it is folded
 * right over onto the far side of the hinge.
 */
function hinge(element: BuildElement, axis: 'x' | 'z', side: 1 | -1, angle: number, pose: Pose) {
  if (axis === 'x') {
    pose.pivot.set(element.center.x, element.box.min.y, element.center.z + side * (element.size.z / 2))
    pose.rotation.setFromAxisAngle(_axis.set(1, 0, 0), side * angle)
  } else {
    pose.pivot.set(element.center.x + side * (element.size.x / 2), element.box.min.y, element.center.z)
    pose.rotation.setFromAxisAngle(_axis.set(0, 0, 1), -side * angle)
  }
}

/**
 * Fills `pose` for `element` at `time` on its `track`. Before the track starts the piece is
 * hidden (or held at its first pose when the track shows it early); after it ends it is at rest.
 */
export function poseAt(element: BuildElement, track: Track | undefined, time: number, clock: number, pose: Pose): Pose {
  pose.offset.set(0, 0, 0)
  pose.rotation.identity()
  pose.scale.set(1, 1, 1)
  pose.visible = true
  pose.rest = false
  if (!track) {
    pose.rest = true
    return pose
  }
  // Hidden until it shows: its start, or earlier for a piece seen waiting (exploded, in a funnel).
  const showFrom = track.showFrom ?? (track.showBefore ? -Infinity : track.start)
  if (time < showFrom) {
    pose.visible = false
    return pose
  }
  const u = clamp01((time - track.start) / track.duration)
  if (u >= 1) {
    pose.rest = true
    return pose
  }

  const motion = track.motion
  switch (motion.kind) {
    case 'rise': {
      basePivot(element, pose.pivot)
      const s = motion.inOut ? easeInOutCubic(u) : motion.overshoot ? backOut(u, motion.overshoot) : easeOutCubic(u)
      pose.scale.set(1, Math.max(MIN, s), 1)
      break
    }
    case 'spread': {
      basePivot(element, pose.pivot)
      const s = Math.max(MIN, easeOutCubic(u))
      pose.scale.set(s, Math.max(MIN, Math.min(1, 0.15 + u * 1.5)), s)
      break
    }
    case 'pop': {
      basePivot(element, pose.pivot)
      pose.scale.setScalar(Math.max(MIN, backOut(u, motion.overshoot ?? 1.7)))
      break
    }
    case 'drop': {
      basePivot(element, pose.pivot)
      if (u < DROP_FALL) {
        const f = u / DROP_FALL
        pose.offset.y = motion.height * (1 - easeInQuad(f))
        // Stretched a little by the speed of the fall.
        const stretch = 1 + 0.06 * f
        pose.scale.set(1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch))
        if (motion.spin) {
          pose.rotation.setFromAxisAngle(_axis.set(0, 1, 0), motion.spin * Math.PI * (1 - f))
        }
      } else {
        // Squash on impact, a small hop, and settle.
        const k = (u - DROP_FALL) / (1 - DROP_FALL)
        const wobble = Math.sin(k * Math.PI * 2.2) * (1 - k) ** 2
        const squash = 0.16 * wobble
        pose.scale.set(1 + squash * 0.5, Math.max(MIN, 1 - squash), 1 + squash * 0.5)
        pose.offset.y = Math.max(0, Math.sin(k * Math.PI) * (1 - k)) * Math.min(0.12, motion.height * 0.015)
      }
      break
    }
    case 'tilt': {
      // The hinge is the bottom edge on the `side` face; the panel starts lying flat that way.
      hinge(element, motion.axis, motion.side, (Math.PI / 2) * (1 - backOut(u, 0.5)), pose)
      break
    }
    case 'page': {
      // Folded right over the hinge at first; it swings up through upright and lays down flat.
      hinge(element, motion.axis, motion.side, Math.PI * (1 - backOut(easeInOutCubic(u), 0.6)), pose)
      break
    }
    case 'extend': {
      const e = easeOutCubic(u)
      if (motion.axis === 'x') {
        pose.pivot.set(motion.side > 0 ? element.box.min.x : element.box.max.x, element.box.min.y, element.center.z)
        pose.scale.set(Math.max(MIN, e), 1, 1)
      } else {
        pose.pivot.set(element.center.x, element.box.min.y, motion.side > 0 ? element.box.min.z : element.box.max.z)
        pose.scale.set(1, 1, Math.max(MIN, e))
      }
      break
    }
    case 'fly': {
      pose.pivot.copy(element.center)
      const e = easeInOutCubic(u)
      const left = 1 - e
      pose.offset.copy(motion.from).multiplyScalar(left)
      // An arc on the way in, and the float it hung in before, dying away.
      pose.offset.y += Math.sin(e * Math.PI) * motion.arc * left
      pose.offset.y += Math.sin(clock * 1.7 + motion.hover) * 0.25 * left
      pose.rotation.setFromAxisAngle(motion.axis, motion.turns * Math.PI * 2 * left + Math.sin(clock + motion.hover) * 0.08 * left)
      // The snap: a quick pulse as it locks in.
      if (u > 0.86) {
        const k = (u - 0.86) / 0.14
        pose.scale.setScalar(1 + Math.sin(k * Math.PI) * 0.05)
      }
      break
    }
    case 'ripple': {
      basePivot(element, pose.pivot)
      const seconds = u * track.duration
      const k = clamp01(seconds / motion.settle)
      // Tall pieces lean less, so a wall's top never swings far.
      const leanScale = 0.16 / Math.max(1, element.size.y / 1.2)
      let lean = 0
      if (k < 1) {
        // Up out of the floor on a damped spring: past full height, under it, and settled.
        const rise = 1 - Math.exp(-6.5 * k) * Math.cos(3.4 * Math.PI * k)
        const up = Math.max(MIN, rise * (0.35 + 0.65 * easeOutCubic(clamp01(k * 3))))
        // Wider while squat, narrower while stretched: it keeps its body as it springs.
        const across = Math.min(1.25, Math.max(0.88, 1 + (1 - up) * 0.22))
        pose.scale.set(across, up, across)
        // The crest heaves it up as it passes, then lets it down.
        pose.offset.y = Math.sin(clamp01(k * 2.2) * Math.PI) * motion.bump * (1 - k) ** 2
        // Leans away from the wave as the crest goes under it, and rocks back to upright.
        lean = leanScale * Math.exp(-4.5 * k) * Math.sin(2.6 * Math.PI * k)
      }
      // Each later wave that passes heaves it again, a little, and rocks it.
      for (const at of motion.echoes) {
        const e = (seconds - at) / motion.echo
        if (e <= 0 || e >= 1) continue
        const swell = Math.sin(e * Math.PI) * (1 - e)
        pose.offset.y += swell * Math.min(0.14, motion.bump * 0.4)
        pose.scale.y *= 1 + swell * 0.04
        lean += leanScale * 0.5 * Math.exp(-3 * e) * Math.sin(2 * Math.PI * e)
      }
      if (lean !== 0 && (motion.dirX !== 0 || motion.dirZ !== 0)) {
        // About up × heading, which tips the top towards the heading.
        pose.rotation.setFromAxisAngle(_axis.set(motion.dirZ, 0, -motion.dirX), lean)
      }
      break
    }
    case 'kit': {
      // Lifts off the sheet, arcs over and turns upright, growing to full size as it lands.
      pose.pivot.copy(element.center)
      const e = easeInOutCubic(u)
      pose.offset.copy(motion.from).multiplyScalar(1 - e)
      pose.offset.y += Math.sin(e * Math.PI) * motion.arc
      pose.rotation.copy(motion.lay).slerp(_upright, easeInOutCubic(clamp01(u * 1.15)))
      pose.scale.setScalar(motion.scale + (1 - motion.scale) * easeInOutCubic(clamp01((u - 0.15) / 0.75)))
      break
    }
    case 'vortex': {
      // Whirls in the funnel until its turn, then spirals down out of it into place.
      const f = motion.funnel
      const level = motion.level
      const h = f.bottom + level * f.height + Math.sin(time * 2 + motion.phase) * 0.3
      const r = f.radius + level * f.height * f.flare
      const angle = motion.phase + time * (2.4 - level * 1.1)
      const cx = f.center.x + Math.sin(time * 0.45) * f.radius * 0.35
      const cz = f.center.z + Math.cos(time * 0.37) * f.radius * 0.35
      const e = easeInOutCubic(u)
      const left = 1 - e
      pose.pivot.copy(element.center)
      pose.offset.set(cx + Math.cos(angle) * r - element.center.x, h - element.center.y, cz + Math.sin(angle) * r - element.center.z)
        .multiplyScalar(left)
      pose.rotation.setFromAxisAngle(motion.axis, time * (1.4 + level * 1.5) * left)
      // Smaller up in the storm, full size as it lands.
      pose.scale.setScalar(0.55 + 0.45 * e)
      break
    }
  }
  // A piece seen before its turn grows in where it waits.
  if (track.showFrom !== undefined && time < track.showFrom + 0.5) {
    const k = Math.max(MIN, easeOutCubic(clamp01((time - track.showFrom) / 0.5)))
    pose.scale.multiplyScalar(k)
  }
  return pose
}

const _step = new THREE.Matrix4()

/** The world-space motion matrix for a pose. */
export function poseMatrix(pose: Pose, out: THREE.Matrix4): THREE.Matrix4 {
  out.makeTranslation(pose.offset.x + pose.pivot.x, pose.offset.y + pose.pivot.y, pose.offset.z + pose.pivot.z)
  out.multiply(_step.makeRotationFromQuaternion(pose.rotation))
  out.multiply(_step.makeScale(pose.scale.x, pose.scale.y, pose.scale.z))
  out.multiply(_step.makeTranslation(-pose.pivot.x, -pose.pivot.y, -pose.pivot.z))
  return out
}
