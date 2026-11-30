import { type AnyNode, initSpatialGridSync, sceneRegistry, useScene } from '@pascal-app/core'
import {
  buildGlbInteractiveItems,
  buildGlbReferenceNodes,
  buildGlbReplaceNodes,
  DroneController,
  GlbScene,
  type GlbWalkthrough,
  GlbWalkthroughController,
  InteractiveSystem,
  LiveWalkthroughController,
  SceneEnvironment,
  useViewer,
  Viewer,
} from '@pascal-app/viewer'
import { initInteractionSounds, useViewerUiSounds } from '@pascal-app/viewer/sfx'
import {
  DroneHud,
  type FloorplanPreviewScene,
  parseOpeningCamera,
  SceneLoader,
  savedSceneCamera,
  useFirstPersonHud,
  useViewerFloorDisplay,
  ViewerCameraControls,
  ViewerOpeningCamera,
  type ViewerSource,
  ViewerStage,
  type ViewerStageMode,
  WalkthroughHud,
} from '@pascal-app/viewer/ui'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Object3D } from 'three'
import { PASCAL_BASE_URL, viewerFlagsFromLocation } from '../config'
import type { SceneResponse } from '../pascal'
import { SettingsPanel, useViewerSettings } from '../pascal-react'
import { AnimationCaption } from '../animation/AnimationCaption'
import { CodeChat, useCodeSplit } from '../animation/CodeChat'
import { LookCurtain } from '../animation/LookCurtain'
import { useRendering } from '../animation/render'
import { BuildAnimator, useNoirActive } from '../animation/BuildAnimator'
import { setPaperColor } from '../animation/paper'
import { useAnimationStore } from '../animation/store'
import { HudShell } from '../hud/HudShell'
import { pluginInstallStateOf, publishedSceneSetup } from '../runtime/plugins'
import { AgentsSettings } from '../settings/AgentsSettings'
import { cursorColorOf, cursorsOf, DEFAULT_SETTINGS, paperColorOf, parseAnimationSettings } from '../settings/blueprint'
import { BlueprintSettings } from '../settings/BlueprintSettings'
import { ErrorBoundary, SceneCrashFallback } from './ErrorBoundary'

/**
 * Pascal's hosted viewer (editor.pascal.app/viewer/<id>), assembled from the public packages.
 * The tree below follows the hosted assembly; keep the two shaped alike so they can be diffed.
 *
 * Two sources, as on the hosted viewer: with a ready bake, the GLB draws the building while
 * interactive items, scans/guides and `bake: 'replace'` plugin kinds are rebuilt live from the
 * published graph; without one, the whole graph is rebuilt live.
 *
 * Unlike the hosted viewer it is only an animation viewer: nothing in the 3D scene reacts to the
 * pointer. No selection manager is mounted (the live scene's `ViewerSelectionManager`, the bake's
 * `onPick`), and no room highlights or callouts (`ViewerRooms`) and no hover pill
 * (`ViewerHoverLabel`) are drawn.
 */
type SceneGraphInput = Parameters<typeof buildGlbInteractiveItems>[0]
type SetSceneArgs = Parameters<ReturnType<typeof useScene.getState>['setScene']>

const THREE_D_ONLY_STAGE_MODES = ['3d'] as const
const NO_OBJECTS: ReadonlyMap<string, Object3D> = new Map()

function GlbWalkthroughHudBridge({ state }: { state: NonNullable<GlbWalkthrough> }) {
  const suspended = useViewer((s) => s.walkthroughSuspended)
  return (
    <WalkthroughHud
      floorLabel={state.floorLabel}
      interact={state.door
        ? { label: state.door.label, verb: state.door.verb ?? (state.door.isOpen ? 'close' : 'open') }
        : null}
      onExit={() => useViewer.getState().setWalkthroughMode(false)}
      suspended={suspended}
      zoneLabel={state.zoneLabel}
    />
  )
}

