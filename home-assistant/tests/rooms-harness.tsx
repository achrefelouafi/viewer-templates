// Standalone dev harness for RoomGrid (served at /tests/rooms.html by `npm run dev`). Never shipped.
import { LayoutGrid, Sparkles, Square } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { isOn, type HassEntities, type HassEntity, type ServiceCall } from '../src/home/entities'
import { HomeAssistantLogo } from '../src/home/HomeAssistantLogo'
import type { AreaPairing } from '../src/home/link/match'
import { RoomGrid } from '../src/home/rooms/RoomGrid'
import { ThemeSwitch } from '../src/home/sketch/SettingsMenu'
import '../src/styles.css'
import { applyTheme, chooseUiStyle, type UiStyle, uiStyle } from '../src/theme'
import { AREAS, LAB_AREA_OF, LAB_ENTITIES } from './link/labHome'

applyTheme()

const AREA_NAME_BY_ID = new Map(AREAS.map((a) => [a.id, a.name]))

const EXTRA_ENTITIES: HassEntities = {
  // extra room sensors so Studio and Utility show headline climate readings too
  'sensor.studio_humidity': {
    entity_id: 'sensor.studio_humidity',
    state: '52',
    attributes: { friendly_name: 'Studio humidity', device_class: 'humidity', unit_of_measurement: '%', state_class: 'measurement' },
  },
  'sensor.utility_temperature': {
    entity_id: 'sensor.utility_temperature',
    state: '18.5',
    attributes: { friendly_name: 'Utility temperature', device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement' },
  },
  'sensor.utility_humidity': {
    entity_id: 'sensor.utility_humidity',
    state: '64',
    attributes: { friendly_name: 'Utility humidity', device_class: 'humidity', unit_of_measurement: '%', state_class: 'measurement' },
  },
  // an area-assigned button stays on its room card; unassigned button.router_restart is filtered out
  'button.lounge_identify': {
    entity_id: 'button.lounge_identify',
    state: 'unknown',
    attributes: { friendly_name: 'Identify lounge hub', device_class: 'identify' },
  },
  // unassigned controllable devices so the collapsed "Other" group has interactive rows
  'light.hallway_lamp': {
    entity_id: 'light.hallway_lamp',
    state: 'off',
    attributes: {
      friendly_name: 'Hallway lamp',
      supported_features: 0,
      supported_color_modes: ['color_temp'],
      color_mode: 'color_temp',
      brightness: 180,
      color_temp_kelvin: 3000,
      min_color_temp_kelvin: 2200,
      max_color_temp_kelvin: 6000,
    },
  },
  'switch.porch_plug': {
    entity_id: 'switch.porch_plug',
    state: 'on',
    attributes: { friendly_name: 'Porch smart plug', current_power_w: 42 },
  },
}

const INITIAL_ENTITIES: HassEntities = {
  ...structuredClone(LAB_ENTITIES),
  ...structuredClone(EXTRA_ENTITIES),
}

// Home Assistant's areaOf maps entity_id → display area name (not internal area_id).
const INITIAL_AREA_OF: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(LAB_AREA_OF).flatMap(([id, areaId]) => {
      const name = AREA_NAME_BY_ID.get(areaId)
      return name ? [[id, name]] : []
    }),
  ),
  'sensor.studio_humidity': 'Studio',
  'sensor.utility_temperature': 'Utility',
  'sensor.utility_humidity': 'Utility',
  'button.lounge_identify': 'Lounge',
}

// Pair indoor areas to plan rooms; leave Garden unpaired to verify "Show on plan" is conditional.
const PAIRINGS: AreaPairing[] = [
  { area: 'Lounge', room: { id: 'lounge', name: 'Lounge' }, likeness: 1, how: 'name', choices: [] },
  { area: 'Studio', room: { id: 'studio', name: 'Studio' }, likeness: 1, how: 'name', choices: [] },
  { area: 'Utility', room: { id: 'utility', name: 'Utility' }, likeness: 1, how: 'name', choices: [] },
  { area: 'Garden', room: null, likeness: 0, how: 'none', choices: [] },
]

