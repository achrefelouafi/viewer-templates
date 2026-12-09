import { SelectMenu } from '../controls/SelectMenu'
import type { HassEntities } from '../entities'
import { nameOf } from '../entities'
import type { EntityFormatters } from '../hass/names'
import { WeatherConditionIcon } from './icons'
import { defaultWeatherId, useTvWidgets, weatherEntityIds, weatherWorks } from './weather'
import { WeatherSetupHelp } from './WeatherSetupHelp'

/**
 * Puts Home Assistant's weather on a TV: on the plan, its screen shows the weather whenever nothing
 * plays. A TV is Home Assistant's (a media player's entity id) or only the plan's (a TV item's id).
 * With more than one weather entity, which one; with none, says how to get one.
 */
export function TvWeatherControl({ tvId, tvName, entities, formatters }: { tvId: string; tvName: string; entities: HassEntities; formatters: EntityFormatters }) {
  const widget = useTvWidgets((s) => s.widgets[tvId])
  const bound = useTvWidgets((s) => s.scope !== null)
  const ids = weatherEntityIds(entities)
  const weatherId = widget?.widget === 'weather' && entities[widget.weatherEntityId] ? widget.weatherEntityId : defaultWeatherId(entities)
  const weather = weatherId ? entities[weatherId] : undefined
  const works = weatherWorks(weather)
  const on = widget?.widget === 'weather'
  // Without a working weather the switch can't turn on; it can still turn off a TV that was showing it
  const canToggle = on || works
  const toggle = () => {
    const store = useTvWidgets.getState()
    if (on) store.detach(tvId)
    else if (weatherId && works) store.attachWeather(tvId, weatherId, tvName)
  }
  const status = works
    ? `${formatters.formatEntityState(weather)}${typeof weather.attributes.temperature === 'number' ? ` · ${Math.round(weather.attributes.temperature)}°` : ''}`
    : weather
      ? `${nameOf(weather)} isn't responding in Home Assistant`
      : 'No weather connected in Home Assistant'
  return (
    <section aria-label="Weather on this TV" className="grid gap-3 rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] p-3">
      <div className="flex items-center gap-3">
        {works && <WeatherConditionIcon state={weather.state} size={36} />}
        <span className="grid min-w-0 flex-1">
          <b className={`truncate font-medium text-sm ${canToggle ? '' : 'text-foreground/60'}`}>Show weather on this TV</b>
          <small className={`text-xs ${works ? 'truncate text-muted-foreground' : 'text-amber-600 dark:text-amber-400'}`} title={status}>
            {status}
          </small>
        </span>
        {!works && <WeatherSetupHelp align="right" broken={!!weather} />}
        {bound && (
          <button type="button" role="switch" aria-checked={on} aria-label={`Show weather on ${tvName}`} onClick={toggle}
            disabled={!canToggle}
            title={canToggle ? undefined : 'Connect the weather in Home Assistant first'}
            className={`relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${on ? 'bg-foreground' : 'bg-foreground/20'}`}>
            <i className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-background shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
          </button>
        )}
      </div>
      <p className="m-0 text-muted-foreground text-xs leading-relaxed">
        {works
          ? 'When nothing is playing, this TV’s screen in the 3D view shows the current weather and forecast.'
          : 'When nothing is playing, this TV’s screen in the 3D view can show the weather. It needs a working weather integration in Home Assistant: the question mark shows how.'}
      </p>
      {on && ids.length > 1 && (
        <SelectMenu
          fullWidth
          showArrow
          label="Weather source"
          value={weatherId ?? undefined}
          options={ids.map((id) => ({ value: id, label: nameOf(entities[id]!) }))}
          onSelect={(id) => useTvWidgets.getState().attachWeather(tvId, id, tvName)}
        />
      )}
    </section>
  )
}
