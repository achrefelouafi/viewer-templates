import { Tv } from 'lucide-react'
import type { HassEntities } from '../entities'
import { nameOf } from '../entities'
import { useHass } from '../hass/connection'
import type { EntityFormatters } from '../hass/names'
import { usePreviewEntities } from '../sky/WeatherPreview'
import { WeatherConditionIcon } from '../weather/icons'
import { defaultWeatherId, type ForecastItem, useTvWidgets, useWeatherForecasts, useWeatherWidget } from '../weather/weather'
import { WeatherSetupHelp } from '../weather/WeatherSetupHelp'

/*
 * Easy access's weather, in the shape of Home Assistant's weather forecast card: the condition's
 * illustration and the temperature, the condition and the place, then the next days. The weather a
 * TV shows comes first; a click opens Home Assistant's own weather dialog in the side sheet. Turned
 * off in Easy access's settings, nothing; with no weather in Home Assistant, a greyed card with how to add one.
 */

const deg = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)}°` : '–')

function nextDays(items: ForecastItem[]): ForecastItem[] {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return items.filter((i) => i.is_daytime !== false && (!i.datetime || new Date(i.datetime).getTime() >= start.getTime())).slice(0, 5)
}

export function WeatherCard({ entities: live, formatters, selected, sheetId, onOpen }: {
  entities: HassEntities
  formatters: EntityFormatters
  selected: string | null
  sheetId: string
  onOpen: (id: string, trigger: HTMLButtonElement) => void
}) {
  // the weather preview (debug) stands in here too while it is open
  const entities = usePreviewEntities(live)
  const on = useWeatherWidget((s) => s.on)
  const widgets = useTvWidgets((s) => s.widgets)
  const place = useHass((s) => s.locationName)
  const shown = Object.values(widgets).find((w) => w.widget === 'weather' && entities[w.weatherEntityId])?.weatherEntityId
  const id = shown ?? defaultWeatherId(entities)
  const weather = id ? entities[id] : undefined
  const { daily } = useWeatherForecasts(weather)
  if (!on) return null
  if (!weather) return <WeatherMissing />
  const night = entities['sun.sun']?.state === 'below_horizon'
  const a = weather.attributes
  const days = nextDays(daily)
  const tvs = Object.entries(widgets)
    .filter(([tv, w]) => w.widget === 'weather' && w.weatherEntityId === weather.entity_id && (entities[tv] || w.tvName))
    .map(([tv, w]) => (entities[tv] ? nameOf(entities[tv]!) : w.tvName!))

  return (
    <button
      type="button"
      aria-controls={sheetId}
      aria-expanded={selected === weather.entity_id}
      aria-label={`${nameOf(weather)}: ${formatters.formatEntityState(weather)}, ${deg(a.temperature)}`}
      onClick={(ev) => onOpen(weather.entity_id, ev.currentTarget)}
      className={`rooms-card-in mb-4 grid w-full gap-4 rounded-2xl border p-4 text-left transition-[transform,background-color,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:bg-foreground/[0.06] hover:shadow-md focus-visible:outline-2 focus-visible:outline-ring motion-reduce:hover:translate-y-0 ${
        selected === weather.entity_id ? 'border-foreground/25 bg-foreground/[0.06]' : 'border-foreground/[0.07] bg-foreground/[0.035]'
      }`}
    >
      <div className="flex items-center gap-4">
        <WeatherConditionIcon state={weather.state} nightTime={night} size={64} />
        <div className="grid min-w-0 flex-1">
          <b className="truncate font-semibold text-base leading-snug">{formatters.formatEntityState(weather)}</b>
          <span className="truncate text-muted-foreground text-xs">{place || nameOf(weather)}</span>
        </div>
        <div className="grid shrink-0 justify-items-end">
          <span className="font-semibold text-4xl tabular-nums leading-none">{deg(a.temperature)}</span>
          {typeof a.humidity === 'number' && <span className="mt-1 font-mono text-[10px] text-muted-foreground tabular-nums">{Math.round(a.humidity)}% humidity</span>}
        </div>
      </div>

      {days.length > 0 && (
        <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((d, i) => (
            <div key={d.datetime ?? i} className="grid justify-items-center gap-1 rounded-xl py-1.5">
              <span className="text-muted-foreground text-xs">
                {d.datetime ? new Date(d.datetime).toLocaleDateString(formatters.language, { weekday: 'short' }) : ''}
              </span>
              {d.condition && <WeatherConditionIcon state={d.condition} size={32} />}
              <span className="font-medium text-sm tabular-nums">{deg(d.temperature)}</span>
              {typeof d.templow === 'number' && <span className="text-muted-foreground text-xs tabular-nums">{deg(d.templow)}</span>}
            </div>
          ))}
        </div>
      )}

      {tvs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {tvs.map((name) => (
            <span key={name} className="inline-flex items-center gap-1 rounded-full border border-foreground/12 px-2.5 py-1 font-medium text-muted-foreground text-xs">
              <Tv aria-hidden="true" className="size-3" />
              On {name}
            </span>
          ))}
        </div>
      )}
    </button>
  )
}

/** No weather entity in Home Assistant: a small greyed card, and the question mark that shows how to add one. */
function WeatherMissing() {
  return (
    <div
      aria-disabled="true"
      className="rooms-card-in relative z-20 mb-4 flex items-center gap-3 rounded-2xl border border-foreground/[0.12] border-dashed bg-foreground/[0.02] px-4 py-3"
    >
      <span aria-hidden="true" className="opacity-40 grayscale">
        <WeatherConditionIcon state="partlycloudy" size={36} />
      </span>
      <span className="grid min-w-0 flex-1">
        <b className="truncate font-medium text-muted-foreground text-sm">Weather</b>
        <small className="truncate text-muted-foreground/80 text-xs">Not set up in Home Assistant yet</small>
      </span>
      <WeatherSetupHelp align="right" />
    </div>
  )
}
