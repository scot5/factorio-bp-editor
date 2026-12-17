import type { OpenDocument } from '../store/documents'
import { openEntry } from '../store/library'

/**
 * The bar above the canvas of a variant document (docs/spec/10-variants.md
 * § Editing a variant): its entities come from the base, so the canvas is
 * read-only, with a way to open the base.
 */
export function VariantBar({
  doc,
  hidden = false,
  onResult
}: Readonly<{
  /** The document on screen; the bar shows only for a variant. */
  doc: OpenDocument | undefined
  /** Hidden while something else is previewed on the canvas. */
  hidden?: boolean
  onResult(message: string | null): void
}>): React.JSX.Element | null {
  const base = doc?.base
  if (!base || hidden) return null
  return (
    <div
      className="absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded border border-edge bg-panel/90 px-2 py-1 text-[11px]"
      data-testid="variant-bar"
    >
      <span>
        This is a variant of {base?.title ?? 'a blueprint'}. Settings you change and entities you
        exclude are its own; edit the base to add or move entities.
      </span>
      {base && (
        <button
          className="btn px-1.5 py-0"
          onClick={() => void openEntry(base.id).then((r) => onResult(r.ok ? null : r.message))}
          data-testid="variant-open-base"
        >
          Open base
        </button>
      )}
    </div>
  )
}
