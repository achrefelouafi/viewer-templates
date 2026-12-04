import { mdiHomeAssistant } from '@mdi/js'
import { MdiIcon } from './controls/MdiIcon'

/** Home Assistant's blue, from its brand guidelines. */
export const HOME_ASSISTANT_BLUE = '#18BCF2'

/** The Home Assistant logo (Material Design Icons' `home-assistant`), in its blue. */
export function HomeAssistantLogo({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 ${className ?? ''}`} style={{ color: HOME_ASSISTANT_BLUE }}>
      <MdiIcon path={mdiHomeAssistant} size={size} />
    </span>
  )
}

/**
 * The full-screen loader while the project is read and its 3D scene prepared: the Home Assistant
 * logo, breathing, with a soft ring going out from it. Laid out as Pascal's `SceneLoader`.
 */
export function HomeLoader() {
  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center bg-background backdrop-blur-md">
      <div className="relative grid size-20 place-items-center">
        <span aria-hidden="true" className="ha-loader-ring absolute inset-0 rounded-full" style={{ borderColor: HOME_ASSISTANT_BLUE }} />
        <HomeAssistantLogo size={56} className="ha-loader-logo" />
      </div>
    </div>
  )
}