/** Mutates a cloned entity in place so toggles, "All off" and full controls visibly react. */
function applyService(entity: HassEntity, domain: string, service: string, data: ServiceCall['data']): HassEntity {
  const next: HassEntity = {
    ...entity,
    attributes: { ...entity.attributes },
    last_changed: new Date().toISOString(),
  }
  const a = next.attributes

  if (service === 'toggle') {
    return applyService(entity, domain, isOn(entity) ? 'turn_off' : 'turn_on', data)
  }

  switch (domain) {
    case 'light': {
      if (service === 'turn_off') {
        next.state = 'off'
        return next
      }
      if (service === 'turn_on') {
        next.state = 'on'
        if (typeof data.brightness_pct === 'number') a.brightness = Math.round((data.brightness_pct / 100) * 255)
        if (typeof data.brightness === 'number') a.brightness = data.brightness
        if (typeof data.color_temp_kelvin === 'number') {
          a.color_mode = 'color_temp'
          a.color_temp_kelvin = data.color_temp_kelvin
        }
        if (Array.isArray(data.rgb_color)) {
          a.color_mode = 'rgb'
          a.rgb_color = data.rgb_color
        }
        if (data.white === true) {
          a.color_mode = 'white'
        }
        if (typeof data.effect === 'string') a.effect = data.effect
        return next
      }
      break
    }
    case 'switch':
    case 'input_boolean':
    case 'siren':
    case 'remote': {
      if (service === 'turn_on') {
        next.state = 'on'
        if (domain === 'switch' && typeof a.rated_power_w === 'number') a.current_power_w = Math.round(a.rated_power_w * 0.6)
        if (typeof data.tone === 'string') a.tone = data.tone
        if (typeof data.activity === 'string') a.current_activity = data.activity
      } else if (service === 'turn_off') {
        next.state = 'off'
        if (domain === 'switch' && typeof a.current_power_w === 'number') a.current_power_w = 0
      }
      return next
    }
    case 'fan': {
      if (service === 'turn_on') {
        next.state = 'on'
        if (typeof data.percentage === 'number') a.percentage = data.percentage
        else if (!a.percentage) a.percentage = 50
      } else if (service === 'turn_off') {
        next.state = 'off'
      } else if (service === 'set_percentage' && typeof data.percentage === 'number') {
        a.percentage = data.percentage
        next.state = data.percentage > 0 ? 'on' : 'off'
      } else if (service === 'oscillate' && typeof data.oscillating === 'boolean') {
        a.oscillating = data.oscillating
      } else if (service === 'set_direction' && typeof data.direction === 'string') {
        a.direction = data.direction
      } else if (service === 'set_preset_mode' && typeof data.preset_mode === 'string') {
        a.preset_mode = data.preset_mode
      }
      return next
    }
    case 'climate': {
      if (service === 'turn_off') {
        next.state = 'off'
        a.hvac_action = 'off'
      } else if (service === 'turn_on') {
        next.state = 'cool'
        a.hvac_action = 'cooling'
      } else if (service === 'set_hvac_mode' && typeof data.hvac_mode === 'string') {
        next.state = data.hvac_mode
        a.hvac_action = data.hvac_mode === 'off' ? 'off' : data.hvac_mode === 'heat' ? 'heating' : data.hvac_mode === 'cool' ? 'cooling' : 'idle'
      } else if (service === 'set_temperature') {
        if (typeof data.temperature === 'number') a.temperature = data.temperature
        if (typeof data.target_temp_low === 'number') a.target_temp_low = data.target_temp_low
        if (typeof data.target_temp_high === 'number') a.target_temp_high = data.target_temp_high
      } else if (service === 'set_humidity' && typeof data.humidity === 'number') {
        a.humidity = data.humidity
      } else if (service === 'set_fan_mode' && typeof data.fan_mode === 'string') {
        a.fan_mode = data.fan_mode
      } else if (service === 'set_preset_mode' && typeof data.preset_mode === 'string') {
        a.preset_mode = data.preset_mode
      } else if (service === 'set_swing_mode' && typeof data.swing_mode === 'string') {
        a.swing_mode = data.swing_mode
      } else if (service === 'set_swing_horizontal_mode' && typeof data.swing_horizontal_mode === 'string') {
        a.swing_horizontal_mode = data.swing_horizontal_mode
      }
      return next
    }
    case 'humidifier': {
      if (service === 'turn_on') {
        next.state = 'on'
        a.action = 'humidifying'
      } else if (service === 'turn_off') {
        next.state = 'off'
        a.action = 'off'
      } else if (service === 'set_humidity' && typeof data.humidity === 'number') {
        a.humidity = data.humidity
      } else if (service === 'set_mode' && typeof data.mode === 'string') {
        a.mode = data.mode
      }
      return next
    }
    case 'water_heater': {
      if (service === 'set_operation_mode' && typeof data.operation_mode === 'string') {
        next.state = data.operation_mode
      } else if (service === 'set_temperature' && typeof data.temperature === 'number') {
        a.temperature = data.temperature
      } else if (service === 'set_away_mode' && typeof data.away_mode === 'boolean') {
        a.away_mode = data.away_mode ? 'on' : 'off'
      } else if (service === 'turn_off') {
        next.state = 'off'
      } else if (service === 'turn_on') {
        next.state = 'eco'
      }
      return next
    }
    case 'cover': {
      if (service === 'open_cover') {
        next.state = 'open'
        a.current_position = 100
      } else if (service === 'close_cover') {
        next.state = 'closed'
        a.current_position = 0
      } else if (service === 'set_cover_position' && typeof data.position === 'number') {
        a.current_position = data.position
        next.state = data.position > 0 ? 'open' : 'closed'
      } else if (service === 'set_cover_tilt_position' && typeof data.tilt_position === 'number') {
        a.current_tilt_position = data.tilt_position
      }
      return next
    }
    case 'valve': {
      if (service === 'open_valve') {
        next.state = 'open'
        a.current_position = 100
      } else if (service === 'close_valve') {
        next.state = 'closed'
        a.current_position = 0
      } else if (service === 'set_valve_position' && typeof data.position === 'number') {
        a.current_position = data.position
        next.state = data.position > 0 ? 'open' : 'closed'
      }
      return next
    }
    case 'lock': {
      if (service === 'lock') next.state = 'locked'
      else if (service === 'unlock') next.state = 'unlocked'
      else if (service === 'open') next.state = 'open'
      return next
    }
    case 'alarm_control_panel': {
      const map: Record<string, string> = {
        alarm_disarm: 'disarmed',
        alarm_arm_home: 'armed_home',
        alarm_arm_away: 'armed_away',
        alarm_arm_night: 'armed_night',
        alarm_arm_vacation: 'armed_vacation',
        alarm_arm_custom_bypass: 'armed_custom_bypass',
      }
      if (service in map) next.state = map[service]!
      return next
    }
    case 'media_player': {
      if (service === 'turn_off') next.state = 'off'
      else if (service === 'turn_on') next.state = 'idle'
      else if (service === 'media_play') next.state = 'playing'
      else if (service === 'media_pause') next.state = 'paused'
      else if (service === 'media_play_pause') next.state = next.state === 'playing' ? 'paused' : 'playing'
      else if (service === 'media_stop') next.state = 'idle'
      else if (service === 'volume_set' && typeof data.volume_level === 'number') a.volume_level = data.volume_level
      else if (service === 'volume_mute' && typeof data.is_volume_muted === 'boolean') a.is_volume_muted = data.is_volume_muted
      else if (service === 'select_source' && typeof data.source === 'string') a.source = data.source
      else if (service === 'select_sound_mode' && typeof data.sound_mode === 'string') a.sound_mode = data.sound_mode
      else if (service === 'shuffle_set' && typeof data.shuffle === 'boolean') a.shuffle = data.shuffle
      else if (service === 'repeat_set' && typeof data.repeat === 'string') a.repeat = data.repeat
      else if (service === 'media_seek' && typeof data.seek_position === 'number') {
        a.media_position = data.seek_position
        a.media_position_updated_at = new Date().toISOString()
      }
      return next
    }
    case 'camera': {
      if (service === 'turn_off') next.state = 'off'
      else if (service === 'turn_on') next.state = 'streaming'
      return next
    }
    case 'vacuum': {
      if (service === 'start') next.state = 'cleaning'
      else if (service === 'pause') next.state = 'paused'
      else if (service === 'stop') next.state = 'idle'
      else if (service === 'return_to_base') next.state = 'returning'
      else if (service === 'set_fan_speed' && typeof data.fan_speed === 'string') a.fan_speed = data.fan_speed
      return next
    }
    case 'lawn_mower': {
      if (service === 'start_mowing') next.state = 'mowing'
      else if (service === 'pause') next.state = 'paused'
      else if (service === 'dock') next.state = 'docked'
      return next
    }
    case 'button':
    case 'input_button': {
      if (service === 'press') next.state = new Date().toISOString()
      return next
    }
    case 'number':
    case 'input_number': {
      if (service === 'set_value' && data.value != null) next.state = String(data.value)
      return next
    }
    case 'select':
    case 'input_select': {
      if (service === 'select_option' && typeof data.option === 'string') next.state = data.option
      return next
    }
    case 'text':
    case 'input_text': {
      if (service === 'set_value' && typeof data.value === 'string') next.state = data.value
      return next
    }
  }
  return next
}

