/*
 * The weather, from Home Assistant's own weather entities (`weather.*`, e.g. `weather.forecast_home`
 * from the Met.no integration a new install comes with): no weather service of our own, no key, no
 * browser location. Forecasts come over Home Assistant's websocket (`weather/subscribe_forecast`),
 * one subscription per entity and forecast type however many screens show it (the TVs in 3D, the
 * Easy access card). Which TV shows the weather is the visitor's choice, kept with their links.
 */

import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { ForecastEvent, ForecastItem, ModernForecastType } from '../controls/MoreInfoWeather'
import { supportsFeature } from '../controls/stateColors'
import type { HassEntities, HassEntity } from '../entities'
import { useHass } from '../hass/connection'
import { homeOf, readStore, type TvWidgetRecord, updateStore } from '../storage'

export type { ForecastItem } from '../controls/MoreInfoWeather'

/* ---------------- which entities ---------------- */

/** Home Assistant's own default: the Met.no forecast for the home's location. */
const PREFERRED_WEATHER = 'weather.forecast_home'

/** The weather entities Home Assistant has, by id. */
export function weatherEntityIds(entities: HassEntities): string[] {
  return Object.keys(entities).filter((id) => id.startsWith('weather.')).sort()
}

/** Whether a weather entity is giving weather: its integration is loaded and answering. A Met.no
    that can't be reached, or an integration that failed to set up, leaves it unavailable or unknown. */
export function weatherWorks(entity: HassEntity | undefined): entity is HassEntity {
  return !!entity && entity.state !== 'unavailable' && entity.state !== 'unknown'
}

/** The weather a TV shows unless the visitor picks another: the home's forecast, else the first,
    preferring one that works over one that doesn't. */
export function defaultWeatherId(entities: HassEntities): string | null {
  const ids = weatherEntityIds(entities)
  const pick = (list: string[]) => (list.includes(PREFERRED_WEATHER) ? PREFERRED_WEATHER : (list[0] ?? null))
  return pick(ids.filter((id) => weatherWorks(entities[id]))) ?? pick(ids)
}

/** Whether an entity is a TV (a media player Home Assistant calls one). */
export function isTv(entity: HassEntity | undefined): boolean {
  return !!entity && entity.entity_id.startsWith('media_player.') && entity.attributes.device_class === 'tv'
}

/* ---------------- forecasts: one subscription per entity and type ---------------- */

const FEATURE_DAILY = 1
const FEATURE_HOURLY = 2
const FEATURE_TWICE_DAILY = 4

type Forecasts = { data: Record<string, ForecastItem[]> }
const useForecastStore = create<Forecasts>(() => ({ data: {} }))
const subscriptions = new Map<string, { count: number; stop: () => void }>()

function acquire(connection: NonNullable<ReturnType<typeof useHass.getState>['connection']>, entityId: string, type: ModernForecastType) {
  const key = `${entityId}|${type}`
  const known = subscriptions.get(key)
  if (known) {
    known.count++
    return key
  }
  let cancelled = false
  let unsub: (() => void) | undefined
  const entry = {
    count: 1,
    stop: () => {
      cancelled = true
      unsub?.()
      useForecastStore.setState((s) => {
        const data = { ...s.data }
        delete data[key]
        return { data }
      })
    },
  }
  subscriptions.set(key, entry)
  connection
    .subscribeMessage<ForecastEvent>(
      (ev) => {
        if (cancelled || !Array.isArray(ev.forecast)) return
        useForecastStore.setState((s) => ({ data: { ...s.data, [key]: ev.forecast! } }))
      },
      { type: 'weather/subscribe_forecast', forecast_type: type, entity_id: entityId },
    )
    .then((fn) => {
      if (cancelled) fn()
      else unsub = fn
    })
    .catch(() => {
      // an entity without that forecast: the screens show the current conditions only
    })
  return key
}

function release(key: string) {
  const entry = subscriptions.get(key)
  if (!entry) return
  if (--entry.count > 0) return
  subscriptions.delete(key)
  entry.stop()
}

