import {
  emitter,
  initSpatialGridSync,
  nodeMechanism,
  type NodeEvent,
  sceneRegistry,
  toggleMechanism,
  useScene,
} from '@pascal-app/core'
import { useViewer, Viewer } from '@pascal-app/viewer'
import { OrbitControls } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useState } from 'react'
import { Vector3 } from 'three'
import { findAncestorOfType, type SceneResponse, zoneArea, zoneContains, zoneInfo } from '../pascal'
import { prepareLiveScene, type PreparedLiveScene } from '../runtime/bootstrap'
import type { OpeningCamera as OpeningPose } from '../settings'
import { OpeningCamera, ViewReader } from './OpeningCamera'
import type { RoomHover } from './semantics'

type SceneInput = Parameters<ReturnType<typeof useScene.getState>['setScene']>
type LiveViewerProps = {
  scene: SceneResponse
  /** The credential the scene was read with: private projects' item models need it too. */
  token?: string
  levelId: string | null
  /** Colours and textures, or the plain white model. */
  colored: boolean
  /** The saved opening view; without it the runtime's default camera. */
  opening?: OpeningPose
  onError: (error: unknown) => void
  onHover: (hover: (RoomHover & { x: number; y: number }) | null) => void
  onSceneReadyChange: (ready: boolean) => void
}

const DEFAULT_TARGET: [number, number, number] = [0, 1, 0]

export function LiveViewer({
  scene, token, levelId, colored, opening, onError, onHover, onSceneReadyChange,
}: LiveViewerProps) {
  const [prepared, setPrepared] = useState<{ scene: SceneResponse; setup: PreparedLiveScene['setup'] } | null>(null)
  // A plugin that arrives after the deadline bumps this, and the graph is set again to draw it.
  const [revision, setRevision] = useState(0)
  const loaded = prepared?.scene ?? null

  // Artifact store, library materials and the scene's plugins come first: a node whose kind or
  // model is missing when the graph mounts does not draw later on its own.
  useEffect(() => {
    const controller = new AbortController()
    let runtime: PreparedLiveScene | undefined
    onSceneReadyChange(false)
    prepareLiveScene({
      projectId: scene.project.id,
      graph: scene.graph,
      libraryMaterials: scene.libraryMaterials,
      token,
      signal: controller.signal,
      onLate: () => setRevision((value) => value + 1),
    }).then((result) => {
      if (controller.signal.aborted) return result.dispose()
      runtime = result
      const viewer = useViewer.getState()
      viewer.resetSelection()
      viewer.setCameraMode('perspective')
      viewer.setLevelMode('stacked')
      viewer.setWallMode('up')
      viewer.setShowGrid(false)
      viewer.setShowMeasurements(false)
      // Rooms show as hover labels, not drawn zone fills.
      viewer.setShowZones(false)
      setPrepared({ scene, setup: result.setup })
    }).catch((error: unknown) => !controller.signal.aborted && onError(error))
    return () => {
      controller.abort()
      runtime?.dispose()
    }
  }, [scene, token, onError, onSceneReadyChange])

  useEffect(() => {
    if (!prepared) return
    // The API keeps kind-specific data loose; core migrates it when loading.
    const graph = prepared.scene.graph as unknown as { nodes: SceneInput[0]; rootNodeIds: SceneInput[1] }
    useScene.getState().setScene(graph.nodes, graph.rootNodeIds, prepared.setup)
    // Keeps items and walls seated on their slabs.
    return initSpatialGridSync()
  }, [prepared, revision])
  useEffect(() => () => useScene.getState().unloadScene(), [])

  useEffect(() => {
    useViewer.getState().setTextures(colored)
  }, [colored])

  useEffect(() => {
    if (loaded !== scene) return
    const viewer = useViewer.getState()
    const building = levelId ? findAncestorOfType(scene.graph, levelId, 'building') : null
    const selection = {
      buildingId: building?.id ?? null,
      levelId,
      zoneId: null,
      selectedIds: [],
    } as Parameters<typeof viewer.setSelection>[0]
    viewer.setSelection(selection)
    viewer.setLevelMode(levelId ? 'solo' : 'stacked')
  }, [loaded, scene, levelId])

  useEffect(() => {
    if (loaded !== scene) return
    const move = (event: NodeEvent) => {
      event.stopPropagation()
      const level = findAncestorOfType(scene.graph, event.node.id, 'level')
      let room: RoomHover | null = null
      for (const node of Object.values(scene.graph.nodes)) {
        const zone = zoneInfo(node)
        if (!zone || findAncestorOfType(scene.graph, node.id, 'level')?.id !== level?.id) continue
        const object = sceneRegistry.nodes.get(node.id)
        if (!object) continue
        const point = object.worldToLocal(new Vector3(...event.position))
        if (zoneContains(zone, point.x, point.z)) {
          room = { label: zone.name ?? 'Room', area: zoneArea(zone) }
          break
        }
      }
      const { clientX: x, clientY: y } = event.nativeEvent
      onHover(room ? { ...room, x, y } : null)
    }
    const leave = () => onHover(null)
    const click = (event: NodeEvent) => {
      event.stopPropagation()
      if (event.nativeEvent.delta > 4) return
      if (event.node.type !== 'door' && event.node.type !== 'window') return
      const mechanism = nodeMechanism(event.node)
      if (mechanism) toggleMechanism(mechanism, event.node)
    }
    emitter.on('node:move', move)
    emitter.on('node:leave', leave)
    emitter.on('node:click', click)
    return () => {
      emitter.off('node:move', move)
      emitter.off('node:leave', leave)
      emitter.off('node:click', click)
      onHover(null)
    }
  }, [loaded, scene, onHover])

  if (loaded !== scene) return null
  return (
    // Daylight and post-processing stay on (the runtime's defaults): the color look's daylight
    // draws nothing without post-processing, and color without daylight hit a WebGPU shader error
    // in the runtime's light sprites on this template's test project.
    <Viewer
      defaultRender={{ shading: 'rendered', textures: colored }}
      onRenderError={onError}
      onSceneReadyChange={onSceneReadyChange}
      renderContext="viewer"
      sceneReadyKey={`${scene.project.id}:${scene.revision.version}`}
      selectionManager="custom"
    >
      <OrbitControls makeDefault target={opening?.target ?? DEFAULT_TARGET} />
      {opening ? <OpeningCamera pose={opening} /> : null}
      <ViewReader />
      <ListingCutaway scene={scene} levelId={levelId} />
    </Viewer>
  )
}

function ListingCutaway({ scene, levelId }: Pick<LiveViewerProps, 'scene' | 'levelId'>) {
  const shells = useMemo(() => Object.values(scene.graph.nodes).filter((node) =>
    node.type === 'ceiling' || node.type === 'roof' || node.type === 'roof-segment'), [scene.graph])
  // Match the baked floor control's dollhouse view, including nodes that mount lazily.
  useFrame(() => {
    for (const node of shells) {
      const object = sceneRegistry.nodes.get(node.id)
      if (object) object.visible = node.visible !== false && levelId === null
    }
  })
  return null
}
