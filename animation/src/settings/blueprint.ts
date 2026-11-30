import { z } from 'zod/mini'
import { parseSettings } from '../pascal/settings'

/**
 * The animation viewer's settings, saved per project by its managers (listing's AGENTS.md, Viewer
 * settings): `{ v: 1, blueprint: { paper: 'blue' }, agents: { cursors: 8, color: '#ff5c7a' } }`,
 * the colour of the paper plan the Blueprint animation unfolds on each floor, and how many cursors
 * build the house in the Agents animation and in what colour (none: each its own). Every field
 * falls back on its own (an unknown paper colour is `'white'`, a count outside 2 to 20 is 5, a
 * cursor colour that is not `#rrggbb` is mixed), and extra keys from other builds survive.
 */

export const PAPER_COLORS = ['white', 'blue'] as const
export type PaperColor = (typeof PAPER_COLORS)[number]

export const DEFAULT_PAPER_COLOR: PaperColor = 'white'

export const PAPER_COLOR_LABELS: Record<PaperColor, string> = {
  white: 'White',
  blue: 'Blue',
}

const BlueprintSchema = z.looseObject({
  paper: z.catch(z.optional(z.enum(PAPER_COLORS)), undefined),
})

export const CURSORS_MIN = 2
export const CURSORS_MAX = 20
export const DEFAULT_CURSORS = 5
/** The colour "One colour" starts from. */
export const DEFAULT_CURSOR_COLOR = '#4c8dff'

const AgentsSchema = z.looseObject({
  cursors: z.catch(z.optional(z.int().check(z.gte(CURSORS_MIN), z.lte(CURSORS_MAX))), undefined),
  color: z.catch(z.optional(z.string().check(z.regex(/^#[0-9a-fA-F]{6}$/))), undefined),
})

const AnimationSettingsSchema = z.looseObject({
  v: z.literal(1),
  blueprint: z.catch(z.optional(BlueprintSchema), undefined),
  agents: z.catch(z.optional(AgentsSchema), undefined),
})

export type AnimationSettings = z.infer<typeof AnimationSettingsSchema>

export const DEFAULT_SETTINGS: AnimationSettings = { v: 1 }

export function parseAnimationSettings(data: unknown): AnimationSettings {
  return parseSettings(AnimationSettingsSchema, data, DEFAULT_SETTINGS)
}

/** The Blueprint paper's colour, white when nothing is saved. */
export function paperColorOf(settings: AnimationSettings): PaperColor {
  return settings.blueprint?.paper ?? DEFAULT_PAPER_COLOR
}

/**
 * Sets the paper colour; the default (white) clears it. A `floorplan` key an earlier build of this
 * viewer saved is dropped on the way.
 */
export function withPaperColor(settings: AnimationSettings, paper: PaperColor): AnimationSettings {
  const { blueprint, floorplan: _legacy, ...rest } = settings as AnimationSettings & { floorplan?: unknown }
  const { paper: _old, ...others } = blueprint ?? {}
  const next = paper === DEFAULT_PAPER_COLOR ? others : { ...others, paper }
  return Object.keys(next).length ? { ...rest, blueprint: next } : rest
}

/** How many cursors the Agents animation's crew has, 5 when nothing is saved. */
export function cursorsOf(settings: AnimationSettings): number {
  return settings.agents?.cursors ?? DEFAULT_CURSORS
}

/** Sets the Agents crew's size (kept within 2 to 20); the default (5) clears it. */
export function withCursors(settings: AnimationSettings, cursors: number): AnimationSettings {
  const count = Math.round(Math.min(CURSORS_MAX, Math.max(CURSORS_MIN, cursors)))
  const { agents, ...rest } = settings
  const { cursors: _old, ...others } = agents ?? {}
  const next = count === DEFAULT_CURSORS ? others : { ...others, cursors: count }
  return Object.keys(next).length ? { ...rest, agents: next } : rest
}

/** The one colour every Agents cursor shares (lower case `#rrggbb`), or null for mixed colours. */
export function cursorColorOf(settings: AnimationSettings): string | null {
  return settings.agents?.color?.toLowerCase() ?? null
}

/** Paints the whole Agents crew one colour, or with null gives each cursor its own (the default). */
export function withCursorColor(settings: AnimationSettings, color: string | null): AnimationSettings {
  const valid = color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : null
  const { agents, ...rest } = settings
  const { color: _old, ...others } = agents ?? {}
  const next = valid ? { ...others, color: valid } : others
  return Object.keys(next).length ? { ...rest, agents: next } : rest
}
