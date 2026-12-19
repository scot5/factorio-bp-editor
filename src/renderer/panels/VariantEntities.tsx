import { useMemo } from 'react'
import { rootPayload, type JsonObject } from '@core/codec'
import { clearVariantEntity } from '@core/edit'
import {
  entityRows,
  entityTakeover,
  takeoverMessage,
  type EntityOrphanRow,
  type EntityRow,
  type VariantDef
} from '@core/variants'
import { textKeys } from '../components/keys'
import { useDocuments, type CommandResult, type OpenDocument } from '../store/documents'
import { RemoveButton } from './FormParts'
import { SMALL_BUTTON } from './form-styles'

/**
 * Entity settings a variant has its own value for (docs/spec/10-variants.md
 * § Entity settings): on the selected entity, and as a list in the Parameters
 * section. They are set with the entity's ordinary forms.
 */

type Run = (result: CommandResult) => void

/** Drops own settings (one, or all of an entity), unless an orphan would take their place. */
function useInherit(
  base: JsonObject,
  variant: VariantDef,
  onResult: Run
): (row: EntityRow, setting?: number) => void {
  const runCommand = useDocuments((s) => s.runCommand)
  return (row, setting) => {
    const items = variant.entities ?? []
    const last = setting === undefined || row.settings.length === 1
    const orphan = last
      ? entityTakeover(
          base,
          items,
          items.filter((_, i) => i !== row.at)
        )
      : undefined
    if (orphan) {
      onResult({ ok: false, message: takeoverMessage(orphan) })
      return
    }
    const label = setting === undefined ? undefined : row.settings[setting]?.label
    onResult(
      runCommand(clearVariantEntity, {
        at: row.at,
        ...(setting === undefined ? {} : { setting }),
        title: label ? `${label} of ${row.title}` : `the settings of ${row.title}`
      })
    )
  }
}

/** The selected entity's own settings, each with a button to follow the base again. */
export function EntityOwnSettings({
  doc,
  index,
  onResult
}: Readonly<{
  doc: OpenDocument
  /** The entity's index in the blueprint. */
  index: number
  onResult: Run
}>): React.JSX.Element | null {
  if (!doc.base || !doc.links.variant) return null
  return (
    <OwnSettings
      base={rootPayload(doc.base.envelope)}
      variant={doc.links.variant}
      index={index}
      onResult={onResult}
    />
  )
}

function OwnSettings({
  base,
  variant,
  index,
  onResult
}: Readonly<{
  base: JsonObject
  variant: VariantDef
  index: number
  onResult: Run
}>): React.JSX.Element {
  const { rows } = useMemo(() => entityRows(base, variant), [base, variant])
  const inherit = useInherit(base, variant, onResult)
  const row = rows.find((r) => r.index === index)
  return (
    <div className="px-3 pb-2 text-[12px]" data-testid="variant-entity-settings">
      {!row && (
        <p className="m-0 text-[11px] text-ink-muted">
          All settings follow the base. A setting you change here is this variant’s own.
        </p>
      )}
      {row && (
        <>
          <p className="m-0 text-[11px] text-ink-muted">This variant’s own:</p>
          <ul className="m-0 pl-0">
            {row.settings.map((setting, i) => (
              <li
                key={setting.label}
                className="flex list-none items-center gap-1 py-px"
                data-testid="variant-entity-setting"
              >
                <span className="min-w-0 flex-1 truncate" title={setting.text}>
                  {setting.label} <span className="text-ink-muted">({setting.text})</span>
                </span>
                <RemoveButton
                  label={`Inherit ${setting.label} from the base`}
                  onClick={() => inherit(row, i)}
                  testId="variant-entity-inherit"
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/** Every entity with own settings; a click selects it. */
export function VariantEntityList({
  base,
  variant,
  onResult
}: Readonly<{ base: JsonObject; variant: VariantDef; onResult: Run }>): React.JSX.Element | null {
  const { rows } = useMemo(() => entityRows(base, variant), [base, variant])
  const select = useDocuments((s) => s.select)
  const pick = useDocuments((s) => s.pickExcluded)
  const inherit = useInherit(base, variant, onResult)
  if (rows.length === 0) return null
  return (
    <>
      <div className="panel-title mt-2">Own entity settings ({rows.length})</div>
      <ul className="m-0 px-3 text-[12px]" data-testid="variant-entities">
        {rows.map((row) => (
          <li
            key={row.baseIndex}
            className="flex list-none items-start gap-1 py-px"
            data-testid="variant-entity-row"
          >
            <button
              type="button"
              className="min-w-0 flex-1 rounded px-1 text-left hover:bg-white/5"
              // An excluded entity is picked: it is drawn faded (10 § Excluded entities).
              onClick={() =>
                row.index === undefined ? pick([row.baseIndex]) : select([row.index])
              }
              title={row.index === undefined ? 'Excluded from this variant' : 'Select this entity'}
              data-testid="variant-entity-select"
            >
              <span className="block truncate">
                {row.title}
                {row.index === undefined && <span className="text-ink-muted"> (excluded)</span>}
              </span>
              {textKeys(row.settings.map((s) => `${s.label}: ${s.text}`)).map(({ key, text }) => (
                <span key={key} className="block truncate text-[11px] text-ink-muted">
                  {text}
                </span>
              ))}
            </button>
            <RemoveButton
              label={`Inherit all settings of ${row.title} from the base`}
              onClick={() => inherit(row)}
              testId="variant-entity-inherit-all"
            />
          </li>
        ))}
      </ul>
    </>
  )
}

/** Own settings whose entity is no longer in the base: they can only be removed. */
export function EntityOrphanView({
  orphan,
  onResult
}: Readonly<{ orphan: EntityOrphanRow; onResult: Run }>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  return (
    <div className="flex items-center gap-1" data-testid="variant-entity-orphan">
      <span className="min-w-0 flex-1 truncate" title={`${orphan.title} (${orphan.detail})`}>
        {orphan.title} <span className="text-ink-muted">({orphan.detail})</span>
      </span>
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={() =>
          onResult(
            runCommand(clearVariantEntity, { at: orphan.at, title: orphan.title, orphan: true })
          )
        }
        data-testid="variant-entity-orphan-remove"
      >
        Remove
      </button>
    </div>
  )
}
