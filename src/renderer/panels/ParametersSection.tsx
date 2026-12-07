import { useMemo, useState } from 'react'
import { rootPayload, type JsonObject } from '@core/codec'
import {
  assignOrphan,
  clearVariantValue,
  iconsOf,
  parameterValueChoices,
  parameterValueKey,
  parameterValueOfKey,
  setVariantMeta,
  setVariantValue,
  type Choice,
  type SignalValue,
  type VariantIcons
} from '@core/edit'
import { variantsOf } from '@core/library'
import type { EnvelopeNode } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import {
  inheritBlocker,
  isPlaceholder,
  orphanText,
  parametersOf,
  parameterTitle,
  resolveEnvelope,
  variantRows,
  type BaseParameter,
  type OrphanRow,
  type ParameterRow,
  type VariantDef,
  type VariantSignal
} from '@core/variants'
import { EditableText } from '../components/EditableText'
import { textKeys } from '../components/keys'
import { NewVariantDialog } from '../components/NewVariantDialog'
import { NumberField } from '../components/NumberField'
import { VariantBookDialog } from '../components/VariantBookDialog'
import { useAssets } from '../store/assets'
import { useDocuments, type CommandResult, type OpenDocument } from '../store/documents'
import { useLibrary } from '../store/library'
import { Check, NameField, QualitySelect, RemoveButton } from './FormParts'
import { SELECT, SMALL_BUTTON } from './form-styles'
import { IconSlots } from './ItemForms'

/**
 * The Parameters section of the inspector (docs/spec/10-variants.md § Editing
 * a variant). In a variant document: one row per base parameter with the
 * variant's value (empty inherits the base's), orphans, label, description and
 * icons, and the warnings. In a parametrised blueprint: the parameters
 * read-only, and New variant for a library blueprint.
 */

/** Circuit values are 32-bit signed integers. */
const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

type Run = (result: CommandResult) => void

export function ParametersSection({
  doc,
  node,
  onResult
}: Readonly<{ doc: OpenDocument; node: EnvelopeNode; onResult: Run }>): React.JSX.Element | null {
  const variant = doc.links.variant
  if (doc.base && variant)
    return (
      <VariantParameters
        doc={doc}
        base={rootPayload(doc.base.envelope)}
        variant={variant}
        onResult={onResult}
      />
    )
  return <BaseParameters doc={doc} node={node} />
}

function BaseParameters({
  doc,
  node
}: Readonly<{ doc: OpenDocument; node: EnvelopeNode }>): React.JSX.Element | null {
  const [asking, setAsking] = useState(false)
  const [exporting, setExporting] = useState(false)
  const parameters = useMemo(() => parametersOf(node.payload), [node.payload])
  // A library blueprint can be a base (10 § Variant definition); a blueprint in a book not yet.
  const canBeBase = doc.libraryId !== undefined && doc.kind === 'blueprint'
  const hasVariants = useLibrary(
    (s) => canBeBase && doc.libraryId !== undefined && variantsOf(s.index, doc.libraryId).length > 0
  )
  if (parameters.length === 0 && !canBeBase) return null
  return (
    <>
      <div className="panel-title mt-2">Parameters</div>
      <div className="space-y-1 px-3 text-[12px]" data-testid="parameters-section">
        {parameters.length === 0 && <p className="m-0 text-ink-muted">No parameters.</p>}
        {parameters.map((p) => (
          <div
            key={p.index}
            className="flex items-baseline justify-between gap-2"
            data-testid="parameter-row"
          >
            <span className="truncate">{parameterTitle(p)}</span>
            <BaseValue parameter={p} />
          </div>
        ))}
        {canBeBase && (
          <button
            type="button"
            className="btn mt-1"
            onClick={() => setAsking(true)}
            title="A copy of this blueprint with other parameter values, which follows its changes"
            data-testid="parameters-new-variant"
          >
            New variant
          </button>
        )}
        {hasVariants && (
          <button
            type="button"
            className="btn mt-1 ml-1"
            onClick={() => setExporting(true)}
            title="One book with this blueprint and its variants, as saved in the library"
            data-testid="parameters-export-variants"
          >
            Export with variants
          </button>
        )}
      </div>
      {asking && doc.libraryId && (
        <NewVariantDialog base={doc.libraryId} title={doc.title} onClose={() => setAsking(false)} />
      )}
      {exporting && doc.libraryId && (
        <VariantBookDialog base={doc.libraryId} onClose={() => setExporting(false)} />
      )}
    </>
  )
}

/** The base's value of a parameter, as text. */
function BaseValue({ parameter: p }: Readonly<{ parameter: BaseParameter }>): React.JSX.Element {
  let text: string
  if (p.type === 'number') text = p.formula ? `${p.number ?? ''} = ${p.formula}` : (p.number ?? '')
  else if (p.id === undefined || isPlaceholder(p.id)) text = 'asked in game'
  else text = p.asked ? `${p.id} (asked)` : p.id
  return (
    <span className="truncate font-mono text-[11px] text-ink-muted" title={text}>
      {text}
    </span>
  )
}

