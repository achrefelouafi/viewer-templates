/* Ported from home-assistant/frontend (Apache-2.0):
   - src/dialogs/more-info/controls/more-info-weather.ts
   - src/data/weather.ts */

import { mdiEye, mdiGauge, mdiThermometer, mdiWaterPercent, mdiWeatherWindy } from '@mdi/js'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { HassEntity } from '../entities'
import { type UnitSystem, useHass } from '../hass/connection'
import type { EntityFormatters } from '../hass/names'
import { MdiIcon } from './MdiIcon'
import { supportsFeature } from './stateColors'
import { formatAbsoluteTime, formatRelativeTime } from './StateHeader'
import { WeatherConditionIcon } from '../weather/icons'

export const WeatherEntityFeature = {
  FORECAST_DAILY: 1,
  FORECAST_HOURLY: 2,
  FORECAST_TWICE_DAILY: 4,
} as const

export type ModernForecastType = 'daily' | 'twice_daily' | 'hourly'

export type ForecastItem = {
  datetime?: string
  day?: string
  condition?: string
  temperature?: number
  templow?: number
  precipitation?: number
  is_daytime?: boolean
}

export type ForecastEvent = {
  type: ModernForecastType
  forecast: ForecastItem[] | null
}

const CARDINAL_DIRECTIONS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
  'N',
]

function getWindBearingText(degree: number | string): string {
  const num = typeof degree === 'number' ? degree : Number.parseInt(degree, 10)
  if (Number.isFinite(num)) {
    return CARDINAL_DIRECTIONS[Math.floor((num + 11.25) / 22.5) % 16] ?? ''
  }
  return String(degree)
}

export function getWeatherUnit(
  unitSystem: UnitSystem,
  entity: HassEntity,
  measure: 'temperature' | 'pressure' | 'wind_speed' | 'visibility' | 'precipitation' | 'humidity',
): string {
  const a = entity.attributes
  const lengthUnit = unitSystem.length || 'km'
  switch (measure) {
    case 'visibility':
      return typeof a.visibility_unit === 'string' ? a.visibility_unit : lengthUnit
    case 'precipitation':
      return typeof a.precipitation_unit === 'string'
        ? a.precipitation_unit
        : lengthUnit === 'km'
          ? 'mm'
          : 'in'
    case 'pressure':
      return typeof a.pressure_unit === 'string'
        ? a.pressure_unit
        : lengthUnit === 'km'
          ? 'hPa'
          : 'inHg'
    case 'temperature':
      return typeof a.temperature_unit === 'string' ? a.temperature_unit : unitSystem.temperature
    case 'wind_speed':
      return typeof a.wind_speed_unit === 'string' ? a.wind_speed_unit : `${lengthUnit}/h`
    case 'humidity':
      return '%'
  }
}

export type MoreInfoWeatherProps = {
  entity: HassEntity
  formatters: EntityFormatters
  isLab?: boolean
  children?: ReactNode
}

