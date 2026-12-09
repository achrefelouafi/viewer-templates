import { SceneAtmosphere, type SceneAtmosphereSource, useSceneAtmosphere } from '@pascal-app/viewer'
import { useEffect, useMemo, useState } from 'react'
import * as THREE from 'three'
import { reference, uniform, vec3 } from 'three/tsl'

/** Marks this atmosphere, so it never wraps itself. */
const OURS = Symbol('black-sky')

/**
 * Pascal's daylight, lit exactly as the editor's viewer lights it (sun or moon for the site and the
 * time of day, the sky's light on every surface, white balance, exposure, the rooms' lamp and window
 * light, bloom and grade), behind the home's own backdrop: the near-black of the dark plan or the
 * paper of the light one, in place of the visible sky and the haze far off.
 *
 * Mounted inside `<Viewer>` after Pascal's daylight: Pascal lets the last atmosphere mounted own the
 * scene, and this one hands every value on from Pascal's own (it keeps mutating them as the sun
 * moves), swapping only what is seen of the sky.
 */
export function BlackSky() {
  const current = useSceneAtmosphere()
  // Pascal's daylight: the atmosphere before this one took over (never this one, once it has)
  const [daylight, setDaylight] = useState<SceneAtmosphereSource | null>(null)
  useEffect(() => {
    if (current && !(current as { [OURS]?: true })[OURS]) setDaylight(current)
  }, [current])

  const dark = useDark()
  const backdrop = useMemo(() => uniform(new THREE.Color()), [])
  useEffect(() => {
    // the backdrop's display colour, as linear light the daylight's exposure then brings back to it
    backdrop.value.set(dark ? '#08090a' : '#f2f1ec')
  }, [dark, backdrop])

  const source = useMemo(() => {
    if (!daylight) return null
    const seen = (): ReturnType<SceneAtmosphereSource['skyRadiance']> =>
      vec3(backdrop as never).div(reference('exposure', 'float', daylight as never).max(1e-4)) as never
    const proxy = new Proxy(daylight, {
      get(target, key, receiver) {
        if (key === OURS) return true
        if (key === 'skyRadiance' || key === 'fogRadiance') return seen
        return Reflect.get(target, key, receiver)
      },
    })
    return proxy
  }, [daylight, backdrop])

  return source ? <SceneAtmosphere source={source} /> : null
}

/** The theme as it stands, following the switch (`<html class="dark">`). */
function useDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => setDark(root.classList.contains('dark')))
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return dark
}
