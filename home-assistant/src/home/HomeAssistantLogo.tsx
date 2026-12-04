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