function VariantParameters({
  doc,
  base,
  variant,
  onResult
}: Readonly<{
  doc: OpenDocument
  base: JsonObject
  variant: VariantDef
  onResult: Run
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const { rows, orphans } = useMemo(() => variantRows(base, variant), [base, variant])
  const warnings = useMemo(
    () =>
      doc.base
        ? (resolveEnvelope(doc.base.envelope, variant, db ?? undefined)?.result.warnings ?? [])
        : [],
    [doc.base, variant, db]
  )
  const choices = useMemo(() => (db ? parameterValueChoices(db) : []), [db])

  return (
    <>
      <div className="panel-title mt-2">Parameters</div>
      <div className="space-y-1.5 px-3 text-[12px]" data-testid="parameters-section">
        {rows.length === 0 && (
          <p className="m-0 text-ink-muted">
            The base has no parameters; this variant can still have its own label, description and
            icons.
          </p>
        )}
        {rows.map((row) => (
          <ValueRow
            // A rebase that puts another parameter at this place remounts the row, so a
            // number still being typed is never stored for the other parameter.
            key={JSON.stringify(row.key)}
            base={base}
            values={variant.values}
            row={row}
            db={db}
            choices={choices}
            onResult={onResult}
          />
        ))}
      </div>
      {orphans.length > 0 && (
        <>
          <div className="panel-title mt-2 text-danger">No longer in the base</div>
          <div className="space-y-1 px-3 text-[12px]" data-testid="variant-orphans">
            {orphans.map((orphan) => (
              <OrphanView key={orphan.at} orphan={orphan} rows={rows} onResult={onResult} />
            ))}
          </div>
        </>
      )}
      <VariantMeta doc={doc} base={base} variant={variant} onResult={onResult} />
      {warnings.length > 0 && (
        <>
          <div className="panel-title mt-2">Warnings ({warnings.length})</div>
          <ul className="mx-3 my-0 space-y-1 pl-0 text-[11px]" data-testid="variant-warnings">
            {textKeys(warnings.map((w) => w.message)).map(({ key, text }) => (
              <li key={key} className="list-none text-accent">
                {text}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function ValueRow({
  row,
  base,
  values,
  db,
  choices,
  onResult
}: Readonly<{
  row: ParameterRow
  base: JsonObject
  values: VariantDef['values']
  db: PrototypeDb | null
  choices: readonly Choice[]
  onResult: Run
}>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  const { parameter: p, title, key, at, value } = row
  const inherit = (): void => {
    if (at === undefined) return
    // An orphan that would match this parameter once it is cleared would replace the base value.
    const blocker = inheritBlocker(base, values, at)
    if (blocker) {
      const other = orphanText(blocker).title
      onResult({
        ok: false,
        message: `“${other}” is no longer in the base but would take ${title}'s place. Assign or remove it first.`
      })
      return
    }
    onResult(runCommand(clearVariantValue, { at, title }))
  }
  const setId = (signal: VariantSignal): void =>
    onResult(
      runCommand(setVariantValue, {
        value: { key, type: 'id', value: signal },
        ...(at === undefined ? {} : { at }),
        title
      })
    )
  const setNumber = (n: number): void =>
    onResult(
      runCommand(setVariantValue, {
        value: { key, type: 'number', value: n },
        ...(at === undefined ? {} : { at }),
        title
      })
    )
  const testId = `parameter-value-${p.index}`

  let field: React.JSX.Element
  if (p.dependent) {
    field = (
      <span className="font-mono text-[11px] text-ink-muted" data-testid={testId}>
        = {p.formula ?? '?'} (computed in game)
      </span>
    )
  } else if (p.type === 'number') {
    field = (
      <NumberField
        value={value?.type === 'number' ? value.value : undefined}
        onCommit={(n) => (n === undefined ? inherit() : setNumber(n))}
        min={INT32_MIN}
        max={INT32_MAX}
        width="w-24"
        placeholder={p.number ?? ''}
        testId={testId}
      />
    )
  } else {
    const signal = value?.type === 'id' ? value.value : undefined
    field = (
      <div className="flex min-w-0 flex-1 gap-1">
        <NameField
          db={db}
          value={signal ? parameterValueKey(signal) : undefined}
          quality={signal?.quality}
          choices={choices}
          onPick={(pick) =>
            pick === undefined
              ? inherit()
              : setId(withQuality(parameterValueOfKey(pick), signal?.quality))
          }
          placeholder={inheritText(p)}
          testId={testId}
        />
        {signal && db && (
          <QualitySelect
            db={db}
            value={signal.quality}
            onChange={(q) => setId(withQuality(signal, q))}
            testId={`${testId}-quality`}
          />
        )}
      </div>
    )
  }

  return (
    <div data-testid="parameter-row" data-index={p.index} data-set={at !== undefined}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium" title={title}>
          {title}
        </span>
        <span className="text-[10px] text-ink-muted">{at === undefined ? 'inherits' : 'set'}</span>
      </div>
      <div className="mt-0.5 flex items-center gap-1">
        {field}
        {at !== undefined && (
          <RemoveButton
            label={`Inherit ${title} from the base`}
            onClick={inherit}
            testId={`parameter-inherit-${p.index}`}
          />
        )}
      </div>
    </div>
  )
}

/** What an inherited id value shows. */
function inheritText(p: BaseParameter): string {
  if (p.id === undefined || isPlaceholder(p.id)) return 'Inherit (asked in game)'
  return `Inherit (${p.id})`
}

/** A value with a quality; normal is left out, as the game writes it. */
function withQuality(signal: VariantSignal, quality: string | undefined): VariantSignal {
  const rest: VariantSignal = signal.type
    ? { type: signal.type, name: signal.name }
    : { name: signal.name }
  return quality && quality !== 'normal' ? { ...rest, quality } : rest
}

function OrphanView({
  orphan,
  rows,
  onResult
}: Readonly<{
  orphan: OrphanRow
  rows: readonly ParameterRow[]
  onResult: Run
}>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  const targets = rows.filter(
    (r) => r.parameter.type === orphan.value.type && !r.parameter.dependent
  )
  const assign = (index: number): void => {
    const row = targets.find((r) => r.parameter.index === index)
    if (!row) return
    onResult(
      runCommand(assignOrphan, {
        at: orphan.at,
        key: row.key,
        ...(row.at === undefined ? {} : { replace: row.at }),
        title: row.title
      })
    )
  }
  return (
    <div className="flex items-center gap-1" data-testid="variant-orphan">
      <span className="min-w-0 flex-1 truncate" title={`${orphan.title} (${orphan.detail})`}>
        {orphan.title} <span className="text-ink-muted">({orphan.detail})</span>
      </span>
      {targets.length > 0 && (
        <select
          className={SELECT}
          value=""
          onChange={(event) => assign(Number(event.target.value))}
          aria-label={`Assign ${orphan.title} to a parameter`}
          data-testid="orphan-assign"
        >
          <option value="" disabled>
            Assign…
          </option>
          {targets.map((r) => (
            <option key={r.parameter.index} value={r.parameter.index}>
              {r.title}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={() =>
          onResult(
            runCommand(clearVariantValue, { at: orphan.at, title: orphan.title, orphan: true })
          )
        }
        data-testid="orphan-remove"
      >
        Remove
      </button>
    </div>
  )
}

/** Label, description and icons: the base's, or the variant's own. */
function VariantMeta({
  doc,
  base,
  variant,
  onResult
}: Readonly<{
  doc: OpenDocument
  base: JsonObject
  variant: VariantDef
  onResult: Run
}>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  const text = (key: 'label' | 'description'): string =>
    typeof base[key] === 'string' ? base[key] : ''
  const setText = (field: 'label' | 'description', value: string | undefined): void =>
    onResult(runCommand(setVariantMeta, { field, value }))
  const setIcons = (value: VariantIcons | undefined): void =>
    onResult(runCommand(setVariantMeta, { field: 'icons', value }))
  // The icons shown now: the base's with the variant's values, or the variant's own.
  const shown = iconsOf({ kind: 'blueprint', path: [], payload: rootPayload(doc.envelope) })

  return (
    <>
      <div className="panel-title mt-2">Label, description and icons</div>
      <div className="space-y-1.5 px-3 text-[12px]" data-testid="variant-meta">
        {(['label', 'description'] as const).map((field) => {
          const own = variant[field]
          return (
            <div key={field}>
              <Check
                checked={own !== undefined}
                label={field === 'label' ? 'Own label' : 'Own description'}
                onChange={(on) => setText(field, on ? text(field) : undefined)}
                testId={`variant-own-${field}`}
              />
              {own === undefined ? (
                <p className="m-0 truncate pl-5 text-ink-muted">{text(field) || '–'}</p>
              ) : (
                <div className="pl-5">
                  <EditableText
                    value={own}
                    multiline={field === 'description'}
                    onCommit={(value) => setText(field, value)}
                    testId={`variant-${field}`}
                  />
                </div>
              )}
            </div>
          )
        })}
        <Check
          checked={variant.icons !== undefined}
          label="Own icons"
          onChange={(on) => setIcons(on ? toVariantIcons(shown) : undefined)}
          testId="variant-own-icons"
        />
      </div>
      {variant.icons !== undefined && (
        <IconSlots
          icons={shown}
          onChange={(icons) => setIcons(toVariantIcons(icons))}
          testId="variant-icons"
          slotTestId="variant-icon"
        />
      )}
    </>
  )
}

/** Icon slots as a definition stores them; no icons at all is `null`. */
function toVariantIcons(slots: readonly (SignalValue | undefined)[]): VariantIcons {
  const icons = slots.flatMap((signal, i) => {
    if (!signal) return []
    const { type, name, quality } = signal
    const value: VariantSignal = {
      ...(type && type !== 'item' ? { type } : {}),
      name,
      ...(quality && quality !== 'normal' ? { quality } : {})
    }
    return [{ index: i + 1, signal: value }]
  })
  return icons.length ? icons : null
}
