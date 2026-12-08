import { Wind } from 'lucide-react'
import type { HassEntities } from '../entities'
import { AQI_BANDS, aqiBand, pollutantName, useAir, useAirWidget } from '../sky/air'
import { SetupHelp } from '../weather/WeatherSetupHelp'

/*
 * Easy access's air quality, a card of its own beside the weather: the band's colour and name, the
 * index on a scale of the bands, and what drives it, from the World Air Quality Index integration.
 * The debug popup's air stands in while it is open. Turned off in Easy access's settings, nothing;
 * with no index in Home Assistant, a greyed card saying how to add one.
 */

/** Where an index sits on the scale bar: the bands spread evenly (0–300 and beyond), so good and
    moderate air are not squeezed into the first sixth. */
function scaleAt(aqi: number) {
  const edges = [0, 50, 100, 150, 200, 300, 500]
  const i = Math.max(0, edges.findIndex((e) => aqi <= e) - 1)
  const lo = edges[i]!
  const hi = edges[i + 1] ?? 500
  return Math.min(1, (i + Math.min(1, (aqi - lo) / (hi - lo))) / (edges.length - 1))
}

export function AirCard({ entities }: { entities: HassEntities }) {
  const on = useAirWidget((s) => s.card)
  const air = useAir(entities)
  if (!on) return null
  if (!air) return <AirMissing />
  const band = aqiBand(air.aqi)
  const main = pollutantName(air.dominant)
  return (
    <section
      aria-label={`Air quality: ${band.label.toLowerCase()}, index ${Math.round(air.aqi)}`}
      className="rooms-card-in mb-4 grid content-between gap-3 rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] p-4"
    >
      <div className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full" style={{ background: `${band.color}22`, boxShadow: `inset 0 0 0 1px ${band.color}55` }}>
          <i aria-hidden="true" className="size-3.5 rounded-full" style={{ background: band.color, boxShadow: `0 0 12px ${band.color}` }} />
        </span>
        <div className="grid min-w-0 flex-1">
          <span className="text-muted-foreground text-xs">Air quality</span>
          <b className="truncate font-semibold text-base leading-snug">{band.label}</b>
        </div>
        <div className="grid shrink-0 justify-items-end">
          <span className="font-semibold text-4xl tabular-nums leading-none">{Math.round(air.aqi)}</span>
          <span className="mt-1 font-mono text-[10px] text-muted-foreground">AQI</span>
        </div>
      </div>
      <div aria-hidden="true" className="relative h-1.5 rounded-full" style={{ background: `linear-gradient(to right, ${AQI_BANDS.map((b, i) => `${b.color} ${(i / AQI_BANDS.length) * 100}% ${((i + 1) / AQI_BANDS.length) * 100}%`).join(', ')})`, opacity: 0.85 }}>
        <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background shadow" style={{ left: `${scaleAt(air.aqi) * 100}%`, background: band.color }} />
      </div>
      {(main || air.station) && (
        <span className="truncate text-muted-foreground text-xs">
          {main && <>Mostly {main}</>}
          {main && air.station && ' · '}
          {air.station}
        </span>
      )}
    </section>
  )
}

const CLIP = `${import.meta.env.BASE_URL}help/add-air-quality.mp4`
const POSTER = `${import.meta.env.BASE_URL}help/add-air-quality.jpg`
const TOKEN_URL = 'https://aqicn.org/data-platform/token/'
const STEPS = [
  <>
    Get a free token at{' '}
    <a className="font-medium text-sky-400 underline underline-offset-2 hover:text-sky-300" href={TOKEN_URL} rel="noopener noreferrer" target="_blank">
      aqicn.org/data-platform/token
    </a>
    : enter your email and name, and it is emailed to you. Free for personal use, no card.
  </>,
  'In Home Assistant, open Settings, then Devices & services, and click Add integration.',
  'Search for World Air Quality Index (WAQI), paste your token and click Submit.',
  'Then add a station: open World Air Quality Index, click Add measuring station, pick Location, check your home on the map and click Submit, then Finish. The air quality shows up here by itself.',
]

/** No air quality index in Home Assistant: a small greyed card, and the question mark that shows how to add one. */
function AirMissing() {
  return (
    <div
      aria-disabled="true"
      className="rooms-card-in relative z-20 mb-4 flex items-center gap-3 rounded-2xl border border-foreground/[0.12] border-dashed bg-foreground/[0.02] px-4 py-3"
    >
      <Wind aria-hidden="true" className="size-6 shrink-0 text-muted-foreground/60" />
      <span className="grid min-w-0 flex-1">
        <b className="truncate font-medium text-muted-foreground text-sm">Air quality</b>
        <small className="text-muted-foreground/80 text-xs">Not set up in Home Assistant yet</small>
      </span>
      <SetupHelp
        align="right"
        label="How to add the air quality in Home Assistant"
        title="Add the air quality in Home Assistant"
        clip={CLIP}
        poster={POSTER}
        clipLabel="A free token from aqicn.org, then in Home Assistant: Settings, Devices & services, Add integration, World Air Quality Index (WAQI), paste the token, Submit; then World Air Quality Index, Add measuring station, Location, Submit, Finish"
        steps={STEPS}
        link={{ href: TOKEN_URL, label: 'Get your free token' }}
      />
    </div>
  )
}
