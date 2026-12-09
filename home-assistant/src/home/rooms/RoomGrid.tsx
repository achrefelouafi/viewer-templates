import { Button } from '@pascal-app/viewer/ui'
import { Bug, ChevronDown, MapPin, Search, X } from 'lucide-react'
import { type CSSProperties, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { EntityDetails } from '../controls/EntityDetails'
import { EasyAccessSettings } from './EasyAccessSettings'
import { HomeClock } from './HomeClock'
import { AirCard } from './AirCard'
import { SeasonCard } from './SeasonCard' // TRIAL: season
import { WeatherCard } from './WeatherCard'
import { setDebug, useWeatherPreview } from '../sky/WeatherPreview'
import { stateActive, stateColorCss } from '../controls/stateColors'
import {
  domainOf,
  fieldColor,
  fieldOf,
  isOn,
  lightColor,
  nameOf,
  statusOf,
  type Area,
  type FieldKind,
  type HassEntities,
  type HassEntity,
} from '../entities'
import { type EntityFormatters, useEntityFormatters } from '../hass/names'
import {
  Controls,
  HIDE_HEADER_SWITCH,
  Icon,
  lit,
  Switch,
  useHistory,
  type Call,
} from '../HomePanel'
import type { AreaPairing } from '../link/match'
import {
  availableCategories,
  canTurnOff,
  groupByRoom,
  isSensorEntity,
  isToggleable,
  OTHER_AREA,
  type RoomCategory,
  type RoomGroup,
} from './roomGroups'

/* Floating Rooms control centre window: one secondary card per Home Assistant area in a CSS
   masonry layout, inline toggles, and an inner side sheet hosting the same controls as the device card. */

const MAX_HEADER_DOTS = 8

export type RoomGridProps = {
  entities: HassEntities
  areaOf: Record<string, string>
  call: Call
  /** Home Assistant area → Pascal plan room pairings, for the "Show on plan" button. */
  areaPairings?: AreaPairing[]
  areas?: Area[]
  layer?: FieldKind | null
  onLayer?: (k: FieldKind | null) => void
  /** Picks a room on the 3D plan; the grid closes right after. */
  onShowRoom?: (roomId: string) => void
  onClose: () => void
}

function toggleEntity(call: Call, e: HassEntity) {
  const d = domainOf(e.entity_id)
  if (d === 'climate') return call('climate', isOn(e) ? 'turn_off' : 'turn_on', { entity_id: e.entity_id })
  return call(d, 'toggle', { entity_id: e.entity_id })
}

function turnOffRoom(call: Call, entities: HassEntity[]) {
  for (const e of entities) {
    if (!canTurnOff(e)) continue
    void call(domainOf(e.entity_id), 'turn_off', { entity_id: e.entity_id })
  }
}

/** Dark or white ink over a light's own RGB colour, so the icon stays legible in both themes. */
function contrastInk(rgb: string): string {
  const m = rgb.match(/\d+/g)
  if (!m || m.length < 3) return '#18181b'
  const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2])
  return lum > 155 ? '#18181b' : '#ffffff'
}

function activeDotColor(e: HassEntity): string {
  return domainOf(e.entity_id) === 'light' ? lightColor(e) : stateColorCss(e)
}

function sensorReading(e: HassEntity, formatters: EntityFormatters): string {
  if (domainOf(e.entity_id) === 'sensor' && e.state.trim() !== '' && Number.isFinite(Number(e.state))) {
    return formatters.formatEntityState(e)
  }
  return statusOf(e, formatters)
}

function climateHeadline(group: RoomGroup, formatters: EntityFormatters): string | null {
  const parts: string[] = []
  if (group.climate.temperature) parts.push(formatters.formatEntityState(group.climate.temperature))
  if (group.climate.humidity) parts.push(formatters.formatEntityState(group.climate.humidity))
  return parts.length > 0 ? parts.join(' · ') : null
}

