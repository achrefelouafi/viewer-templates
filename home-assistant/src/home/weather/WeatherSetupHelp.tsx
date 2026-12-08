import { CircleHelp } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

/** The walkthrough (1080p, captured in Home Assistant) and its first frame, served from `public/help/`
    like the linking guide's recordings. */
const CLIP = `${import.meta.env.BASE_URL}help/add-weather.mp4`
const POSTER = `${import.meta.env.BASE_URL}help/add-weather.jpg`

const STEPS = [
  'In Home Assistant, open Settings, then Devices & services.',
  'Click Add integration and search for Meteorologisk institutt (Met.no). It is free, with no account.',
  'Check the location on the map and click Submit. The weather shows up here by itself.',
]

/** How to add the weather in Home Assistant. */
export function WeatherSetupHelp({ align = 'left' }: { align?: 'left' | 'right' }) {
  return (
    <SetupHelp
      align={align}
      label="How to add the weather in Home Assistant"
      title="Add the weather in Home Assistant"
      clip={CLIP}
      poster={POSTER}
      clipLabel="Home Assistant: Settings, Devices & services, Add integration, Meteorologisk institutt (Met.no), then its location"
      steps={STEPS}
    />
  )
}

/**
 * A small question mark that shows how to add something in Home Assistant: a recording and a few
 * steps. It opens on hover or keyboard focus, and on a tap for touch screens; Escape or leaving closes it.
 */
export function SetupHelp({ align = 'left', label, title, clip, poster, clipLabel, steps }: {
  align?: 'left' | 'right'
  label: string
  title: string
  clip: string
  poster: string
  clipLabel: string
  steps: readonly string[]
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const id = useId()
  const leave = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    addEventListener('keydown', onKey, true)
    addEventListener('pointerdown', onDown, true)
    return () => {
      removeEventListener('keydown', onKey, true)
      removeEventListener('pointerdown', onDown, true)
    }
  }, [open])

  // a short grace when the pointer leaves, so it can cross the gap into the popover
  const show = () => {
    clearTimeout(leave.current)
    setOpen(true)
  }
  const hide = () => {
    clearTimeout(leave.current)
    leave.current = window.setTimeout(() => setOpen(false), 150)
  }
  useEffect(() => () => clearTimeout(leave.current), [])

  return (
    <span className="relative inline-flex" onMouseEnter={show} onMouseLeave={hide} ref={root}>
      <button
        aria-controls={id}
        aria-expanded={open}
        aria-label={label}
        className="grid size-7 place-items-center rounded-full border border-foreground/12 bg-foreground/[0.05] text-muted-foreground transition-colors hover:bg-foreground/[0.12] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onBlur={(e) => {
          if (!root.current?.contains(e.relatedTarget as Node)) setOpen(false)
        }}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
        onFocus={show}
        type="button"
      >
        <CircleHelp aria-hidden="true" className="size-3.5" />
      </button>
      {open && (
        <span
          className={`absolute top-full z-50 mt-2 grid w-[min(28rem,calc(100vw-2.5rem))] gap-3 rounded-2xl border border-border/60 bg-background p-3 text-left text-foreground shadow-elevation-4 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
          id={id}
          role="tooltip"
        >
          <b className="font-semibold text-sm">{title}</b>
          <video
            aria-label={clipLabel}
            autoPlay
            className="aspect-video w-full rounded-xl border border-foreground/10 bg-foreground/5 object-cover"
            height={1080}
            loop
            muted
            playsInline
            poster={poster}
            src={clip}
            width={1920}
          />
          <ol className="grid gap-1.5 text-muted-foreground text-xs leading-relaxed">
            {steps.map((step, i) => (
              <li className="flex gap-1.5" key={step}>
                <span className="font-mono text-foreground tabular-nums">{i + 1}.</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </span>
      )}
    </span>
  )
}
