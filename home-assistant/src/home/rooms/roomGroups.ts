import { ClimateEntityFeature, supportsFeature } from '../controls/climate'
import { domainOf, isOn, nameOf, TOGGLE_DOMAINS, type HassEntities, type HassEntity } from '../entities'

/* Groups every Home Assistant entity by its area for the Rooms control centre: strips noise
   domains, orders devices by how often you reach for them (lights first, sensors last), and
   collects unassigned entities into a final "Other" group. Pure functions, no React. */

export const OTHER_AREA = 'Other'

/** Home-wide or background domains that do not belong on a room card. */
export const EXCLUDED_DOMAINS: ReadonlySet<string> = new Set([
  'update',
  'automation',
  'script',
  'scene',
  'zone',
  'person',
  'sun',
  'device_tracker',
  'event',
  'conversation',
  'tts',
  'stt',
  'wake_word',
  'ai_task',
  'todo',
])

/** Action buttons are only kept when Home Assistant assigns them to a room area. */
export const AREA_ONLY_DOMAINS: ReadonlySet<string> = new Set(['button', 'input_button'])

export type RoomCategory = 'all' | 'lights' | 'climate' | 'media' | 'covers' | 'security' | 'sensors'

export type RoomCategoryDef = {
  id: RoomCategory
  label: string
  domains?: ReadonlySet<string>
}

export const ROOM_CATEGORIES: readonly RoomCategoryDef[] = [
  { id: 'all', label: 'All' },
  { id: 'lights', label: 'Lights', domains: new Set(['light']) },
  { id: 'climate', label: 'Climate', domains: new Set(['climate', 'fan', 'humidifier', 'water_heater']) },
  { id: 'media', label: 'Media', domains: new Set(['media_player', 'remote', 'assist_satellite']) },
  { id: 'covers', label: 'Covers', domains: new Set(['cover', 'valve']) },
  { id: 'security', label: 'Security', domains: new Set(['lock', 'alarm_control_panel', 'siren', 'camera']) },
  { id: 'sensors', label: 'Sensors', domains: new Set(['sensor', 'binary_sensor']) },
]

const CATEGORY_DOMAINS = new Map<RoomCategory, ReadonlySet<string>>(
  ROOM_CATEGORIES.flatMap((c) => (c.domains ? [[c.id, c.domains]] : [])),
)

const DOMAIN_PRIORITY: Readonly<Record<string, number>> = {
  light: 0,
  switch: 1,
  input_boolean: 1,
  fan: 1,
  climate: 2,
  humidifier: 2,
  water_heater: 2,
  cover: 3,
  valve: 3,
  lock: 4,
  alarm_control_panel: 4,
  siren: 4,
  camera: 4,
  media_player: 5,
  remote: 5,
  assist_satellite: 5,
  vacuum: 6,
  lawn_mower: 6,
  binary_sensor: 8,
  sensor: 9,
}

const DEFAULT_PRIORITY = 7

export type RoomGroupOpts = {
  query?: string
  category?: RoomCategory
  includeUnavailable?: boolean
}

export type RoomClimate = {
  temperature?: HassEntity
  humidity?: HassEntity
}

export type RoomGroup = {
  area: string
  entities: HassEntity[]
  onCount: number
  toggleableCount: number
  /** Toggleable entities currently on, in display order, for the card's status dots. */
  activeEntities: HassEntity[]
  /** Headline temperature/humidity sensors for this room, read before domain filtering. */
  climate: RoomClimate
  isOther: boolean
}

/** Whether an entity can be switched on/off inline, matching HomePanel's toggle rule. */
export function isToggleable(e: HassEntity): boolean {
  const d = domainOf(e.entity_id)
  if (d === 'climate') {
    return (
      supportsFeature(e, ClimateEntityFeature.TURN_ON) ||
      supportsFeature(e, ClimateEntityFeature.TURN_OFF)
    )
  }
  if (d === 'input_boolean') return true
  return TOGGLE_DOMAINS.includes(d)
}

/** Domains the room's "All off" sweep turns off. Security (cameras, sirens), remotes and
    climate stay untouched so a quick sweep never shuts down monitoring or heating/cooling. */
export const ROOM_OFF_DOMAINS: ReadonlySet<string> = new Set([
  'light',
  'switch',
  'fan',
  'input_boolean',
  'media_player',
])

/** Whether an entity is on and eligible for the room's "All off" action. */
export function canTurnOff(e: HassEntity): boolean {
  return isOn(e) && ROOM_OFF_DOMAINS.has(domainOf(e.entity_id))
}

/** Whether an entity renders in the card's compact two-column sensor grid. */
export function isSensorEntity(e: HassEntity): boolean {
  const d = domainOf(e.entity_id)
  return d === 'sensor' || d === 'binary_sensor'
}

