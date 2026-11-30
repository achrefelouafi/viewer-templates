import { type SettingsOption, SettingsOptions, SettingsRow, SettingsSection, type ViewerSettingsHandle } from '../pascal-react'
import {
  type AnimationSettings,
  CURSORS_MAX,
  CURSORS_MIN,
  cursorColorOf,
  cursorsOf,
  DEFAULT_CURSOR_COLOR,
  DEFAULT_CURSORS,
  withCursorColor,
  withCursors,
} from './blueprint'

type ColorMode = 'mixed' | 'one'

const COLOR_MODES: readonly SettingsOption<ColorMode>[] = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'one', label: 'One colour' },
]

/**
 * The Customize panel's Agents section: how many cursors build the house in the Agents animation,
 * and their colours (each its own, or all one colour the manager picks). Visitors get what is
 * saved here and never choose it themselves. A change replays an Agents run under way once the
 * control comes to rest.
 */
export function AgentsSettings({ settings }: {
  settings: ViewerSettingsHandle<AnimationSettings>
}) {
  const cursors = cursorsOf(settings.value)
  const color = cursorColorOf(settings.value)
  const mode: ColorMode = color ? 'one' : 'mixed'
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
          style={{ ['--anim-accent' as string]: color ?? DEFAULT_CURSOR_COLOR, ['--anim-progress' as string]: share }}
          type="range"
          value={cursors}
        />
      </SettingsRow>
      <SettingsRow
        hint="Mixed gives each cursor a colour of its own; One colour paints the whole crew in the colour you pick."
        label="Cursor colours"
        value={color ? color.toUpperCase() : 'Mixed (default)'}
      >
        <SettingsOptions<ColorMode>
          label="Cursor colours"
          onChange={(next) => {
            if (next === mode) return
            settings.set((current) => withCursorColor(current, next === 'one' ? DEFAULT_CURSOR_COLOR : null))
          }}
          options={COLOR_MODES}
          value={mode}
        />
        {color && (
          <label className="flex items-center gap-2.5 text-xs">
            <input
              aria-label="Cursor colour"
              className="h-8 w-12 shrink-0 cursor-pointer rounded-md border border-[var(--glass-border)] bg-transparent p-0.5"
              onChange={(event) => {
                const next = event.target.value
                if (next.toLowerCase() !== color) settings.set((current) => withCursorColor(current, next))
              }}
              type="color"
              value={color}
            />
            <span className="text-[var(--glass-muted)]">Pick the crew's colour</span>
          </label>
        )}
      </SettingsRow>
    </SettingsSection>
  )
}