function StyleSwitch() {
  const [style, setStyle] = useState<UiStyle>(uiStyle)
  useEffect(() => {
    const sync = () => setStyle(uiStyle())
    addEventListener('pascal-theme', sync)
    return () => removeEventListener('pascal-theme', sync)
  }, [])
  return (
    <div
      role="group"
      aria-label="Interface style"
      className="pointer-events-auto flex h-10 items-center gap-1 rounded-full border border-border/60 bg-background/95 p-1 text-foreground shadow-elevation-4 backdrop-blur-xl"
    >
      {([
        { id: 'solid', label: 'Solid', Icon: Square },
        { id: 'glass', label: 'Glass', Icon: Sparkles },
      ] as const).map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={style === id}
          onClick={() => chooseUiStyle(id)}
          className={`flex h-8 items-center gap-1.5 rounded-full px-3 font-medium text-xs transition-colors ${
            style === id ? 'bg-foreground text-background shadow' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Icon aria-hidden="true" className="h-3.5 w-3.5" />
          {label}
        </button>
      ))}
    </div>
  )
}

function RoomsHarness() {
  const [entities, setEntities] = useState<HassEntities>(INITIAL_ENTITIES)
  const [open, setOpen] = useState(true)
  const [note, setNote] = useState<string | null>(null)

  const call = useCallback(async (domain: string, service: string, data: ServiceCall['data']) => {
    setEntities((prev) => {
      const current = prev[data.entity_id]
      if (!current) return prev
      return { ...prev, [data.entity_id]: applyService(current, domain, service, data) }
    })
    setNote(`${domain}.${service} → ${data.entity_id}`)
    return true
  }, [])

  return (
    <main
      className="relative flex h-full items-center justify-center overflow-hidden bg-background text-foreground"
      style={{
        backgroundImage:
          'radial-gradient(circle at 22% 24%, color-mix(in srgb, #f59e0b 14%, transparent), transparent 46%), radial-gradient(circle at 78% 72%, color-mix(in srgb, #3b82f6 14%, transparent), transparent 48%), linear-gradient(to right, color-mix(in srgb, var(--foreground) 5%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--foreground) 5%, transparent) 1px, transparent 1px)',
        backgroundSize: '100% 100%, 100% 100%, 40px 40px, 40px 40px',
      }}
    >
      {/* Stand-in 3D floor-plan silhouette so glass refraction shows behind the floating window. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 800 520"
        className="pointer-events-none"
        style={{ color: 'var(--foreground)', maxHeight: '75%', maxWidth: '85%', opacity: 0.7 }}
      >
        <g transform="translate(80, 60)" fill="none" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.28">
          <polygon points="100,190 360,70 610,170 350,290" fill="currentColor" fillOpacity="0.05" />
          <polygon points="100,190 100,110 360,-10 360,70" fill="currentColor" fillOpacity="0.03" />
          <polygon points="360,70 360,-10 610,90 610,170" fill="currentColor" fillOpacity="0.06" />
          <line x1="230" y1="130" x2="480" y2="230" />
          <line x1="360" y1="150" x2="230" y2="210" />
          <circle cx="240" cy="175" r="46" fill="#ffbe6b" fillOpacity="0.22" stroke="none" />
          <circle cx="440" cy="170" r="42" fill="#966eff" fillOpacity="0.22" stroke="none" />
        </g>
      </svg>

      {/* Corner placeholder panels matching the real viewer's Devices, Explore and bottom-left pill. */}
      <aside
        aria-hidden="true"
        className="pointer-events-none absolute top-4 left-4 flex w-72 flex-col overflow-hidden rounded-2xl border border-border/60 bg-background/90 shadow-lg backdrop-blur"
      >
        <header className="grid gap-1 border-border/60 border-b px-4 py-3">
          <b className="flex items-center gap-2 font-semibold leading-snug">
            <HomeAssistantLogo />
            <span>Sample home</span>
          </b>
          <span className="font-mono text-[10px] text-muted-foreground">By Pascal</span>
        </header>
        <div className="grid gap-1.5 p-3">
          {['Lounge pendant', 'Studio lamp', 'Lounge air conditioner', 'Front door lock'].map((label) => (
            <div key={label} className="flex items-center justify-between rounded-xl bg-foreground/5 px-3 py-2 text-muted-foreground text-xs">
              <span>{label}</span>
              <span className="size-2 rounded-full bg-foreground/20" />
            </div>
          ))}
        </div>
      </aside>

      <aside
        aria-hidden="true"
        className="ui-glass corner-smooth pointer-events-none absolute top-4 right-4 flex w-64 flex-col gap-3 overflow-hidden rounded-[20px] p-4 text-foreground"
      >
        <span className="ui-eyebrow ui-eyebrow-rule">Plan</span>
        <div className="ui-drafting-plate rounded-xl border border-border/60" style={{ height: '7rem' }} />
        <div className="grid gap-1">
          <span className="ui-eyebrow ui-eyebrow-rule">Rooms</span>
          {AREAS.map((a) => (
            <div key={a.id} className="flex items-center justify-between rounded-full px-2.5 py-1 text-muted-foreground text-xs">
              <span>{a.name}</span>
              <span className="font-mono text-[10px]">24 m²</span>
            </div>
          ))}
        </div>
      </aside>

      <div className="pointer-events-none absolute bottom-4 left-4 flex items-center gap-2 rounded-full border border-border/60 bg-background/95 px-4 py-1.5 text-sm shadow-lg backdrop-blur">
        <i className="size-2 rounded-full bg-[#3ddc97]" />
        <span className="text-muted-foreground">Home Assistant</span>
        <b className="font-medium">24 linked</b>
      </div>

      {/* Harness status toast (visible behind the window when testing actions or "Show on plan"). */}
      {note && (
        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-full border border-border/60 bg-background/95 px-3 py-1 font-mono text-muted-foreground text-xs shadow-lg backdrop-blur">
          {note}
        </div>
      )}

      {/* Bottom-right harness toolbar: reopen Rooms, Solid/Glass toggle and Light/Dark switch. */}
      <div className="fixed right-4 bottom-4 z-50 flex flex-wrap items-center justify-end gap-2 sm:right-6 sm:bottom-6">
        {!open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="corner-smooth pointer-events-auto flex h-10 items-center gap-2 rounded-full border border-border/60 bg-background/95 px-4 font-medium text-foreground text-xs shadow-elevation-4 backdrop-blur-xl transition-colors hover:bg-background"
          >
            <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />
            Rooms
          </button>
        )}
        <StyleSwitch />
        <ThemeSwitch />
      </div>

      {open && (
        <RoomGrid
          areaOf={INITIAL_AREA_OF}
          areaPairings={PAIRINGS}
          areas={AREAS}
          call={call}
          entities={entities}
          onClose={() => setOpen(false)}
          onShowRoom={(roomId) => setNote(`Show on plan: ${roomId}`)}
        />
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<RoomsHarness />)
