import { CircleHelp, ExternalLink, X } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** The walkthrough (1080p, captured in Home Assistant) and its first frame, served from `public/help/`
    like the linking guide's recordings. */
const CLIP = `${import.meta.env.BASE_URL}help/add-weather.mp4`
const POSTER = `${import.meta.env.BASE_URL}help/add-weather.jpg`

const STEPS = [
  'In Home Assistant, open Settings, then Devices & services.',
  'Click Add integration and search for Meteorologisk institutt (Met.no). It is free, with no account.',
  'Check the location on the map and click Submit. The weather shows up here by itself.',
]

/** When Home Assistant has a weather entity but it isn't answering. */
const FIX_STEPS = [
  'In Home Assistant, open Settings, then Devices & services.',
  'Find your weather integration, such as Meteorologisk institutt (Met.no). If it shows an error, open its menu and click Reload.',
  'If it still fails, delete it and add it again: Add integration, search for Meteorologisk institutt (Met.no), check the location and click Submit.',
]

/** How to add the weather in Home Assistant, or, with `broken`, how to get a weather that stopped answering going again. */
export function WeatherSetupHelp({ align = 'left', broken = false }: { align?: 'left' | 'right'; broken?: boolean }) {
  return (
    <SetupHelp
      align={align}
      label={broken ? 'How to fix the weather in Home Assistant' : 'How to add the weather in Home Assistant'}
      title={broken ? 'Get the weather working in Home Assistant' : 'Add the weather in Home Assistant'}
      clip={CLIP}
      poster={POSTER}
      clipLabel="Home Assistant: Settings, Devices & services, Add integration, Meteorologisk institutt (Met.no), then its location"
      steps={broken ? FIX_STEPS : STEPS}
    />
  )
}

/**
 * A small question mark that shows how to add something in Home Assistant: a click opens a large popup
 * over the page with the recording (with its controls, big enough to read Home Assistant's screens)
 * and the steps beside it. Escape, the close button or a click outside closes it; focus returns to
 * the question mark.
 */
export function SetupHelp({ label, title, clip, poster, clipLabel, steps, link }: {
  /** Kept for callers; the popup is centred on the page. */
  align?: 'left' | 'right'
  label: string
  title: string
  clip: string
  poster: string
  clipLabel: string
  /** The steps; one may hold a link (open it in a new tab). */
  steps: readonly ReactNode[]
  /** A page the user has to visit first (a sign-up, a token), as a button beside the steps. */
  link?: { href: string; label: string }
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    close.current?.focus()
    // Escape closes this popup only (stopped here, so Easy access behind it stays open)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        setOpen(false)
      }
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [open])

  const shut = () => {
    setOpen(false)
    trigger.current?.focus()
  }

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        className="grid size-7 place-items-center rounded-full border border-foreground/12 bg-foreground/[0.05] text-muted-foreground transition-colors hover:bg-foreground/[0.12] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
        ref={trigger}
        title={label}
        type="button"
      >
        <CircleHelp aria-hidden="true" className="size-3.5" />
      </button>
      {open &&
        createPortal(
          // the backdrop: a click on it closes; the popup's own clicks stay inside
          <div
            className="fixed inset-0 z-[100] grid place-items-center bg-black/70 p-4 backdrop-blur-sm sm:p-8"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) shut()
            }}
          >
            <div
              aria-labelledby={titleId}
              aria-modal="true"
              className="grid max-h-full w-[min(80rem,100%)] gap-4 overflow-auto rounded-3xl border border-border/60 bg-background p-4 text-left text-foreground shadow-elevation-4 sm:p-5"
              onPointerDown={(e) => e.stopPropagation()}
              role="dialog"
            >
              <header className="flex items-center gap-3">
                <CircleHelp aria-hidden="true" className="size-5 text-muted-foreground" />
                <h2 className="flex-1 font-semibold text-base" id={titleId}>
                  {title}
                </h2>
                <button
                  aria-label="Close"
                  className="grid size-9 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={shut}
                  ref={close}
                  type="button"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </header>
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
                <video
                  aria-label={clipLabel}
                  autoPlay
                  className="aspect-video w-full rounded-2xl border border-foreground/10 bg-black object-contain"
                  controls
                  height={1080}
                  loop
                  muted
                  playsInline
                  poster={poster}
                  src={clip}
                  width={1920}
                />
                <div className="grid gap-4">
                {link && (
                  <a
                    className="flex items-center justify-center gap-2 rounded-full bg-sky-500 px-4 py-2.5 font-semibold text-sm text-white transition-colors hover:bg-sky-400 focus-visible:outline-2 focus-visible:outline-ring"
                    href={link.href}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {link.label}
                    <ExternalLink aria-hidden="true" className="size-4" />
                  </a>
                )}
                <ol className="grid gap-3 text-muted-foreground text-sm leading-relaxed">
                  {steps.map((step, i) => (
                    <li className="flex gap-2.5" key={i}>
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-sky-500 font-semibold text-white text-xs tabular-nums">{i + 1}</span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
