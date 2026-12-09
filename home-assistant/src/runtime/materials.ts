import { getMaterialPresetByRef, MATERIAL_CATEGORIES, MaterialPresetPayloadSchema, registerLibraryMaterials, type MaterialCatalogItem, type MaterialCategory } from '@pascal-app/core'
import { z } from 'zod'

const materialRow = z.object({
  id: z.string(), name: z.string(), category: z.string().nullable().optional(),
  thumbnailUrl: z.string().nullable().optional(), preset: MaterialPresetPayloadSchema,
})

/** Public scene rows use name/thumbnailUrl; the runtime catalog uses label/previewThumbnailUrl. */
export function registerReferencedLibraryMaterials(materials: readonly unknown[]): void {
  registerMissingPresets()
  if (materials.length === 0) return
  const items: MaterialCatalogItem[] = materials.map((value) => {
    const row = materialRow.parse(value)
    return {
      id: row.id, label: row.name, source: 'community', preset: row.preset,
      category: (MATERIAL_CATEGORIES as readonly string[]).includes(row.category ?? '')
        ? row.category as MaterialCategory : 'other',
      previewThumbnailUrl: row.thumbnailUrl ?? undefined,
    }
  })
  registerLibraryMaterials(items)
}

/**
 * Built-in presets the editor has and the published packages (up to 1.1.6) do not: a project
 * referencing one would draw that surface in plain grey. Each stands in only while the packages
 * lack it, as its plain colour (the editor's lawn reads as this green under its daylight).
 */
const MISSING_PRESETS: readonly { id: string; label: string; category: MaterialCategory; color: string; roughness: number }[] = [
  { id: 'preset-lawn', label: 'Lawn', category: 'other', color: '#5e8434', roughness: 0.95 },
]

function registerMissingPresets(): void {
  const missing = MISSING_PRESETS.filter((p) => !getMaterialPresetByRef(`library:${p.id}`))
  registerLibraryMaterials(missing.map((p) => ({
    id: p.id, label: p.label, source: 'community', category: p.category,
    preset: MaterialPresetPayloadSchema.parse({ maps: {}, mapProperties: { color: p.color, roughness: p.roughness, metalness: 0 } }),
  })))
}