function EntityTile({
  e,
  selected,
  sheetId,
  formatters,
  call,
  onOpen,
}: {
  e: HassEntity
  selected: boolean
  sheetId: string
  formatters: EntityFormatters
  call: Call
  onOpen: (id: string, trigger: HTMLButtonElement) => void
}) {
  const d = domainOf(e.entity_id)
  const isLitLight = d === 'light' && isOn(e)
  const lightTint = isLitLight ? lightColor(e) : null
  const activeState = !isLitLight && lit(e) && stateActive(e)
  const stateTint = activeState ? stateColorCss(e) : null

  const tileStyle: CSSProperties | undefined = lightTint
    ? {
        backgroundColor: `color-mix(in srgb, ${lightTint} 11%, transparent)`,
        borderColor: `color-mix(in srgb, ${lightTint} 30%, transparent)`,
        boxShadow: `0 0 22px -6px color-mix(in srgb, ${lightTint} 42%, transparent)`,
      }
    : undefined

  const chipStyle: CSSProperties | undefined = lightTint
    ? {
        backgroundColor: lightTint,
        color: contrastInk(lightTint),
        boxShadow: `0 0 12px -2px color-mix(in srgb, ${lightTint} 65%, transparent)`,
      }
    : stateTint
      ? {
          backgroundColor: `color-mix(in srgb, ${stateTint} 16%, transparent)`,
          color: `color-mix(in srgb, ${stateTint} 78%, var(--foreground))`,
        }
      : undefined

  return (
    <div
      className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 transition-[background-color,border-color,box-shadow] ${
        selected
          ? 'border-foreground/25 bg-foreground/8 ring-1 ring-foreground/15'
          : lightTint
            ? ''
            : 'border-transparent bg-foreground/[0.03] hover:bg-foreground/[0.06]'
      }`}
      style={tileStyle}
    >
      <button
        type="button"
        aria-expanded={selected}
        aria-controls={selected ? sheetId : undefined}
        onClick={(ev) => onOpen(e.entity_id, ev.currentTarget)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span
          className={`grid size-8 shrink-0 place-items-center rounded-[9px] transition-colors ${
            chipStyle ? '' : 'bg-foreground/8 text-muted-foreground'
          }`}
          style={chipStyle}
        >
          <Icon e={e} />
        </span>
        <span className="grid min-w-0">
          <b className="truncate font-medium text-sm leading-tight">{nameOf(e)}</b>
          <small className="mt-0.5 truncate text-muted-foreground text-xs leading-tight">
            {statusOf(e, formatters)}
          </small>
        </span>
      </button>
      {isToggleable(e) && <Switch on={isOn(e)} label={`${nameOf(e)} power`} onChange={() => toggleEntity(call, e)} />}
    </div>
  )
}

function SensorTile({
  e,
  selected,
  sheetId,
  formatters,
  onOpen,
}: {
  e: HassEntity
  selected: boolean
  sheetId: string
  formatters: EntityFormatters
  onOpen: (id: string, trigger: HTMLButtonElement) => void
}) {
  const d = domainOf(e.entity_id)
  const fk = d === 'sensor' ? fieldOf(e) : null
  const num = fk ? Number(e.state) : Number.NaN
  const tripped = d === 'binary_sensor' && e.state === 'on'
  const accent =
    fk && Number.isFinite(num)
      ? fieldColor(fk, num, e.attributes.unit_of_measurement)
      : tripped || (d === 'sensor' && e.attributes.device_class === 'battery')
        ? stateColorCss(e)
        : null

  const tileStyle: CSSProperties | undefined = tripped && accent
    ? {
        backgroundColor: `color-mix(in srgb, ${accent} 10%, transparent)`,
        borderColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
      }
    : undefined

  return (
    <button
      type="button"
      aria-expanded={selected}
      aria-controls={selected ? sheetId : undefined}
      onClick={(ev) => onOpen(e.entity_id, ev.currentTarget)}
      className={`flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
        selected
          ? 'border-foreground/25 bg-foreground/8 ring-1 ring-foreground/15'
          : tripped
            ? ''
            : 'border-border/40 bg-foreground/[0.025] hover:bg-foreground/[0.06]'
      }`}
      style={tileStyle}
    >
      <span
        className="grid size-6 shrink-0 place-items-center rounded-lg bg-foreground/[0.06] text-muted-foreground"
        style={
          accent
            ? {
                backgroundColor: `color-mix(in srgb, ${accent} 15%, transparent)`,
                color: `color-mix(in srgb, ${accent} 78%, var(--foreground))`,
              }
            : undefined
        }
      >
        <Icon e={e} className="size-3.5" />
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-[11px] text-muted-foreground leading-tight">{nameOf(e)}</span>
        <b className={`truncate font-medium text-xs leading-tight mt-0.5 ${d === 'sensor' ? 'font-mono tabular-nums' : ''}`}>
          {sensorReading(e, formatters)}
        </b>
      </span>
    </button>
  )
}

function StatusDots({ active }: { active: HassEntity[] }) {
  if (active.length === 0) return null
  const shown = active.slice(0, MAX_HEADER_DOTS)
  const extra = active.length - shown.length
  return (
    <div aria-hidden="true" className="flex shrink-0 items-center gap-1">
      {shown.map((e) => {
        const c = activeDotColor(e)
        return (
          <span
            key={e.entity_id}
            title={nameOf(e)}
            className="size-2 rounded-full"
            style={{
              backgroundColor: c,
              boxShadow: `0 0 6px color-mix(in srgb, ${c} 65%, transparent)`,
            }}
          />
        )
      })}
      {extra > 0 && <span className="ml-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">+{extra}</span>}
    </div>
  )
}

function RoomCard({
  group,
  index,
  pairedRoomId,
  openEntityId,
  sheetId,
  formatters,
  call,
  onOpenEntity,
  onShowRoom,
}: {
  group: RoomGroup
  index: number
  pairedRoomId?: string
  openEntityId: string | null
  sheetId: string
  formatters: EntityFormatters
  call: Call
  onOpenEntity: (id: string, trigger: HTMLButtonElement) => void
  onShowRoom?: (roomId: string) => void
}) {
  const controllable = group.entities.filter((e) => !isSensorEntity(e))
  const sensors = group.entities.filter(isSensorEntity)
  const headline = climateHeadline(group, formatters)
  const hasTurnOff = group.entities.some(canTurnOff)

  return (
    <section
      aria-label={group.area}
      className="rooms-card-in mb-4 break-inside-avoid rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] p-4 transition-[transform,background-color,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:bg-foreground/[0.06] hover:shadow-md motion-reduce:hover:translate-y-0"
      style={{ animationDelay: `${Math.min(index, 12) * 35}ms` }}
    >
      <header className="grid gap-1.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="truncate font-semibold text-base leading-snug">{group.area}</h2>
            {headline && (
              <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
                {headline}
              </span>
            )}
          </div>
          {(hasTurnOff || (pairedRoomId && onShowRoom)) && (
            <div className="flex shrink-0 items-center gap-1.5">
              {hasTurnOff && (
                <button
                  type="button"
                  onClick={() => turnOffRoom(call, group.entities)}
                  className="rounded-full bg-foreground/8 px-2.5 py-1 font-medium text-foreground text-xs transition-colors hover:bg-foreground/15 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  All off
                </button>
              )}
              {pairedRoomId && onShowRoom && (
                <button
                  type="button"
                  aria-label={`Show ${group.area} on plan`}
                  onClick={() => onShowRoom(pairedRoomId)}
                  className="inline-flex items-center gap-1 rounded-full border border-foreground/12 px-2.5 py-1 font-medium text-muted-foreground text-xs transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <MapPin aria-hidden="true" className="size-3" />
                  <span>Show on plan</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
            {group.toggleableCount > 0
              ? `${group.onCount} of ${group.toggleableCount} on`
              : `${group.entities.length} ${group.entities.length === 1 ? 'device' : 'devices'}`}
          </span>
          <StatusDots active={group.activeEntities} />
        </div>
      </header>

      {controllable.length > 0 && (
        <div className="mt-3 grid gap-1.5">
          {controllable.map((e) => (
            <EntityTile
              key={e.entity_id}
              e={e}
              selected={openEntityId === e.entity_id}
              sheetId={sheetId}
              formatters={formatters}
              call={call}
              onOpen={onOpenEntity}
            />
          ))}
        </div>
      )}

      {sensors.length > 0 && (
        <div className={`grid grid-cols-2 gap-1.5 ${controllable.length > 0 ? 'mt-3 border-border/40 border-t pt-3' : 'mt-3'}`}>
          {sensors.map((e) => (
            <SensorTile
              key={e.entity_id}
              e={e}
              selected={openEntityId === e.entity_id}
              sheetId={sheetId}
              formatters={formatters}
              onOpen={onOpenEntity}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export function RoomGrid({
  entities,
  areaOf,
  call,
  areaPairings = [],
  areas = [],
  layer = null,
  onLayer,
  onShowRoom,
  onClose,
}: RoomGridProps) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<RoomCategory>('all')
  const [otherExpanded, setOtherExpanded] = useState(false)
  const [openEntityId, setOpenEntityId] = useState<string | null>(null)

  const formatters = useEntityFormatters()
  const history = useHistory(entities)
  const sheetId = useId()

  const sheetCloseRef = useRef<HTMLButtonElement>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const openEntityIdRef = useRef<string | null>(null)
  openEntityIdRef.current = openEntityId
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Return focus to whatever opened the Rooms overlay (normally the toolbar button) when it closes.
  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      previousFocusRef.current?.focus()
    }
  }, [])

  const closeSheet = useCallback(() => {
    setOpenEntityId(null)
    const trigger = lastTriggerRef.current
    lastTriggerRef.current = null
    if (trigger && trigger.isConnected) {
      window.requestAnimationFrame(() => trigger.focus())
    }
  }, [])

  const openEntity = useCallback((id: string, trigger: HTMLButtonElement) => {
    lastTriggerRef.current = trigger
    setOpenEntityId((prev) => (prev === id ? null : id))
  }, [])

  useEffect(() => {
    if (openEntityId) sheetCloseRef.current?.focus()
  }, [openEntityId])

  // Close the side sheet if its entity disappears from Home Assistant while open.
  useEffect(() => {
    if (openEntityId && !entities[openEntityId]) setOpenEntityId(null)
  }, [openEntityId, entities])

  // Capture on document so SelectMenu (window capture) closes first, while stopping Escape
  // before HomePanel and HomeProjectViewer (window bubble) can react behind the overlay.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      if (openEntityIdRef.current) closeSheet()
      else onCloseRef.current()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [closeSheet])

  const categories = useMemo(() => availableCategories(entities, areaOf), [entities, areaOf])
  const activeCategory: RoomCategory = categories.some((c) => c.id === category) ? category : 'all'
  const debug = useWeatherPreview((s) => s.on)

  const groups = useMemo(
    () => groupByRoom(entities, areaOf, { query, category: activeCategory }),
    [entities, areaOf, query, activeCategory],
  )

  const namedGroups = useMemo(() => groups.filter((g) => !g.isOther), [groups])
  const otherGroup = useMemo(() => groups.find((g) => g.isOther) ?? null, [groups])

  const roomByArea = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of areaPairings) {
      if (p.room) map.set(p.area, p.room.id)
    }
    return map
  }, [areaPairings])

  const totals = useMemo(() => {
    let on = 0
    let toggleable = 0
    let count = 0
    for (const g of groups) {
      on += g.onCount
      toggleable += g.toggleableCount
      count += g.entities.length
    }
    return { on, toggleable, count }
  }, [groups])

  const showOther = otherExpanded || query.trim().length > 0
  const openEntityObj = openEntityId ? entities[openEntityId] : undefined
  const openAreaName = openEntityObj ? (areaOf[openEntityObj.entity_id]?.trim() || OTHER_AREA) : ''
  const handleShowRoom = useCallback(
    (roomId: string) => {
      onShowRoom?.(roomId)
      onClose()
    },
    [onShowRoom, onClose],
  )
  const handleLayer = useCallback((k: FieldKind | null) => onLayer?.(k), [onLayer])

  const otherControllable = otherGroup ? otherGroup.entities.filter((e) => !isSensorEntity(e)) : []
  const otherSensors = otherGroup ? otherGroup.entities.filter(isSensorEntity) : []
  const otherHasTurnOff = otherGroup ? otherGroup.entities.some(canTurnOff) : false

  return (
    /* z-40 sits above viewer panels/toolbar (z-20/z-30) and below SelectMenu portals (z-50) and splashes (z-100). */
    <div data-label-avoid className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-2 sm:p-8 lg:p-12">
      {/* Light scrim keeps the 3D house and corner panels visible around the floating window. */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="rooms-scrim-in absolute inset-0 bg-foreground/10 backdrop-blur-[2px] dark:bg-black/35"
      />

      {/* Floating pop-up window (never inset-0, so styles.css's Solid/Glass rules style it like every panel). */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Easy access"
        className="rooms-window-in ui-glass corner-smooth relative flex h-full w-full max-w-[1280px] flex-col overflow-hidden rounded-2xl border border-border/60 bg-background/90 text-foreground backdrop-blur-xl sm:max-h-[min(860px,calc(100%-1rem))] sm:rounded-3xl"
      >
        <header className="relative z-10 flex-none border-foreground/10 border-b px-4 py-3.5 sm:px-6">
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                <span className="ui-eyebrow ui-eyebrow-rule">Home Assistant</span>
                <div className="flex min-w-0 items-baseline gap-2.5">
                  <h1 className="font-semibold text-lg leading-tight tracking-tight">Easy access</h1>
                  <span className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                    {totals.on > 0 && <i aria-hidden="true" className="size-1.5 rounded-full bg-emerald-400" />}
                    {totals.toggleable > 0
                      ? `${totals.on} of ${totals.toggleable} on`
                      : `${totals.count} ${totals.count === 1 ? 'device' : 'devices'}`}
                  </span>
                  <span aria-hidden="true" className="text-muted-foreground/50 text-[10px]">·</span>
                  <HomeClock />
                </div>
              </div>

              <div className="order-last flex w-full items-center gap-2 sm:order-none sm:ml-auto sm:w-auto">
                <div className="relative flex-1 sm:w-64 sm:flex-initial">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="search"
                    value={query}
                    onChange={(ev) => setQuery(ev.target.value)}
                    placeholder="Search rooms or devices"
                    aria-label="Search rooms and devices"
                    className="h-9 w-full rounded-full border border-foreground/12 bg-foreground/[0.04] pr-8 pl-9 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-foreground/40"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setQuery('')}
                      className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                    >
                      <X aria-hidden="true" className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <EasyAccessSettings />

              <button
                type="button"
                aria-label="Close easy access"
                onClick={onClose}
                className="grid size-9 shrink-0 place-items-center rounded-full border border-foreground/10 bg-foreground/[0.05] text-foreground transition-colors hover:bg-foreground/[0.12] focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <div className="rooms-no-scrollbar -mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
              {categories.length > 1 && (
              <div role="group" aria-label="Filter by device type" className="contents">
                {categories.map((chip) => {
                  const pressed = activeCategory === chip.id
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => setCategory(chip.id)}
                      className={`shrink-0 rounded-full px-3 py-1 font-medium text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                        pressed
                          ? 'bg-foreground text-background shadow-sm'
                          : 'border border-foreground/10 bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.09] hover:text-foreground'
                      }`}
                    >
                      {chip.label}
                    </button>
                  )
                })}
              </div>
              )}
              {/* the debug mode (the weather preview), on its own, apart from the filters */}
              <span aria-hidden="true" className={`mx-1 h-4 w-px shrink-0 bg-foreground/15 ${categories.length > 1 ? '' : 'hidden'}`} />
              <button
                type="button"
                aria-pressed={debug}
                aria-label="Debug: weather preview"
                title="Weather preview, a debug mode for demos. Only on this page"
                onClick={() => setDebug(!debug)}
                className={`flex shrink-0 items-center gap-1 rounded-full px-3 py-1 font-medium text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                  debug
                    ? 'bg-amber-400 text-black shadow-sm'
                    : 'border border-amber-400/40 bg-foreground/[0.04] text-amber-500 hover:bg-amber-400/15 dark:text-amber-400'
                }`}
              >
                <Bug aria-hidden="true" className="size-3.5" />
                Debug
              </button>
            </div>
          </div>
        </header>

        <div className="ui-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
          {groups.length === 0 ? (
            <div className="mx-auto my-14 flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] p-6 text-center">
              <p className="font-medium text-sm">
                {query || activeCategory !== 'all'
                  ? 'No rooms or devices match your filters'
                  : 'No Home Assistant devices found'}
              </p>
              {(query || activeCategory !== 'all') && (
                <Button
                  className="rounded-full"
                  onClick={() => {
                    setQuery('')
                    setCategory('all')
                  }}
                  size="sm"
                  variant="secondary"
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* the weather, from Home Assistant (the one a TV shows first), above the rooms */}
              {!query.trim() && activeCategory === 'all' && (
                // on the rooms' own columns (1, 2, 3 or 4, the same gap), so every edge lines up with
                // the cards below: the weather two columns wide, the air and the season one each,
                // stacked in the third column when there are three; the cards in a row share one height
                <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 [&_.rooms-card-in]:mb-0 [&_.rooms-card-in]:h-full">
                  <div className="sm:col-span-2">
                    <WeatherCard entities={entities} formatters={formatters} selected={openEntityId} sheetId={sheetId} onOpen={openEntity} />
                  </div>
                  <div className="grid gap-4 sm:col-span-2 sm:grid-cols-2 lg:col-span-1 lg:grid-cols-1 2xl:contents">
                    <AirCard entities={entities} />
                    <SeasonCard />
                  </div>
                </div>
              )}
              {namedGroups.length > 0 && (
                <div className="columns-1 gap-4 sm:columns-2 lg:columns-3 2xl:columns-4">
                  {namedGroups.map((group, index) => (
                    <RoomCard
                      key={group.area}
                      group={group}
                      index={index}
                      pairedRoomId={roomByArea.get(group.area)}
                      openEntityId={openEntityId}
                      sheetId={sheetId}
                      formatters={formatters}
                      call={call}
                      onOpenEntity={openEntity}
                      onShowRoom={onShowRoom ? handleShowRoom : undefined}
                    />
                  ))}
                </div>
              )}

              {otherGroup && (
                <section
                  aria-label={OTHER_AREA}
                  className="rooms-card-in mt-2 rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] transition-colors hover:bg-foreground/[0.05]"
                  style={{ animationDelay: `${Math.min(namedGroups.length, 12) * 35}ms` }}
                >
                  <div className="flex items-center justify-between gap-2 px-4 py-3">
                    <button
                      type="button"
                      aria-expanded={showOther}
                      onClick={() => setOtherExpanded((v) => !v)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-0.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${showOther ? 'rotate-180' : ''}`}
                      />
                      <span className="font-semibold text-base">{OTHER_AREA}</span>
                      <span className="truncate font-mono text-[10px] text-muted-foreground tabular-nums">
                        {otherGroup.entities.length} unassigned
                        {otherGroup.toggleableCount > 0 ? ` · ${otherGroup.onCount} of ${otherGroup.toggleableCount} on` : ''}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusDots active={otherGroup.activeEntities} />
                      {otherHasTurnOff && (
                        <button
                          type="button"
                          onClick={() => turnOffRoom(call, otherGroup.entities)}
                          className="rounded-full bg-foreground/8 px-2.5 py-1 font-medium text-foreground text-xs transition-colors hover:bg-foreground/15 focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          All off
                        </button>
                      )}
                    </div>
                  </div>

                  {showOther && (
                    <div className="border-foreground/10 border-t px-4 pt-3 pb-4">
                      {otherControllable.length > 0 && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                          {otherControllable.map((e) => (
                            <EntityTile
                              key={e.entity_id}
                              e={e}
                              selected={openEntityId === e.entity_id}
                              sheetId={sheetId}
                              formatters={formatters}
                              call={call}
                              onOpen={openEntity}
                            />
                          ))}
                        </div>
                      )}
                      {otherSensors.length > 0 && (
                        <div className={`grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 ${otherControllable.length > 0 ? 'mt-3 border-foreground/10 border-t pt-3' : ''}`}>
                          {otherSensors.map((e) => (
                            <SensorTile
                              key={e.entity_id}
                              e={e}
                              selected={openEntityId === e.entity_id}
                              sheetId={sheetId}
                              formatters={formatters}
                              onOpen={openEntity}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>

        {/* Side sheet opens inside the window, styled with the viewer's panel surface (no inset-0). */}
        {openEntityObj && (
          <>
            <div
              aria-hidden="true"
              onClick={closeSheet}
              className="rooms-scrim-in absolute inset-0 z-10 bg-background/55 backdrop-blur-md"
            />
            <aside
              id={sheetId}
              key={openEntityObj.entity_id}
              role="dialog"
              aria-modal="true"
              aria-label={`${nameOf(openEntityObj)} controls`}
              className="rooms-sheet-in ui-glass corner-smooth absolute inset-y-2 right-2 z-20 flex w-[calc(100%-1rem)] flex-col overflow-hidden rounded-2xl border border-border/60 bg-background/95 text-foreground backdrop-blur-xl sm:w-[22rem]"
            >
              <header className="flex flex-none items-center gap-3 border-foreground/10 border-b px-4 py-3">
                <button
                  ref={sheetCloseRef}
                  type="button"
                  aria-label="Close device controls"
                  onClick={closeSheet}
                  className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-foreground/8 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
                <span className="grid min-w-0 flex-1">
                  <b className="truncate font-semibold">{nameOf(openEntityObj)}</b>
                  <small className="truncate text-muted-foreground text-xs">
                    {openAreaName} · {openEntityObj.entity_id}
                  </small>
                </span>
                {isToggleable(openEntityObj) && !HIDE_HEADER_SWITCH.has(domainOf(openEntityObj.entity_id)) && (
                  <Switch
                    on={isOn(openEntityObj)}
                    label={`${nameOf(openEntityObj)} power`}
                    onChange={() => toggleEntity(call, openEntityObj)}
                  />
                )}
              </header>

              <div className="ui-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
                <div className="grid gap-4">
                  <Controls
                    e={openEntityObj}
                    entities={entities}
                    call={call}
                    formatters={formatters}
                    history={history[openEntityObj.entity_id] ?? []}
                    layer={layer}
                    onLayer={handleLayer}
                    onSelect={setOpenEntityId}
                    areas={areas}
                    isLab={false}
                  />
                  <EntityDetails entity={openEntityObj} formatters={formatters} />
                </div>
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  )
}
