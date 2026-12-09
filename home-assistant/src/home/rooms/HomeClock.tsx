import { useEffect, useState } from 'react'
import { useHass } from '../hass/connection'
import { useWeatherPreview } from '../sky/WeatherPreview'

/** The time at the home, in Home Assistant's time zone (the browser's while it is unknown), with the
    home's name; while the weather preview is on, its hour instead, which is what the sun follows then. */
export function HomeClock() {
  const timeZone = useHass((s) => s.timeZone)
  const place = useHass((s) => s.locationName)
  const preview = useWeatherPreview((s) => (s.on ? s.hour : null))
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 10_000)
    return () => window.clearInterval(id)
  }, [])

  let time: string
  if (preview !== null) {
    const h = Math.floor(preview) % 24
    const m = Math.floor((preview - Math.floor(preview)) * 60)
    time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  } else {
    try {
      time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone || undefined }).format(now)
    } catch {
      time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now)
    }
  }
  const label = preview !== null ? 'Preview' : place || timeZone.split('/').pop()?.replace(/_/g, ' ') || ''
  return (
    <span
      className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground tabular-nums"
      title={preview !== null ? "The weather preview's time, which the sun follows while it is on" : `The time at the home${timeZone ? ` (${timeZone})` : ''}`}
    >
      <b className="font-semibold text-foreground text-xs">{time}</b>
      {label && <span className="truncate">{label}</span>}
    </span>
  )
}