function isNumericSensor(e: HassEntity, deviceClass: string): boolean {
  if (domainOf(e.entity_id) !== 'sensor') return false
  if (e.attributes.device_class !== deviceClass) return false
  return e.state.trim() !== '' && Number.isFinite(Number(e.state))
}

function roomClimateOf(list: HassEntity[]): RoomClimate {
  const pick = (dc: string) =>
    list
      .filter((e) => isNumericSensor(e, dc))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))[0]
  const temperature = pick('temperature')
  const humidity = pick('humidity')
  return {
    ...(temperature ? { temperature } : {}),
    ...(humidity ? { humidity } : {}),
  }
}

function isEligible(e: HassEntity, area: string, includeUnavailable: boolean): boolean {
  if (e.attributes.restored) return false
  if (!includeUnavailable && e.state === 'unavailable') return false
  const d = domainOf(e.entity_id)
  if (EXCLUDED_DOMAINS.has(d)) return false
  if (AREA_ONLY_DOMAINS.has(d) && !area) return false
  return true
}

function compareEntities(a: HassEntity, b: HassEntity): number {
  const pa = DOMAIN_PRIORITY[domainOf(a.entity_id)] ?? DEFAULT_PRIORITY
  const pb = DOMAIN_PRIORITY[domainOf(b.entity_id)] ?? DEFAULT_PRIORITY
  return pa - pb || nameOf(a).localeCompare(nameOf(b))
}

/** Category chips that have at least one eligible entity, always starting with "All". */
export function availableCategories(
  entities: HassEntities,
  areaOf: Record<string, string>,
  opts: { includeUnavailable?: boolean } = {},
): { id: RoomCategory; label: string }[] {
  const includeUnavailable = opts.includeUnavailable ?? false
  const domains = new Set<string>()
  for (const e of Object.values(entities)) {
    const area = areaOf[e.entity_id]?.trim() ?? ''
    if (!isEligible(e, area, includeUnavailable)) continue
    domains.add(domainOf(e.entity_id))
  }
  if (domains.size === 0) return []
  return ROOM_CATEGORIES
    .filter((c) => !c.domains || [...c.domains].some((d) => domains.has(d)))
    .map(({ id, label }) => ({ id, label }))
}

/** Groups Home Assistant entities into alphabetically ordered rooms, with unassigned entities last. */
export function groupByRoom(
  entities: HassEntities,
  areaOf: Record<string, string>,
  opts: RoomGroupOpts = {},
): RoomGroup[] {
  const includeUnavailable = opts.includeUnavailable ?? false
  const query = opts.query?.trim().toLowerCase() ?? ''
  const categoryDomains = opts.category && opts.category !== 'all' ? CATEGORY_DOMAINS.get(opts.category) : undefined

  const namedBuckets = new Map<string, HassEntity[]>()
  const otherBucket: HassEntity[] = []

  for (const e of Object.values(entities)) {
    const area = areaOf[e.entity_id]?.trim() ?? ''
    if (!isEligible(e, area, includeUnavailable)) continue
    if (area) {
      let bucket = namedBuckets.get(area)
      if (!bucket) {
        bucket = []
        namedBuckets.set(area, bucket)
      }
      bucket.push(e)
    } else {
      otherBucket.push(e)
    }
  }

  const buildGroup = (area: string, allInArea: HassEntity[], isOther: boolean): RoomGroup | null => {
    const byCategory = categoryDomains
      ? allInArea.filter((e) => categoryDomains.has(domainOf(e.entity_id)))
      : allInArea
    if (byCategory.length === 0) return null

    const areaMatches = query !== '' && area.toLowerCase().includes(query)
    const filtered =
      query === '' || areaMatches
        ? byCategory
        : byCategory.filter(
            (e) =>
              nameOf(e).toLowerCase().includes(query) ||
              e.entity_id.toLowerCase().includes(query),
          )
    if (filtered.length === 0) return null

    const sorted = [...filtered].sort(compareEntities)
    const toggleable = sorted.filter(isToggleable)
    const activeEntities = toggleable.filter(isOn)

    return {
      area,
      entities: sorted,
      onCount: activeEntities.length,
      toggleableCount: toggleable.length,
      activeEntities,
      climate: isOther ? {} : roomClimateOf(allInArea),
      isOther,
    }
  }

  const groups: RoomGroup[] = []
  const sortedAreas = [...namedBuckets.keys()].sort((a, b) => a.localeCompare(b))
  for (const area of sortedAreas) {
    const group = buildGroup(area, namedBuckets.get(area)!, false)
    if (group) groups.push(group)
  }

  if (otherBucket.length > 0) {
    const otherGroup = buildGroup(OTHER_AREA, otherBucket, true)
    if (otherGroup) groups.push(otherGroup)
  }

  return groups
}
