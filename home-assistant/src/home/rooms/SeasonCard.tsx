import {
  mdiMoonFirstQuarter, mdiMoonFull, mdiMoonLastQuarter, mdiMoonNew, mdiMoonWaningCrescent, mdiMoonWaningGibbous, mdiMoonWaxingCrescent, mdiMoonWaxingGibbous,
} from '@mdi/js'
import { Flower2, Leaf, Snowflake, Sun } from 'lucide-react'
import type { ReactNode } from 'react'
import { useHass } from '../hass/connection'
import { type MoonKey, moonLabel, type Season, useMoonKey, useSeasonLayer, useSeasonNow } from '../sky/season'
import { SetupHelp } from '../weather/WeatherSetupHelp'

/*
 * TRIAL: Easy access's season, a card of its own under the air quality: the season from Home
 * Assistant's Season integration, how far into it we are and how long is left, and tonight's moon
 * from the Moon integration. The debug popup's season and moon stand in while it is open. Turned off
 * in Easy access's settings, nothing; with neither integration, a greyed card saying how to add them.
 */

const LOOK: Record<Season, { label: string; color: string; icon: ReactNode; note: string }> = {
  spring: { label: 'Spring', color: '#f472b6', icon: <Flower2 aria-hidden="true" className="size-6" />, note: 'Longer days, mild air' },
  summer: { label: 'Summer', color: '#facc15', icon: <Sun aria-hidden="true" className="size-6" />, note: 'The longest days of the year' },
  autumn: { label: 'Autumn', color: '#f97316', icon: <Leaf aria-hidden="true" className="size-6" />, note: 'Shorter days, cooler nights' },
  winter: { label: 'Winter', color: '#7dd3fc', icon: <Snowflake aria-hidden="true" className="size-6" />, note: 'The shortest days of the year' },
}

const MOON_ICON: Record<MoonKey, string> = {
  new_moon: mdiMoonNew,
  waxing_crescent: mdiMoonWaxingCrescent,
  first_quarter: mdiMoonFirstQuarter,
  waxing_gibbous: mdiMoonWaxingGibbous,
  full_moon: mdiMoonFull,
  waning_gibbous: mdiMoonWaningGibbous,
  last_quarter: mdiMoonLastQuarter,
  waning_crescent: mdiMoonWaningCrescent,
}

const ORDER: Season[] = ['winter', 'spring', 'summer', 'autumn']
const DAY = 86_400_000

/** The season's span, by the calendar (meteorological: whole months, as the Season integration is
    set here), north or south of the equator: its first day and the first day of the next. */
function spanOf(season: Season, now: Date, south: boolean): { start: Date; end: Date } {
  // northern seasons start in Dec, Mar, Jun, Sep; the southern ones six months on
  const startMonth = { winter: 11, spring: 2, summer: 5, autumn: 8 }[season] + (south ? 6 : 0)
  const m = startMonth % 12
  let start = new Date(now.getFullYear(), m, 1)
  if (start > now) start = new Date(now.getFullYear() - 1, m, 1)
  const end = new Date(start.getFullYear(), start.getMonth() + 3, 1)
  return { start, end }
}

export function SeasonCard() {
  const on = useSeasonLayer((s) => s.card)
  const season = useSeasonNow()
  const moon = useMoonKey()
  const location = useHass((s) => s.location)
  if (!on) return null
  if (!season && !moon) return <SeasonMissing />

  const now = new Date()
  const look = season ? LOOK[season] : null
  const span = season ? spanOf(season, now, (location?.latitude ?? 1) < 0) : null
  const total = span ? Math.round((span.end.getTime() - span.start.getTime()) / DAY) : 0
  const gone = span ? Math.floor((now.getTime() - span.start.getTime()) / DAY) : 0
  const left = Math.max(0, total - gone)
  const next = season ? LOOK[ORDER[(ORDER.indexOf(season) + 1) % 4]!] : null

  return (
    <section
      aria-label={[look && `Season: ${look.label}, ${left} days left`, moon && `Moon: ${moonLabel(moon)}`].filter(Boolean).join('. ')}
      className="rooms-card-in mb-4 grid content-between gap-3 rounded-2xl border border-foreground/[0.07] bg-foreground/[0.035] p-4"
    >
      {look && span && (
        <>
          <div className="flex items-center gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-full" style={{ color: look.color, background: `${look.color}22`, boxShadow: `inset 0 0 0 1px ${look.color}55` }}>
              {look.icon}
            </span>
            <div className="grid min-w-0 flex-1">
              <span className="text-muted-foreground text-xs">Season</span>
              <b className="truncate font-semibold text-base leading-snug">{look.label}</b>
            </div>
            <div className="grid shrink-0 justify-items-end">
              <span className="font-semibold text-4xl tabular-nums leading-none">{left}</span>
              <span className="mt-1 font-mono text-[10px] text-muted-foreground">days left</span>
            </div>
          </div>
          <div aria-hidden="true" className="relative h-1.5 rounded-full bg-foreground/10">
            <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, (gone / total) * 100)}%`, background: look.color }} />
          </div>
          <span className="truncate text-muted-foreground text-xs">
            {look.note}
            {next && <> · {next.label} next</>}
          </span>
        </>
      )}
      {moon && (
        <div className={`flex items-center gap-3 ${look ? 'border-foreground/[0.07] border-t pt-3' : ''}`}>
          <svg aria-hidden="true" className="size-6 shrink-0 text-foreground/80" viewBox="0 0 24 24">
            <path d={MOON_ICON[moon]} fill="currentColor" />
          </svg>
          <span className="grid min-w-0 flex-1">
            <span className="text-muted-foreground text-xs">Moon tonight</span>
            <b className="truncate font-medium text-sm">{moonLabel(moon)}</b>
          </span>
        </div>
      )}
    </section>
  )
}

const CLIP = `${import.meta.env.BASE_URL}help/add-season-moon.mp4`
const POSTER = `${import.meta.env.BASE_URL}help/add-season-moon.jpg`
const STEPS = [
  'In Home Assistant, open Settings, then Devices & services, and click Add integration.',
  'Search for Season, pick Meteorological and click Submit, then Skip and finish.',
  'Click Add integration again, search for Moon, click Submit, then Skip and finish. Both show up here by themselves.',
]

/** Neither the Season nor the Moon integration in Home Assistant: a small greyed card, and the question mark that shows how to add them. */
function SeasonMissing() {
  return (
    <div
      aria-disabled="true"
      className="rooms-card-in relative z-20 mb-4 flex items-center gap-3 rounded-2xl border border-foreground/[0.12] border-dashed bg-foreground/[0.02] px-4 py-3"
    >
      <Leaf aria-hidden="true" className="size-6 shrink-0 text-muted-foreground/60" />
      <span className="grid min-w-0 flex-1">
        <b className="truncate font-medium text-muted-foreground text-sm">Season and moon</b>
        <small className="text-muted-foreground/80 text-xs">Not set up in Home Assistant yet</small>
      </span>
      <SetupHelp
        align="right"
        label="How to add the season and the moon in Home Assistant"
        title="Add the season and the moon in Home Assistant"
        clip={CLIP}
        poster={POSTER}
        clipLabel="In Home Assistant: Settings, Devices & services, Add integration, Season, Meteorological, Submit; then Add integration, Moon, Submit"
        steps={STEPS}
      />
    </div>
  )
}
