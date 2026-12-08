import { useState } from 'react'
import type { CommandResult, OpenDocument } from '../store/documents'
import {
  closeUpdateChanges,
  previewOf,
  showUpdateChanges,
  updateAll,
  useUpdatePreview
} from '../store/subbp-changes'
import { useStaleIds } from '../store/subbp-sources'

const subBlueprints = (n: number): string => (n === 1 ? '1 sub-blueprint' : `${n} sub-blueprints`)

const staleText = (n: number): string =>
  `${subBlueprints(n)} ${n === 1 ? 'is' : 'are'} out of date.`

const previewText = (n: number): string =>
  `Updating ${subBlueprints(n)}: green added, yellow changed, red removed.`

/**
 * The out-of-date bar above the canvas (docs/spec/11-sub-blueprints.md § Out
 * of date): how many of the shown blueprint's instances are out of date, with
 * Update all and Show changes. While the changes show, it says how to read
 * them and offers Back.
 */
export function SubbpStaleBar({
  doc,
  hidden = false,
  onResult
}: Readonly<{
  doc: OpenDocument | undefined
  /** Hidden while an agent proposal is previewed. */
  hidden?: boolean
  onResult(result: CommandResult): void
}>): React.JSX.Element | null {
  const stale = useStaleIds(doc)
  const preview = previewOf(
    useUpdatePreview((s) => s.preview),
    doc
  )
  const [busy, setBusy] = useState(false)
  if (hidden || (!stale.size && !preview)) return null
  const ids = preview?.ids ?? [...stale]

  const run = async (action: () => Promise<CommandResult>): Promise<void> => {
    setBusy(true)
    try {
      onResult(await action())
    } catch (error) {
      onResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded border border-accent/60 bg-panel/90 px-2 py-1 text-[11px]"
      data-testid="subbp-stale-bar"
    >
      <span>{preview ? previewText(ids.length) : staleText(ids.length)}</span>
      <button
        className="btn px-1.5 py-0"
        disabled={busy}
        onClick={() => void run(() => updateAll(ids))}
        data-testid="subbp-update-all"
      >
        Update all
      </button>
      {preview ? (
        <button
          className="btn px-1.5 py-0"
          disabled={busy}
          onClick={closeUpdateChanges}
          data-testid="subbp-changes-close"
        >
          Back
        </button>
      ) : (
        <button
          className="btn px-1.5 py-0"
          disabled={busy}
          onClick={() => void run(() => showUpdateChanges(ids))}
          data-testid="subbp-show-changes"
        >
          Show changes
        </button>
      )}
    </div>
  )
}