/** One forecast of a weather entity, live while something shows it; Home Assistant's older `forecast` attribute, or the lab's, when there is none. */
export function useForecast(entity: HassEntity | undefined, type: ModernForecastType | null): ForecastItem[] {
  const connection = useHass((s) => s.connection)
  const entityId = entity?.entity_id
  useEffect(() => {
    if (!connection || !entityId || !type) return
    const key = acquire(connection, entityId, type)
    return () => release(key)
  }, [connection, entityId, type])
  const live = useForecastStore((s) => (entityId && type ? s.data[`${entityId}|${type}`] : undefined))
  const a = entity?.attributes
  if (live) return live
  if (Array.isArray(a?.forecast)) return a.forecast as ForecastItem[]
  if (Array.isArray(a?._forecast)) return a._forecast as ForecastItem[]
  return EMPTY
}
const EMPTY: ForecastItem[] = []

/** What a weather screen shows: the next hours (when the entity has them) and the next days. */
export function useWeatherForecasts(entity: HassEntity | undefined): { hourly: ForecastItem[]; daily: ForecastItem[] } {
  const hourlyType = entity && supportsFeature(entity, FEATURE_HOURLY) ? 'hourly' : null
  const dailyType = !entity
    ? null
    : supportsFeature(entity, FEATURE_DAILY)
      ? 'daily'
      : supportsFeature(entity, FEATURE_TWICE_DAILY)
        ? 'twice_daily'
        : null
  const hourly = useForecast(entity, hourlyType)
  const daily = useForecast(entity, dailyType)
  // an entity with only the older attribute gives the same list to both: it is days
  return useMemo(() => ({ hourly: hourlyType ? hourly : EMPTY, daily: dailyType || !hourlyType ? daily : EMPTY }), [hourly, daily, hourlyType, dailyType])
}

/* ---------------- which TV shows it ---------------- */

type TvWidgets = {
  /** The project and Home Assistant the choices below belong to. */
  scope: { projectId: string; hassUrl: string } | null
  /** By TV: a media player's entity id, or a TV item's id on the plan. */
  widgets: Record<string, TvWidgetRecord>
  bind: (projectId: string, hassUrl: string) => void
  /** Shows a weather entity on a TV. */
  attachWeather: (tvId: string, weatherEntityId: string, tvName?: string) => void
  /** Takes the weather off a TV. */
  detach: (tvId: string) => void
}

export const useTvWidgets = create<TvWidgets>((set, get) => {
  const write = (change: (widgets: Record<string, TvWidgetRecord>) => void) => {
    const scope = get().scope
    if (!scope) return
    updateStore((store) => {
      const home = homeOf(store, scope.projectId, scope.hassUrl)
      const widgets = (home.tvWidgets ??= {})
      change(widgets)
      home.updatedAt = new Date().toISOString()
      set({ widgets: { ...widgets } })
    })
  }
  return {
    scope: null,
    widgets: {},
    bind: (projectId, hassUrl) => {
      const scope = get().scope
      if (scope?.projectId === projectId && scope.hassUrl === hassUrl) return
      const home = hassUrl ? readStore().projects[projectId]?.homes[hassUrl] : undefined
      set({ scope: hassUrl ? { projectId, hassUrl } : null, widgets: { ...home?.tvWidgets } })
    },
    attachWeather: (tvId, weatherEntityId, tvName) =>
      write((widgets) => {
        widgets[tvId] = { widget: 'weather', weatherEntityId, updatedAt: new Date().toISOString(), ...(tvName ? { tvName } : {}) }
      }),
    detach: (tvId) =>
      write((widgets) => {
        delete widgets[tvId]
      }),
  }
})

/** The weather entity a TV shows, if the visitor put the weather on it (and Home Assistant still has it). */
export function useTvWeather(tvId: string, entities: HassEntities): HassEntity | undefined {
  const widget = useTvWidgets((s) => s.widgets[tvId])
  return widget?.widget === 'weather' ? entities[widget.weatherEntityId] : undefined
}

/* Whether Easy access shows the weather card: on unless the visitor turned it off, kept in this
   browser. With no weather in Home Assistant the card stays, greyed, with how to add one. */
const WIDGET_KEY = 'pascal-ha-weather-widget'
const readWidgetOn = () => {
  try {
    return localStorage.getItem(WIDGET_KEY) !== 'off'
  } catch {
    return true
  }
}
export const useWeatherWidget = create<{ on: boolean; setOn: (on: boolean) => void }>((set) => ({
  on: readWidgetOn(),
  setOn: (on) => {
    try {
      localStorage.setItem(WIDGET_KEY, on ? 'on' : 'off')
    } catch {}
    set({ on })
  },
}))