export function MoreInfoWeather({ entity, formatters, isLab = false, children }: MoreInfoWeatherProps) {
  const connection = useHass((s) => s.connection)
  const unitSystem = useHass((s) => s.unitSystem)
  const [absoluteTime, setAbsoluteTime] = useState(false)

  const supportedForecasts = useMemo<ModernForecastType[]>(() => {
    const list: ModernForecastType[] = []
    if (supportsFeature(entity, WeatherEntityFeature.FORECAST_DAILY)) list.push('daily')
    if (supportsFeature(entity, WeatherEntityFeature.FORECAST_TWICE_DAILY)) list.push('twice_daily')
    if (supportsFeature(entity, WeatherEntityFeature.FORECAST_HOURLY)) list.push('hourly')
    return list
  }, [entity.attributes.supported_features])

  const [selectedType, setSelectedType] = useState<ModernForecastType | undefined>(
    supportedForecasts[0],
  )
  const forecastType = supportedForecasts.find((t) => t === selectedType) ?? supportedForecasts[0]
  const [forecastEvent, setForecastEvent] = useState<ForecastEvent | undefined>(undefined)

  useEffect(() => {
    if (!connection || !forecastType) {
      setForecastEvent(undefined)
      return
    }
    let cancelled = false
    let unsub: (() => void) | undefined
    connection
      .subscribeMessage<ForecastEvent>(
        (ev) => {
          if (!cancelled) setForecastEvent(ev)
        },
        {
          type: 'weather/subscribe_forecast',
          forecast_type: forecastType,
          entity_id: entity.entity_id,
        },
      )
      .then((fn) => {
        if (cancelled) fn()
        else unsub = fn
      })
      .catch(() => {
        if (!cancelled) setForecastEvent(undefined)
      })
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [connection, entity.entity_id, forecastType])

  const a = entity.attributes
  const legacyForecast = Array.isArray(a.forecast) ? (a.forecast as ForecastItem[]) : undefined
  const labForecast = isLab && Array.isArray(a._forecast) ? (a._forecast as ForecastItem[]) : undefined
  const liveForecast =
    forecastEvent &&
    forecastEvent.type === forecastType &&
    Array.isArray(forecastEvent.forecast)
      ? forecastEvent.forecast
      : undefined
  const forecast = liveForecast ?? legacyForecast ?? labForecast ?? []
  const hourly = forecastType === 'hourly' && Boolean(liveForecast)
  const dayNight = forecastType === 'twice_daily' && Boolean(liveForecast)

  const tempUnit = getWeatherUnit(unitSystem, entity, 'temperature')
  const pressureUnit = getWeatherUnit(unitSystem, entity, 'pressure')
  const windUnit = getWeatherUnit(unitSystem, entity, 'wind_speed')
  const visibilityUnit = getWeatherUnit(unitSystem, entity, 'visibility')

  const showVal = (v: unknown): v is number | string =>
    v !== undefined && v !== null && v !== ''

  const formatNum = (v: number) =>
    new Intl.NumberFormat(formatters.language, { maximumFractionDigits: 1 }).format(v)

  const neverLabel = formatters.localize('ui.components.relative_time.never') || 'Never'
  const timeText = absoluteTime
    ? formatAbsoluteTime(entity.last_changed, formatters.language, neverLabel)
    : formatRelativeTime(entity.last_changed, formatters.language, neverLabel)

  const secondaryText = (() => {
    if (showVal(a.apparent_temperature) && typeof a.apparent_temperature === 'number') {
      return (
        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
          <MdiIcon path={mdiThermometer} size={14} />
          {formatNum(a.apparent_temperature)} {tempUnit}
        </span>
      )
    }
    if (showVal(a.humidity) && typeof a.humidity === 'number') {
      return (
        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
          <MdiIcon path={mdiWaterPercent} size={14} />
          {formatNum(a.humidity)}%
        </span>
      )
    }
    return null
  })()

  const formatForecastLabel = (item: ForecastItem): string => {
    if (item.day) return item.day
    if (!item.datetime) return ''
    const d = new Date(item.datetime)
    if (Number.isNaN(d.getTime())) return ''
    if (hourly) {
      return new Intl.DateTimeFormat(formatters.language, {
        hour: 'numeric',
        minute: '2-digit',
      }).format(d)
    }
    if (dayNight) {
      return item.is_daytime !== false
        ? formatters.localize('ui.card.weather.day') || 'Day'
        : formatters.localize('ui.card.weather.night') || 'Night'
    }
    return new Intl.DateTimeFormat(formatters.language, { weekday: 'short' }).format(d)
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Main header matching more-info-weather .content */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <WeatherConditionIcon state={entity.state} size={52} />
          <div className="min-w-0">
            <p className="m-0 truncate text-xl leading-tight font-medium text-foreground">
              {formatters.formatEntityState(entity)}
            </p>
            <button
              type="button"
              onClick={() => setAbsoluteTime((v) => !v)}
              className="m-0 cursor-pointer border-0 bg-transparent p-0 text-xs text-muted-foreground hover:text-foreground"
            >
              {timeText}
            </button>
          </div>
        </div>
        <div className="shrink-0 text-right">
          {typeof a.temperature === 'number' && (
            <p className="m-0 font-mono text-2xl leading-tight font-medium text-foreground" dir="ltr">
              {formatNum(a.temperature)}
              <span className="ml-0.5 text-base font-normal text-muted-foreground">{tempUnit}</span>
            </p>
          )}
          {secondaryText}
        </div>
      </div>

      {/* Weather metrics rows */}
      <div className="grid gap-1.5 text-sm">
        {typeof a.pressure === 'number' && (
          <div className="flex items-center gap-3 py-0.5">
            <MdiIcon path={mdiGauge} size={20} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 text-foreground/90">
              {formatters.localize('ui.card.weather.attributes.air_pressure') || 'Air pressure'}
            </span>
            <span className="font-mono text-foreground" dir="ltr">
              {formatNum(a.pressure)} {pressureUnit}
            </span>
          </div>
        )}
        {typeof a.humidity === 'number' && (
          <div className="flex items-center gap-3 py-0.5">
            <MdiIcon path={mdiWaterPercent} size={20} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 text-foreground/90">
              {formatters.localize('ui.card.weather.attributes.humidity') || 'Humidity'}
            </span>
            <span className="font-mono text-foreground" dir="ltr">
              {formatNum(a.humidity)}%
            </span>
          </div>
        )}
        {typeof a.wind_speed === 'number' && (
          <div className="flex items-center gap-3 py-0.5">
            <MdiIcon path={mdiWeatherWindy} size={20} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 text-foreground/90">
              {formatters.localize('ui.card.weather.attributes.wind_speed') || 'Wind speed'}
            </span>
            <span className="font-mono text-foreground" dir="ltr">
              {formatNum(a.wind_speed)} {windUnit}
              {showVal(a.wind_bearing) ? ` (${getWindBearingText(a.wind_bearing)})` : ''}
            </span>
          </div>
        )}
        {typeof a.visibility === 'number' && (
          <div className="flex items-center gap-3 py-0.5">
            <MdiIcon path={mdiEye} size={20} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 text-foreground/90">
              {formatters.localize('ui.card.weather.attributes.visibility') || 'Visibility'}
            </span>
            <span className="font-mono text-foreground" dir="ltr">
              {formatNum(a.visibility)} {visibilityUnit}
            </span>
          </div>
        )}
      </div>

      {/* Forecast section */}
      {(supportedForecasts.length > 0 || forecast.length > 0) && (
        <div className="grid gap-2">
          <p className="m-0 text-sm font-medium text-foreground">
            {formatters.localize('ui.card.weather.forecast') || 'Forecast'}
          </p>

          {supportedForecasts.length > 1 && (
            <div className="flex gap-1 rounded-full bg-foreground/5 p-1" role="tablist">
              {supportedForecasts.map((type) => (
                <button
                  key={type}
                  type="button"
                  role="tab"
                  aria-selected={forecastType === type}
                  onClick={() => setSelectedType(type)}
                  className={`flex-1 cursor-pointer rounded-full px-2 py-1 text-xs transition-colors ${
                    forecastType === type
                      ? 'bg-background font-medium text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {formatters.localize(`ui.card.weather.${type}`) || type.replace('_', ' ')}
                </button>
              ))}
            </div>
          )}

          {forecast.length > 0 ? (
            <div className="ui-scroll flex gap-2 overflow-x-auto pb-1">
              {forecast.slice(0, 12).map((item, idx) => (
                <div
                  key={item.datetime ?? item.day ?? idx}
                  className="flex min-w-[60px] shrink-0 flex-col items-center gap-1 rounded-xl bg-foreground/5 px-2 py-2 text-center text-xs"
                >
                  <span className="text-muted-foreground">{formatForecastLabel(item)}</span>
                  {item.condition && (
                    <WeatherConditionIcon
                      state={item.condition}
                      nightTime={item.is_daytime === false}
                      size={28}
                    />
                  )}
                  <span className="font-mono font-medium text-foreground">
                    {typeof item.temperature === 'number' ? `${formatNum(item.temperature)}°` : '—'}
                  </span>
                  {typeof item.templow === 'number' && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatNum(item.templow)}°
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="m-0 py-2 text-center text-xs text-muted-foreground">
              {connection ? 'Loading forecast…' : 'Forecast unavailable'}
            </p>
          )}
        </div>
      )}

      {typeof a.attribution === 'string' && a.attribution && (
        <p className="m-0 text-center text-[11px] text-muted-foreground">{a.attribution}</p>
      )}

      {children}
    </div>
  )
}
