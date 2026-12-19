import { useMemo } from 'react'
import { rootPayload, type JsonObject } from '@core/codec'
import { includeVariantEntities } from '@core/edit'
import {
  excludedRows,
  excludedTakeover,
  excludedTakeoverMessage,
  type VariantDef
} from '@core/variants'
import { useDocuments, type CommandResult, type OpenDocument } from '../store/documents'
import { deleteSelection } from '../store/selection-actions'
import { RemoveButton } from './FormParts'
import { SMALL_BUTTON } from './form-styles'

/**
 * Entities a variant leaves out (docs/spec/10-variants.md § Excluded
 * entities): excluding the selection, the picked excluded entities, and the
 * list in the Parameters section.
 */

type Run = (result: CommandResult) => void

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * Includes the exclusions at `at` again, unless an orphan exclusion would
 * then exclude one of those entities instead.
 */
function useInclude(
  base: JsonObject | undefined,
  variant: VariantDef | undefined,
  onResult: Run
): (at: readonly number[]) => void {
  const runCommand = useDocuments((s) => s.runCommand)
  return (at) => {
    const before = variant?.excluded ?? []
    const orphan =
      base &&
      excludedTakeover(
        base,
        before,
        before.filter((_, i) => !at.includes(i))
      )
    if (orphan) onResult({ ok: false, message: excludedTakeoverMessage(orphan) })
    else onResult(runCommand(includeVariantEntities, { at }))
  }
}

/** Leaves the selected entities out of the variant; Delete does the same. */
export function ExcludeFromVariant({
  count,
  onResult
}: Readonly<{ count: number; onResult: Run }>): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 px-3 pt-2 text-[12px]">
      <button
        type="button"
        className="btn px-1.5 py-0"
        onClick={() => onResult(deleteSelection())}
        title="Leave the selection out of this variant (Del). The base keeps it."
        data-testid="variant-exclude"
      >
        Exclude from variant
      </button>
      <span className="text-[11px] text-ink-muted">{plural(count, 'entity', 'entities')}</span>
    </div>
  )
}

/** The excluded entities picked on the canvas or in the list, with Include again. */
export function ExcludedPicked({
  doc,
  picked,
  onResult
}: Readonly<{ doc: OpenDocument; picked: readonly number[]; onResult: Run }>): React.JSX.Element {
  const base = doc.base ? rootPayload(doc.base.envelope) : undefined
  const variant = doc.links.variant
  const include = useInclude(base, variant, onResult)
  const rows = useMemo(
    () => (base && variant ? excludedRows(base, variant).rows : []),
    [base, variant]
  )
  const chosen = rows.filter((r) => picked.includes(r.index))
  return (
    <div className="p-3 text-[12px]" data-testid="variant-excluded-picked">
      <p className="m-0">
        {plural(chosen.length, 'excluded entity', 'excluded entities')}
        <span className="text-ink-muted"> (not in this variant)</span>
      </p>
      <ul className="m-0 my-1 pl-0">
        {chosen.map((row) => (
          <li key={row.index} className="list-none truncate text-ink-muted">
            {row.title}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn px-1.5 py-0"
        disabled={chosen.length === 0}
        onClick={() => include(chosen.map((r) => r.at))}
        data-testid="variant-include-picked"
      >
        Include again
      </button>
    </div>
  )
}

/** Every excluded entity; a click picks it, × includes it again. */
export function VariantExcludedList({
  base,
  variant,
  onResult
}: Readonly<{ base: JsonObject; variant: VariantDef; onResult: Run }>): React.JSX.Element | null {
  const { rows } = useMemo(() => excludedRows(base, variant), [base, variant])
  const pick = useDocuments((s) => s.pickExcluded)
  const include = useInclude(base, variant, onResult)
  if (rows.length === 0) return null
  return (
    <>
      <div className="panel-title mt-2">Excluded entities ({rows.length})</div>
      <ul className="m-0 px-3 text-[12px]" data-testid="variant-excluded">
        {rows.map((row) => (
          <li
            key={row.index}
            className="flex list-none items-center gap-1 py-px"
            data-testid="variant-excluded-row"
          >
            <button
              type="button"
              className="min-w-0 flex-1 truncate rounded px-1 text-left hover:bg-white/5"
              onClick={() => pick([row.index])}
              title="Pick this entity on the canvas"
              data-testid="variant-excluded-select"
            >
              {row.title}
            </button>
            <RemoveButton
              label={`Include ${row.title} again`}
              onClick={() => include([row.at])}
              testId="variant-include"
            />
          </li>
        ))}
      </ul>
    </>
  )
}

/** Exclusions whose entity is no longer in the base: they can only be removed. */
export function ExcludedOrphans({
  base,
  variant,
  onResult
}: Readonly<{ base: JsonObject; variant: VariantDef; onResult: Run }>): React.JSX.Element {
  const { orphans } = useMemo(() => excludedRows(base, variant), [base, variant])
  const runCommand = useDocuments((s) => s.runCommand)
  return (
    <>
      {orphans.map((orphan) => (
        <div
          key={`excluded-${orphan.at}`}
          className="flex items-center gap-1"
          data-testid="variant-excluded-orphan"
        >
          <span className="min-w-0 flex-1 truncate" title={`${orphan.title} (excluded)`}>
            {orphan.title} <span className="text-ink-muted">(excluded)</span>
          </span>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() =>
              onResult(runCommand(includeVariantEntities, { at: [orphan.at], orphan: true }))
            }
            data-testid="variant-excluded-orphan-remove"
          >
            Remove
          </button>
        </div>
      ))}
    </>
  )
}
