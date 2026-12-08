import { Box, Compass, LayoutGrid, Leaf, SlidersHorizontal, Wind } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { WeatherConditionIcon } from '../weather/icons'
import { useSkyLayer } from '../sky/sky'
import { useAirWidget } from '../sky/air'
import { useSeasonLayer } from '../sky/season' // TRIAL: season
import { useWeatherWidget } from '../weather/weather'

/**
 * Easy access's own settings, behind a round button in its header, in two groups so it is clear where
 * each shows: in Easy access itself (2D: the weather card above the rooms) and in the 3D view (the sky
 * round the home). Kept in this browser.
 */
export function EasyAccessSettings() {
  const [open, setOpen] = useState(false)
  const weatherOn = useWeatherWidget((s) => s.on)
  const setWeatherOn = useWeatherWidget((s) => s.setOn)
  const skyOn = useSkyLayer((s) => s.on)
  const setSkyOn = useSkyLayer((s) => s.setOn)
  const airCard = useAirWidget((s) => s.card)
  const airSky = useAirWidget((s) => s.sky)
  const setAir = useAirWidget((s) => s.set)
  const seasonCard = useSeasonLayer((s) => s.card)
  const seasonSky = useSeasonLayer((s) => s.sky)
  const setSeason = useSeasonLayer((s) => s.set)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()

  // a click elsewhere or Escape closes it (Escape stops here, so Easy access stays open)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    addEventListener('pointerdown', onDown, true)
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('pointerdown', onDown, true)
      removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div className="relative shrink-0" ref={root}>
      <button
        aria-controls={id}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Easy access settings"
        className={`grid size-9 place-items-center rounded-full border border-foreground/10 text-foreground transition-colors hover:bg-foreground/[0.12] focus-visible:outline-2 focus-visible:outline-ring ${
          open ? 'bg-foreground/[0.12]' : 'bg-foreground/[0.05]'
        }`}
        onClick={() => setOpen((o) => !o)}
        type="button"
      >
        <SlidersHorizontal aria-hidden="true" className="size-4" />
      </button>
      {open && (
        <div
          aria-label="Easy access settings"
          className="absolute top-11 right-0 z-50 w-72 rounded-2xl border border-border/60 bg-background p-3 text-foreground shadow-elevation-4"
          id={id}
          role="dialog"
        >
          <Section icon={<LayoutGrid aria-hidden="true" className="size-3.5" />} title="In Easy access" badge="2D">
            <Row icon={<WeatherConditionIcon state="partlycloudy" size={28} />} title="Weather card" hint="Today and the next days, above the rooms" label="Show the weather card" on={weatherOn} onChange={setWeatherOn} />
            <Row icon={<Wind aria-hidden="true" className="size-5 text-emerald-500" />} title="Air quality card" hint="The air outside, how good it is and what drives it" label="Show the air quality card" on={airCard} onChange={(card) => setAir({ card })} />
            {/* TRIAL: season */}
            <Row icon={<Leaf aria-hidden="true" className="size-5 text-orange-400" />} title="Season card" hint="The season, the days it has left, and the moon tonight" label="Show the season card" on={seasonCard} onChange={(card) => setSeason({ card })} />
          </Section>
          <hr className="my-2 border-border/60" />
          <Section icon={<Box aria-hidden="true" className="size-3.5" />} title="In the 3D view" badge="3D">
            <Row
              icon={<Compass aria-hidden="true" className="size-5 text-amber-400" />}
              title="Sun and wind"
              hint="The sun, wind, clouds and a compass round the home, live"
              label="Show the sun and wind in 3D"
              on={skyOn}
              onChange={setSkyOn}
            />
            <Row
              icon={<Wind aria-hidden="true" className="size-5 text-emerald-500" />}
              title="Air quality"
              hint="A haze round the home in the air's colour, thicker the worse it is"
              label="Show the air quality in 3D"
              on={airSky}
              onChange={(sky) => setAir({ sky })}
            />
            {/* TRIAL: season */}
            <Row
              icon={<Leaf aria-hidden="true" className="size-5 text-orange-400" />}
              title="Season"
              hint="Leaves, petals, fireflies or frost round the home, by the season"
              label="Show the season in 3D"
              on={seasonSky}
              onChange={(sky) => setSeason({ sky })}
            />
          </Section>
        </div>
      )}
    </div>
  )
}

/** A group of settings: where its widgets show, with a 2D or 3D badge. */
function Section({ icon, title, badge, children }: { icon: ReactNode; title: string; badge: '2D' | '3D'; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <p className="mb-1.5 flex items-center gap-1.5 px-1 text-muted-foreground text-xs">
        {icon}
        <span className="flex-1 font-medium">{title}</span>
        <span className="rounded-full border border-border/60 px-1.5 py-px font-mono font-semibold text-[10px] text-foreground/80">{badge}</span>
      </p>
      {children}
    </section>
  )
}

/** One widget's switch. */
function Row({ icon, title, hint, label, on, onChange }: { icon: ReactNode; title: string; hint: string; label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-xl p-1.5 hover:bg-foreground/[0.05]">
      <span className="grid size-7 shrink-0 place-items-center">{icon}</span>
      <span className="grid min-w-0 flex-1">
        <b className="font-medium text-sm">{title}</b>
        <small className="text-muted-foreground text-xs">{hint}</small>
      </span>
      <button
        aria-checked={on}
        aria-label={label}
        className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${on ? 'bg-foreground' : 'bg-foreground/20'}`}
        onClick={() => onChange(!on)}
        role="switch"
        type="button"
      >
        <i className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-background shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
      </button>
    </label>
  )
}
