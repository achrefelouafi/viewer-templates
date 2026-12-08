import { SlidersHorizontal } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { WeatherConditionIcon } from '../weather/icons'
import { useWeatherWidget } from '../weather/weather'

/**
 * Easy access's own settings, behind a round button in its header: for now, whether the weather
 * card shows above the rooms. Kept in this browser.
 */
export function EasyAccessSettings() {
  const [open, setOpen] = useState(false)
  const weatherOn = useWeatherWidget((s) => s.on)
  const setWeatherOn = useWeatherWidget((s) => s.setOn)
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
          <p className="mb-2 px-1 font-semibold text-sm">Widgets</p>
          <label className="flex cursor-pointer items-center gap-3 rounded-xl p-1.5 hover:bg-foreground/[0.05]">
            <WeatherConditionIcon state="partlycloudy" size={28} />
            <span className="grid min-w-0 flex-1">
              <b className="font-medium text-sm">Weather</b>
              <small className="text-muted-foreground text-xs">From Home Assistant, above the rooms</small>
            </span>
            <button
              aria-checked={weatherOn}
              aria-label="Show the weather"
              className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${weatherOn ? 'bg-foreground' : 'bg-foreground/20'}`}
              onClick={() => setWeatherOn(!weatherOn)}
              role="switch"
              type="button"
            >
              <i className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-background shadow transition-transform ${weatherOn ? 'translate-x-4' : ''}`} />
            </button>
          </label>
        </div>
      )}
    </div>
  )
}
