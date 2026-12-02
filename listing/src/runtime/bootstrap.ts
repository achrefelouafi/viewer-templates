import {
  acquireSceneReadOnlyLease, configureArtifactStore, getArtifactStore, loadPlugin, nodeRegistry, registerNode,
  type AnyNodeDefinition,
} from '@pascal-app/core'
import { renderPlugin } from '@pascal-app/nodes/render'
import { configureViewer } from '@pascal-app/viewer'
import { PASCAL_ASSETS_URL, PASCAL_BASE_URL } from '../config'
import type { SceneGraph } from '../pascal/contract'
import { createProjectArtifactStore } from './artifacts'
import { registerReferencedLibraryMaterials } from './materials'
import { createPluginLoader, loadScenePluginsBounded } from './plugin-loader'
import { neededPlugins, publishedSceneSetup, warnUnknownKinds, renderSources } from './plugins'

let bootstrapped = false

/** Built-in node kinds and asset hosts, once per page. */
function bootstrapRuntime(): void {
  if (bootstrapped) return
  bootstrapped = true
  configureViewer({ assetsBaseUrl: PASCAL_ASSETS_URL })
  for (const definition of renderPlugin.nodes ?? []) {
    if (!nodeRegistry.has(definition.kind)) registerNode(definition as AnyNodeDefinition)
  }
}

// Only the allowlisted packages in plugins.ts: a scene never names code to run.
const loader = createPluginLoader(renderSources, loadPlugin)

export type PrepareLiveSceneOptions = {
  projectId: string
  graph: SceneGraph
  libraryMaterials?: readonly unknown[]
  token?: string
  signal?: AbortSignal
  /** A plugin arrived after the deadline: set the scene again so its nodes draw. */
  onLate?: () => void
  pluginTimeoutMs?: number
}

export type PreparedLiveScene = {
  setup: ReturnType<typeof publishedSceneSetup>
  /** Kinds no loaded plugin draws, by node count; they are skipped. */
  unknownKinds: Record<string, number>
  dispose: () => void
}

/**
 * Everything a live scene needs before `setScene`: the read-only lease, the scene's library
 * materials, an artifact store for `artifact://` items (furniture, solar panels and other
 * generated models), and the plugins whose kinds the scene uses. Dispose after unmounting.
 */
export async function prepareLiveScene({
  projectId, graph, libraryMaterials = [], token, signal, onLate = () => {}, pluginTimeoutMs = 20_000,
}: PrepareLiveSceneOptions): Promise<PreparedLiveScene> {
  signal?.throwIfAborted()
  bootstrapRuntime()
  const release = acquireSceneReadOnlyLease()
  let artifacts: Awaited<ReturnType<typeof createProjectArtifactStore>> | undefined
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (artifacts && getArtifactStore() === artifacts.store) configureArtifactStore(null)
    artifacts?.dispose()
    release()
  }
  try {
    registerReferencedLibraryMaterials(libraryMaterials)
    artifacts = await createProjectArtifactStore({ baseUrl: PASCAL_BASE_URL, projectId, graph, token, signal })
    signal?.throwIfAborted()
    configureArtifactStore(artifacts.store)
    await loadScenePluginsBounded(neededPlugins(graph), loader.loadPackages, pluginTimeoutMs, () => {
      if (!disposed && !signal?.aborted) onLate()
    })
    signal?.throwIfAborted()
    return { setup: publishedSceneSetup(graph), unknownKinds: warnUnknownKinds(graph), dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
