import { type SettingsOption, SettingsOptions, SettingsRow, SettingsSection, type ViewerSettingsHandle } from '../pascal-react'
import {
  type AnimationSettings,
  DEFAULT_PAPER_COLOR,
  PAPER_COLOR_LABELS,
  PAPER_COLORS,
  type PaperColor,
  paperColorOf,
  withPaperColor,
} from './blueprint'

const PAPER_OPTIONS: readonly SettingsOption<PaperColor>[] = PAPER_COLORS.map((value) => ({
  value,
  label: PAPER_COLOR_LABELS[value],
}))

/**
 * The Customize panel's Blueprint section: the paper plan the animation unfolds, in the classic
 * white or as a blue blueprint with white lines. A change replays a Blueprint run under way.
 */
export function BlueprintSettings({ settings }: {
  settings: ViewerSettingsHandle<AnimationSettings>
}) {
  const paper = paperColorOf(settings.value)

  return (
    <SettingsSection description="The paper plan that unfolds on each floor in the Blueprint animation." title="Blueprint animation">
      <SettingsRow
        hint="Shows the next time Blueprint plays, or at once while it plays."
        label="Paper"
        value={paper === DEFAULT_PAPER_COLOR ? `${PAPER_COLOR_LABELS[paper]} (default)` : PAPER_COLOR_LABELS[paper]}
      >
        <SettingsOptions<PaperColor>
          label="Blueprint paper"
          onChange={(next) => {
            if (next !== paper) settings.set((current) => withPaperColor(current, next))
          }}
          options={PAPER_OPTIONS}
          value={paper}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