function ViewerDroneHud() {
  const suspended = useViewer((state) => state.walkthroughSuspended)
  return <DroneHud onExit={() => useViewer.getState().setWalkthroughMode(false)} suspended={suspended} />
}

function ParametricWalkthroughHud() {
  const floorLabel = useFirstPersonHud((state) => state.floorLabel)
  const zoneLabel = useFirstPersonHud((state) => state.zoneLabel)
  const interact = useFirstPersonHud((state) => state.interact)
  const suspended = useViewer((state) => state.walkthroughSuspended)
  return (
    <WalkthroughHud
      floorLabel={floorLabel}
      interact={interact}
      onExit={() => useViewer.getState().setWalkthroughMode(false)}
      suspended={suspended}
      zoneLabel={zoneLabel}
    />
  )
}

/**
 * Reports readiness from inside the GLB's Suspense boundary: siblings of `GlbScene` in one
 * `<Suspense>` commit only once the GLB and its textures resolved, so mounting means it's drawn.
 */
function GlbReadySignal({ onReady }: { onReady: () => void }) {
  useEffect(() => onReady(), [onReady])
  return null
}

export function ProjectViewer({ scene, glbUrl, runtimeRevision, token }: {
  scene: SceneResponse
  /** The credential the scene was read with: a configure one saves viewer settings. */
  token?: string
  /** Blob URL of the downloaded bake, or null to rebuild the graph live. */
  glbUrl: string | null
  /** Bumped when a plugin arrives after the loading deadline: rebuild what it draws. */
  runtimeRevision: number
}) {
  const flags = useMemo(() => viewerFlagsFromLocation(), [])
  const { project, revision } = scene
  const sceneIdentity = `${project.id}:${revision.modelId}:${revision.version}`
  const projectName = project.name
  // A scene saved before install state existed keeps every plugin enabled.
  const graph = useMemo(() => ({
    ...scene.graph, installedPlugins: pluginInstallStateOf(scene.graph).installedPlugins,
  }) as unknown as NonNullable<SceneGraphInput>, [scene.graph])
  const floorplanScene = useMemo<FloorplanPreviewScene>(() => ({
    nodes: graph.nodes as Record<string, AnyNode>,
    installedPlugins: graph.installedPlugins as string[],
  }), [graph])

  const [loading, setLoading] = useState(true)
  // The Blueprint build's Noir look: no daylight sky, so its background and grey glow show.
  const noirLook = useNoirActive()
  // A video render steps the frames itself: Pascal's own frame loop pauses meanwhile.
  const rendering = useRendering()
  const [presentedScene, setPresentedScene] = useState(false)
  const [sceneReady, setSceneReady] = useState(false)
  const [glbReady, setGlbReady] = useState(false)
  const [glbObjects, setGlbObjects] = useState<ReadonlyMap<string, Object3D>>(NO_OBJECTS)
  const [glbWalk, setGlbWalk] = useState<GlbWalkthrough>(null)
  // The bake keeps interactive items, scans/guides and `bake: 'replace'` kinds live.
  const glbInteractive = useMemo(() => (glbUrl ? buildGlbInteractiveItems(graph) : []), [glbUrl, graph])
  // The public read already removed scans and guides the owner keeps private.
  const glbReference = useMemo(() => (glbUrl ? buildGlbReferenceNodes(graph, { scans: true, guides: true }) : []), [glbUrl, graph])
  const glbReplace = useMemo(() => (glbUrl ? buildGlbReplaceNodes(graph) : []), [glbUrl, graph, runtimeRevision])
  // Doors, windows and switches operated from the selection callout make their sound,
  // and pointing, selecting and deselecting tick.
  useEffect(() => initInteractionSounds(), [])
  useViewerUiSounds()
  const bakedPresentation = useMemo(
    () => Object.values(floorplanScene.nodes).find((node) => node.type === 'site')?.presentation ?? null,
    [floorplanScene],
  )
  const [floorplanLevelId, setFloorplanLevelId] = useState<string | null>(null)
  const [stageMode, setStageMode] = useState<ViewerStageMode>('3d')
  const handleStageModeChange = useCallback((mode: ViewerStageMode) => {
    if (mode !== '3d') useViewer.getState().setWalkthroughMode(false)
    setStageMode(mode)
  }, [])
  const hasFloorplan = useMemo(
    () => Object.values(floorplanScene.nodes).some((node) => node.type === 'level'),
    [floorplanScene],
  )
  // Viewer settings: the saved Blueprint paper colour, or a manager's live draft in Customize mode.
  const settings = useViewerSettings({
    settings: scene.settings,
    token,
    baseUrl: PASCAL_BASE_URL,
    projectId: project.id,
    parse: parseAnimationSettings,
    defaults: DEFAULT_SETTINGS,
  })
  const paperColor = paperColorOf(settings.value)
  // Set while rendering, so the precompiler and the animator below print the paper in it.
  setPaperColor(paperColor)
  // A sheet is printed when a Blueprint run starts: a change replays a run under way, so a manager
  // sees the new paper at once.
  const firstPaperColor = useRef(paperColor)
  useEffect(() => {
    if (paperColor === firstPaperColor.current) return
    firstPaperColor.current = paperColor
    const animation = useAnimationStore.getState()
    if (animation.template === 'blueprint' && animation.status !== 'idle') animation.replay()
  }, [paperColor])
  // The Agents crew's size and colour: the saved ones, or a manager's draft. Visitors can't change
  // them. A change replays an Agents run under way, once the Customize control has come to rest.
  const cursors = cursorsOf(settings.value)
  const cursorColor = cursorColorOf(settings.value)
  useEffect(() => {
    const animation = useAnimationStore.getState()
    if (animation.agents === cursors && animation.agentColor === cursorColor) return
    animation.setAgents(cursors, cursorColor)
    const timer = window.setTimeout(() => {
      const now = useAnimationStore.getState()
      if (now.template === 'agents' && now.status !== 'idle') now.replay()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [cursors, cursorColor])
  const openingCamera = useMemo(() => {
    const parsed = parseOpeningCamera(flags.camera)
    return parsed === 'saved' ? savedSceneCamera(floorplanScene.nodes) : parsed
  }, [flags.camera, floorplanScene])
  const [openingCameraApplied, setOpeningCameraApplied] = useState(false)
  const markOpeningCameraApplied = useCallback(() => setOpeningCameraApplied(true), [])
  const walkthroughMode = useViewer((s) => s.walkthroughMode)
  // The drone flies any scene with one controller; walking needs the scene's own colliders.
  const droneActive = useViewer((s) => s.walkthroughMode && s.walkthroughMovement === 'drone')
  const walkingOnFoot = walkthroughMode && !droneActive
  const parametricWalkthroughActive = walkingOnFoot && !glbUrl
  useViewerFloorDisplay()

  useEffect(() => {
    document.title = projectName || 'Pascal viewer'
    const viewer = useViewer.getState()
    viewer.setProjectId(project.id)
    // Start clean: a walkthrough left on unmounts the camera controls, so a `?camera=`
    // pose would never land and the loader would wait forever.
    viewer.resetSelection()
    viewer.setWalkthroughMode(false)
    viewer.setFocusedUnit(null)
    viewer.setHoveredId(null)
    viewer.setShowScans(true)
    viewer.setShowGuides(true)
    // The house always shows as built: floors stacked, walls up. Pascal saves both in
    // `localStorage` (shared by every viewer on this origin) and this template has no control
    // for either, so an exploded or cutaway choice from another viewer would otherwise stick.
    viewer.setLevelMode('stacked')
    viewer.setWallMode('up')
    return () => useViewer.getState().setProjectId(null)
  }, [project.id, projectName])

  // Plugins are already registered (`useProjectScene` waits for them), so the live graph can
  // mount now; a late plugin bumps `runtimeRevision` and the graph mounts again to draw it.
  useEffect(() => {
    if (glbUrl) {
      setLoading(false)
      return
    }
    useScene.getState().setScene(graph.nodes as SetSceneArgs[0], graph.rootNodeIds as SetSceneArgs[1],
      publishedSceneSetup(graph))
    const stopGrid = initSpatialGridSync()
    setLoading(false)
    return stopGrid
  }, [glbUrl, graph, runtimeRevision])
  useEffect(() => () => useScene.getState().unloadScene(), [])

  const onSceneReady = useCallback((ready: boolean) => {
    setSceneReady(ready)
    if (ready) setPresentedScene(true)
  }, [])
  const markGlbReady = useCallback(() => setGlbReady(true), [])
  const sceneNodes = useScene((state) => state.nodes)
  // One navigation and one set of selection rules on both paths: the bake answers with its
  // pascalIds over the published graph, the live scene with the scene store's nodes.
  const viewerSource = useMemo<ViewerSource>(
    () => glbUrl
      ? { nodes: floorplanScene.nodes, objectFor: (id) => glbObjects.get(id) }
      : { nodes: sceneNodes, objectFor: (id) => sceneRegistry.nodes.get(id) },
    [glbUrl, floorplanScene, glbObjects, sceneNodes],
  )

  const embedReady = flags.embed && !loading && (glbUrl ? glbReady : sceneReady) &&
    (openingCamera === null || openingCameraApplied)
  useEffect(() => {
    if (!embedReady || window.parent === window) return
    // The page framing an embed is an origin the viewer cannot name, so the target is '*';
    // the message holds nothing the embedding page did not already put in the URL.
    window.parent.postMessage({ type: 'pascal:viewer-ready', projectId: project.id }, '*')
  }, [embedReady, project.id])

  const waitingFor3D = glbUrl ? !glbReady : !sceneReady
  // A `?camera=` pose lands a frame after the scene is ready: the loader waits for it, so a
  // visible frame never shows the default view, then jumps.
  const waitingForOpeningCamera = openingCamera !== null && !openingCameraApplied
  const showSceneLoader =
    loading || (!presentedScene && stageMode !== '2d' && (waitingFor3D || waitingForOpeningCamera))
  const hideHeader = flags.hideHeader
  // Customize steps aside while loading, while rendering an MP4, or during walkthrough mode.
  const showCustomize = !showSceneLoader && !rendering && !walkthroughMode
  // Code build splits the screen while it plays: its conversation on one side, the 3D view on the
  // other, and the rest of the interface out of sight (still mounted, so it comes back as it was).
  const codeSplit = useCodeSplit() && !showSceneLoader && !rendering
  // When it opens or closes, the camera frames the build again for the stage's new size (never on
  // the first render, which would move the opening view).
  const lastCodeSplit = useRef(codeSplit)
  useEffect(() => {
    if (lastCodeSplit.current === codeSplit) return
    lastCodeSplit.current = codeSplit
    // Two frames: the stage has its new size, and the canvas and camera have followed it.
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (useAnimationStore.getState().cinematic) useAnimationStore.setState((s) => ({ framingId: s.framingId + 1 }))
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [codeSplit])

  return (
    <main className="relative h-screen w-full" data-blueprint-paper={paperColor} data-code-split={codeSplit || undefined}
      data-scene-ready={!showSceneLoader} data-source={glbUrl ? 'baked' : 'live'}
      data-state={showSceneLoader ? 'loading' : 'ready'}>
      {showSceneLoader && <SceneLoader className="bg-background" fullScreen />}

      {!loading && (
        <>
          {codeSplit && <CodeChat projectName={projectName ?? ''} />}
          {/* Custom Light & Airy HUD built over Pascal's stores and selection helpers. */}
          <div style={{ display: codeSplit ? 'none' : 'contents' }}>
          <HudShell
            embed={flags.embed}
            glbActive={!!glbUrl}
            glbHasGuides={glbReference.some((n) => n.type === 'guide')}
            glbHasScans={glbReference.some((n) => n.type === 'scan')}
            hasFloorplan={hasFloorplan}
            hideBottomBar={flags.hideBottomBar}
            hideHeader={hideHeader}
            onStageModeChange={handleStageModeChange}
            ownerName={flags.embed ? null : project.owner?.displayName ?? null}
            projectName={projectName}
            ready={!showSceneLoader}
            source={viewerSource}
            stageMode={stageMode}
          />
          {stageMode !== '2d' && <AnimationCaption />}
          </div>

          <ViewerStage
            className={codeSplit ? 'code-split-stage absolute' : 'absolute inset-0'}
            levelId={floorplanLevelId}
            mode={stageMode}
            modes={hasFloorplan ? undefined : THREE_D_ONLY_STAGE_MODES}
            onLevelChange={setFloorplanLevelId}
            onModeChange={handleStageModeChange}
            scene={floorplanScene}
            showCompass={hasFloorplan && !codeSplit}
            showLevelSelector={hasFloorplan && !codeSplit}
            showSwitcher={false}
          >
            <ErrorBoundary fallback={<SceneCrashFallback projectName={projectName} />} key={sceneIdentity}>
              <Viewer
                daylight={!noirLook}
                defaultRender={{ shading: 'rendered' }}
                onSceneReadyChange={onSceneReady}
                presentation={glbUrl ? bakedPresentation : undefined}
                renderContext="viewer"
                renderPaused={rendering}
                sceneReadyKey={sceneIdentity}
                // "custom" with none mounted: no hover or selection in the 3D scene.
                selectionManager="custom"
                useBvh={false}
              >
                <SceneEnvironment />
                <ViewerCameraControls glbActive={!!glbUrl} holdOpening={openingCamera !== null} />
                {openingCamera && (
                  <ViewerOpeningCamera
                    onApplied={markOpeningCameraApplied}
                    pose={openingCamera}
                    ready={glbUrl ? glbReady : sceneReady}
                  />
                )}
                <InteractiveSystem />
                <BuildAnimator ready={!showSceneLoader && stageMode !== '2d'} source={viewerSource} />
                {glbUrl && (
                  <Suspense fallback={null}>
                    <GlbReadySignal onReady={markGlbReady} />
                    <GlbScene
                      interactiveItems={glbInteractive}
                      key={runtimeRevision}
                      onObjectsChange={setGlbObjects}
                      onWalkthroughChange={setGlbWalk}
                      referenceNodes={glbReference}
                      replaceNodes={glbReplace}
                      sceneNodes={floorplanScene.nodes}
                      url={glbUrl}
                    />
                  </Suspense>
                )}
                {glbUrl && walkingOnFoot && (
                  <Suspense fallback={null}>
                    <GlbWalkthroughController url={glbUrl} />
                  </Suspense>
                )}
                {parametricWalkthroughActive && <LiveWalkthroughController />}
                {droneActive && <DroneController />}
              </Viewer>
              {glbUrl && walkingOnFoot && glbWalk && <GlbWalkthroughHudBridge state={glbWalk} />}
              {parametricWalkthroughActive && <ParametricWalkthroughHud />}
              {droneActive && <ViewerDroneHud />}
            </ErrorBoundary>
            {/* Covers the stage while a template's look switches in or out. */}
            <LookCurtain />
          </ViewerStage>

          {showCustomize && !codeSplit && (
            <SettingsPanel
              description={`How visitors see ${projectName?.trim() || 'this project'} in this viewer.`}
              settings={settings}
            >
              <BlueprintSettings settings={settings} />
              <AgentsSettings settings={settings} />
            </SettingsPanel>
          )}
        </>
      )}
    </main>
  )
}
