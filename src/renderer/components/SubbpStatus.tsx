import { useSubbpView } from '../store/subbp'
import type { PasteState } from '../store/tool'

/**
 * Status bar parts for sub-blueprints and paste (docs/spec/11-sub-blueprints.md
 * § Canvas and UI): what is in hand, and the outline toggle.
 */

const entities = (n: number): string => (n === 1 ? '1 entity' : `${n} entities`)

/** What the paste tool holds: the clipboard, or a sub-blueprint to place. */
export function PasteStatus({ paste }: Readonly<{ paste: PasteState }>): React.JSX.Element {
  return (
    <span className="text-accent" data-testid="tool-status">
      {paste.instance
        ? `Placing ${paste.instance.title} as a sub-blueprint · click places · Shift+click asks for parameters · R rotates · F / G flip · Esc stops`
        : `Pasting ${entities(paste.clip.entities?.length ?? 0)} · click pastes · R rotates · F / G flip · Esc stops`}
    </span>
  )
}

/** View › Sub-blueprint outlines, shown when the blueprint has instances. */
export function OutlinesToggle({ count }: Readonly<{ count: number }>): React.JSX.Element | null {
  const shown = useSubbpView((s) => s.outlines)
  if (count === 0) return null
  return (
    <label
      className="flex cursor-pointer items-center gap-1"
      title="Show sub-blueprint outlines on the canvas"
    >
      <input
        type="checkbox"
        checked={shown}
        onChange={() => useSubbpView.getState().toggleOutlines()}
        data-testid="subbp-outlines-toggle"
      />
      <span>{count === 1 ? '1 sub-blueprint' : `${count} sub-blueprints`}</span>
    </label>
  )
}
