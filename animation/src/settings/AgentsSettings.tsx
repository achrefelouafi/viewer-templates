import { SettingsRow, SettingsSection, type ViewerSettingsHandle } from '../pascal-react'
import { type AnimationSettings, CURSORS_MAX, CURSORS_MIN, cursorsOf, DEFAULT_CURSORS, withCursors } from './blueprint'

/**
 * The Customize panel's Agents section: how many cursors build the house in the Agents animation.
 * Visitors get what is saved here and never choose it themselves. A change replays an Agents run
 * under way once the slider comes to rest.
 */
export function AgentsSettings({ settings }: {
  settings: ViewerSettingsHandle<AnimationSettings>
}) {
  const cursors = cursorsOf(settings.value)
  const share = `${((cursors - CURSORS_MIN) / (CURSORS_MAX - CURSORS_MIN)) * 100}%`

  return (
    <SettingsSection description="The crew of cursors that draws and builds the house in the Agents animation." title="Agents animation">
      <SettingsRow
        hint="Shows the next time Agents plays, or at once while it plays."
        label="Cursors"
        value={cursors === DEFAULT_CURSORS ? `${cursors} (default)` : `${cursors}`}
      >
        <input
          aria-label="Number of cursors"
          className="anim-scrub w-full cursor-pointer"
          max={CURSORS_MAX}
          min={CURSORS_MIN}
          onChange={(event) => {
            const next = Number(event.target.value)
            if (next !== cursors) settings.set((current) => withCursors(current, next))
          }}
          step={1}
          style={{ ['--anim-accent' as string]: '#4c8dff', ['--anim-progress' as string]: share }}
          type="range"
          value={cursors}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
