import { useMemo, useState } from 'react'
import { rootPayload, type JsonObject } from '@core/codec'
import {
  addableParameters,
  assignOrphan,
  clearVariantFormula,
  clearVariantName,
  clearVariantRelation,
  clearVariantValue,
  clearVariantVariable,
  iconsOf,
  parameterValueChoices,
  parameterValueKey,
  parameterValueOfKey,
  setVariantFormula,
  setVariantMeta,
  setVariantName,
  setVariantRelation,
  setVariantValue,
  setVariantVariable,
  type Choice,
  type SignalValue,
  type VariantIcons
} from '@core/edit'
import { variantsOf } from '@core/library'
import type { EnvelopeNode } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { computeDependents } from '@core/subbp'
import {
  entityRows,
  formulaInBaseNames,
  inheritBlocker,
  isPlaceholder,
  orphanText,
  parametersOf,
  parameterTitle,
  relationTargets,
  relationText,
  resolveEnvelope,
  resolveVariant,
  rowRelation,
  sameRelation,
  signalText,
  variantRows,
  wholeNumber,
  type BaseParameter,
  type NameOrphanRow,
  type OrphanRow,
  type ParameterRow,
  type Relation,
  type RelationTarget,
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
import { BlueprintParameters } from './BlueprintParameters'
import { Check, NameField, QualitySelect, RemoveButton } from './FormParts'
import { INT32_MAX, INT32_MIN, SELECT, SMALL_BUTTON } from './form-styles'
import { IconSlots } from './ItemForms'
import { useParameterTarget, type ParameterTarget } from './parameter-target'
import { RelationField } from './RelationField'
import { EntityOrphanView, VariantEntityList } from './VariantEntities'
import { ExcludedOrphans, VariantExcludedList } from './VariantExcluded'

/**
 * The Parameters section of the inspector (docs/spec/10-variants.md § Editing
 * a variant). In a variant document: one row per base parameter with the
 * variant's value (empty inherits the base's), orphans, label, description and
 * icons, and the warnings. In an ordinary blueprint: its own parameters
 * (`BlueprintParameters`), and New variant for a library blueprint.
 */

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
  return <BaseParameters doc={doc} node={node} onResult={onResult} />
}

function BaseParameters({
  doc,
  node,
  onResult
}: Readonly<{ doc: OpenDocument; node: EnvelopeNode; onResult: Run }>): React.JSX.Element | null {
  const [asking, setAsking] = useState(false)
  const [exporting, setExporting] = useState(false)
  const parameters = useMemo(() => parametersOf(node.payload), [node.payload])
  // A library blueprint can be a base (10 § Variant definition); a blueprint in a book not yet.
  const canBeBase = doc.libraryId !== undefined && doc.kind === 'blueprint'
  const hasVariants = useLibrary(
    (s) => canBeBase && doc.libraryId !== undefined && variantsOf(s.index, doc.libraryId).length > 0
  )
  const addable = useMemo(() => addableParameters(node.payload), [node.payload])
  if (parameters.length === 0 && addable.length === 0 && !canBeBase) return null
  return (
    <>
      <div className="panel-title mt-2">Parameters</div>
      <div className="space-y-1.5 px-3 text-[12px]" data-testid="parameters-section">
        {parameters.length === 0 && <p className="m-0 text-ink-muted">No parameters.</p>}
        <BlueprintParameters
          blueprint={node.payload}
          instances={doc.links.instances}
          parameters={parameters}
          addable={addable}
          onResult={onResult}
        />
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
  const found = useMemo(() => variantRows(base, variant), [base, variant])
  const entityOrphans = useMemo(() => entityRows(base, variant).orphans, [base, variant])
  const resolved = useMemo(
    () => (doc.base ? resolveEnvelope(doc.base.envelope, variant, db ?? undefined)?.result : null),
    [doc.base, variant, db]
  )
  const warnings = resolved?.warnings ?? []
  const unused = useMemo(() => new Set((resolved?.unused ?? []).map((p) => p.index)), [resolved])

  return (
    <>
      <div className="panel-title mt-2">Parameters</div>
      <RowList
        base={base}
        variant={variant}
        rows={found.rows}
        empty="The base has no parameters; this variant can still have its own entity settings, label, description and icons, and leave entities out."
        unused={unused}
        onResult={onResult}
      />
      <VariantEntityList base={base} variant={variant} onResult={onResult} />
      <VariantExcludedList base={base} variant={variant} onResult={onResult} />
      <Orphans
        found={found}
        more={entityOrphans.length + (resolved?.excludedOrphans.length ?? 0)}
        onResult={onResult}
      >
        {entityOrphans.map((orphan) => (
          <EntityOrphanView key={`entity-${orphan.at}`} orphan={orphan} onResult={onResult} />
        ))}
        <ExcludedOrphans base={base} variant={variant} onResult={onResult} />
      </Orphans>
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

/**
 * The parameters of `base` with the changes `variant` makes, and the changes
 * that no longer match: what a sub-blueprint instance shows (11 § Own
 * parameters), without the rest of a variant.
 */
export function ParameterRows({
  base,
  variant,
  onResult
}: Readonly<{ base: JsonObject; variant: VariantDef; onResult: Run }>): React.JSX.Element {
  const found = useMemo(() => variantRows(base, variant), [base, variant])
  return (
    <>
      <RowList
        base={base}
        variant={variant}
        rows={found.rows}
        empty="The source has no parameters."
        onResult={onResult}
      />
      <Orphans found={found} onResult={onResult} />
    </>
  )
}

function RowList({
  base,
  variant,
  rows,
  empty,
  unused,
  onResult
}: Readonly<{
  base: JsonObject
  variant: VariantDef
  rows: readonly ParameterRow[]
  /** Shown when there are no rows. */
  empty: string
  /** Entries unticked because only excluded entities used them (10 § Excluded entities). */
  unused?: ReadonlySet<number>
  onResult: Run
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const computed = useMemo(
    () => computedDependents(base, variant, rows, db),
    [base, variant, rows, db]
  )
  // Formulas as resolved: a renamed placeholder renames their variables (10 § Resolving step 2).
  const formulas = useMemo(() => resolvedFormulas(base, variant), [base, variant])
  const shown = rows.filter((r) => !r.hidden)
  const hidden = rows.filter((r) => r.hidden)
  const choices = useMemo(() => (db ? parameterValueChoices(db) : []), [db])
  // A settings value cannot take a placeholder (10 § Resolving step 2).
  const settingChoices = useMemo(() => choices.filter((c) => !isPlaceholder(c.name)), [choices])

  return (
    <div className="space-y-1.5 px-3 text-[12px]" data-testid="parameters-section">
      {rows.length === 0 && <p className="m-0 text-ink-muted">{empty}</p>}
      {shown.map((row) => (
        <ValueRow
          // A rebase that puts another parameter at this place remounts the row, so a
          // number still being typed is never stored for the other parameter.
          key={JSON.stringify(row.key)}
          base={base}
          variant={variant}
          row={row}
          rows={rows}
          db={db}
          choices={row.parameter.setting ? settingChoices : choices}
          computed={computed.get(row.parameter.index)}
          formula={formulas.get(row.parameter.index)}
          unused={unused?.has(row.parameter.index) ?? false}
          onResult={onResult}
        />
      ))}
      {hidden.length > 0 && (
        <OtherValues rows={hidden}>
          {hidden.map((row) => (
            <ValueRow
              key={JSON.stringify(row.key)}
              base={base}
              variant={variant}
              row={row}
              rows={rows}
              db={db}
              choices={row.parameter.setting ? settingChoices : choices}
              computed={computed.get(row.parameter.index)}
              formula={formulas.get(row.parameter.index)}
              unused={unused?.has(row.parameter.index) ?? false}
              onResult={onResult}
            />
          ))}
        </OtherValues>
      )}
    </div>
  )
}

/** The changes whose parameter is gone; `children` are `more` of another kind. */
function Orphans({
  found,
  more = 0,
  onResult,
  children
}: Readonly<{
  found: ReturnType<typeof variantRows>
  more?: number
  onResult: Run
  children?: React.ReactNode
}>): React.JSX.Element | null {
  const { origin } = useParameterTarget()
  const { rows, orphans, nameOrphans, variableOrphans, formulaOrphans, relationOrphans } = found
  const ownOrphans = [
    ...nameOrphans.map((orphan) => ({ kind: 'name' as const, orphan })),
    ...variableOrphans.map((orphan) => ({ kind: 'variable' as const, orphan })),
    ...formulaOrphans.map((orphan) => ({ kind: 'formula' as const, orphan })),
    ...relationOrphans.map((orphan) => ({ kind: 'relation' as const, orphan }))
  ]
  if (orphans.length + ownOrphans.length + more === 0) return null
  return (
    <>
      <div className="panel-title mt-2 text-danger">No longer in the {origin}</div>
      <div className="space-y-1 px-3 text-[12px]" data-testid="variant-orphans">
        {orphans.map((orphan) => (
          <OrphanView key={orphan.at} orphan={orphan} rows={rows} onResult={onResult} />
        ))}
        {ownOrphans.map(({ kind, orphan }) => (
          <OwnOrphanView
            key={`${kind}-${orphan.at}`}
            kind={kind}
            orphan={orphan}
            onResult={onResult}
          />
        ))}
        {children}
      </div>
    </>
  )
}

/**
 * What the game would compute for each dependent parameter (10 § Resolving
 * step 4), by row index: the variant resolved without its values for
 * dependents, then the formulas worked out with game data. Empty without it.
 */
function computedDependents(
  base: JsonObject,
  variant: VariantDef,
  rows: readonly ParameterRow[],
  db: PrototypeDb | null
): Map<number, number> {
  const out = new Map<number, number>()
  const dependents = rows.filter((r) => r.parameter.dependent)
  if (!db || dependents.length === 0) return out
  const skip = new Set(dependents.flatMap((r) => (r.at === undefined ? [] : [r.at])))
  const values = variant.values.filter((_, i) => !skip.has(i))
  const { variables, formulas } = variant
  const { blueprint } = resolveVariant(base, { values, variables, formulas })
  // By index: other values may have changed a dependent's literal in the resolved blueprint.
  const resolved = new Map(parametersOf(blueprint).map((p) => [p.index, p]))
  const { values: solved, kept } = computeDependents(blueprint, db)
  const failed = new Set(kept.map((k) => k.parameter.index))
  for (const row of dependents) {
    const index = row.parameter.index
    const literal = wholeNumber(resolved.get(index)?.number)
    if (literal === undefined || failed.has(index)) continue
    // Absent from the replacements: the formula gives the literal itself.
    out.set(index, solved.get(literal) ?? literal)
  }
  return out
}

/** The formula of each entry that has one once the variant is resolved, by index. */
function resolvedFormulas(base: JsonObject, variant: VariantDef): Map<number, string> {
  const { blueprint } = resolveVariant(base, {
    values: variant.values,
    variables: variant.variables,
    formulas: variant.formulas
  })
  return new Map(
    parametersOf(blueprint).flatMap((p): [number, string][] =>
      p.formula === undefined ? [] : [[p.index, p.formula]]
    )
  )
}

/** Rows without a name (and settings values), collapsed until opened. */
function OtherValues({
  rows,
  children
}: Readonly<{ rows: readonly ParameterRow[]; children: React.ReactNode }>): React.JSX.Element {
  const set = rows.filter(
    (r) => r.at !== undefined || r.formulaAt !== undefined || r.relationAt !== undefined
  ).length
  const [open, setOpen] = useState(set > 0)
  return (
    <div className="pt-1">
      <button
        type="button"
        className="flex w-full items-center gap-1 text-left text-[11px] text-ink-muted hover:text-ink"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Parameters without a name, and signals and amounts in the settings that are no parameter"
        data-testid="variant-other-values"
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <span>
          Other values ({rows.length}){set > 0 ? `, ${set} set` : ''}
        </span>
      </button>
      {open && <div className="mt-1 space-y-1.5">{children}</div>}
    </div>
  )
}

function ValueRow({
  row,
  rows,
  base,
  variant,
  db,
  choices,
  computed,
  formula,
  unused = false,
  onResult
}: Readonly<{
  row: ParameterRow
  /** All rows, for what it can depend on. */
  rows: readonly ParameterRow[]
  base: JsonObject
  variant: VariantDef
  db: PrototypeDb | null
  choices: readonly Choice[]
  /** A dependent parameter's computed value, with game data. */
  computed: number | undefined
  /** Its formula once resolved; absent: the base's. */
  formula: string | undefined
  /** Unticked: only excluded entities used it. */
  unused?: boolean
  onResult: Run
}>): React.JSX.Element {
  const { run: runCommand, origin } = useParameterTarget()
  const { parameter: p, title, key, at, value } = row
  const values = variant.values
  const inherit = (): void => {
    if (at === undefined) return
    // An orphan that would match this parameter once it is cleared would replace the base value.
    const blocker = inheritBlocker(base, values, at)
    if (blocker) {
      onResult(blockedResult(orphanText(blocker).title, title, origin))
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
  if (p.type === 'number') {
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
        {p.setting ? (
          <span className="truncate font-medium" title={title}>
            {title}
          </span>
        ) : (
          <ParameterName row={row} base={base} variant={variant} onResult={onResult} />
        )}
        <span className="shrink-0 text-[10px] text-ink-muted">
          {at === undefined ? 'inherits' : 'set'}
        </span>
      </div>
      <div className="mt-0.5 flex items-center gap-1">
        {field}
        {at !== undefined && (
          <RemoveButton
            label={`Inherit ${title} from the ${origin}`}
            onClick={inherit}
            testId={`parameter-inherit-${p.index}`}
          />
        )}
      </div>
      {unused && (
        <p className="m-0 text-[11px] text-ink-muted" data-testid={`parameter-unused-${p.index}`}>
          Used only by excluded entities, so the game no longer asks for it.
        </p>
      )}
      {p.type === 'number' &&
        !p.setting &&
        (p.variable !== undefined || row.variableAt !== undefined) && (
          <VariableName row={row} base={base} variant={variant} onResult={onResult} />
        )}
      {p.type === 'id' && !p.setting && (
        <Dependency
          row={row}
          targets={relationTargets(rows, p.index)}
          base={base}
          variant={variant}
          onResult={onResult}
        />
      )}
      <Formula
        row={row}
        base={base}
        variant={variant}
        formula={formula ?? p.formula}
        computed={computed}
        onUse={setNumber}
        onResult={onResult}
      />
      <OwnEntryNote index={p.index} />
    </div>
  )
}

/**
 * A parameter's name, which the variant can change (10 § Renaming). Clearing
 * it, or typing the base's name, goes back to the base's.
 */
function ParameterName({
  row,
  base,
  variant,
  onResult
}: Readonly<{
  row: ParameterRow
  base: JsonObject
  variant: VariantDef
  onResult: Run
}>): React.JSX.Element {
  const { run: runCommand, origin } = useParameterTarget()
  const { parameter: p, key, nameAt, title } = row
  const baseName = p.name ?? ''
  const commit = (text: string): void => {
    const name = text.trim()
    if (!name || name === baseName) {
      if (nameAt === undefined) return
      const blocker = inheritBlocker(base, variant.names ?? [], nameAt, { entries: true })
      if (blocker) onResult(blockedResult(parameterTitle(blocker.key), title, origin))
      else onResult(runCommand(clearVariantName, { at: nameAt, title }))
      return
    }
    if (name === row.name) return
    onResult(
      runCommand(setVariantName, {
        name: { key, type: p.type, name },
        ...(nameAt === undefined ? {} : { at: nameAt }),
        title
      })
    )
  }
  return (
    <div
      className="min-w-0 flex-1 font-medium"
      title={baseName ? `In the ${origin}: ${baseName}` : undefined}
    >
      <EditableText
        value={row.name ?? baseName}
        onCommit={commit}
        placeholder={parameterTitle(p)}
        testId={`parameter-name-${p.index}`}
      />
      {nameAt !== undefined && (
        <span className="block truncate text-[10px] font-normal text-ink-muted">
          {baseName ? `renamed from ${baseName}` : 'named here'}
        </span>
      )}
    </div>
  )
}

/**
 * A number parameter's formula variable, which the variant can change (10
 * § Renaming): formulas that read it follow. Clearing it, or typing the
 * base's, goes back to the base's.
 */
function VariableName({
  row,
  base,
  variant,
  onResult
}: Readonly<{
  row: ParameterRow
  base: JsonObject
  variant: VariantDef
  onResult: Run
}>): React.JSX.Element {
  const { run: runCommand, origin } = useParameterTarget()
  const { parameter: p, key, variableAt, title } = row
  const baseVariable = p.variable ?? ''
  const commit = (text: string): void => {
    const variable = text.trim()
    if (!variable || variable === baseVariable) {
      if (variableAt === undefined) return
      const blocker = inheritBlocker(base, variant.variables ?? [], variableAt, { entries: true })
      if (blocker) onResult(blockedResult(parameterTitle(blocker.key), title, origin))
      else onResult(runCommand(clearVariantVariable, { at: variableAt, title }))
      return
    }
    if (variable === row.variable) return
    onResult(
      runCommand(setVariantVariable, {
        variable: { key, type: 'number', variable },
        ...(variableAt === undefined ? {} : { at: variableAt }),
        title
      })
    )
  }
  return (
    <div
      className="mt-0.5 flex items-baseline gap-1 font-mono text-[11px] text-ink-muted"
      title={
        baseVariable ? `Formula variable; in the ${origin}: ${baseVariable}` : 'Formula variable'
      }
    >
      <span className="shrink-0">var</span>
      <div className="min-w-0 flex-1">
        <EditableText
          value={row.variable ?? baseVariable}
          onCommit={commit}
          placeholder="none"
          testId={`parameter-variable-${p.index}`}
        />
      </div>
      {variableAt !== undefined && baseVariable && (
        <span className="shrink-0 text-[10px]">was {baseVariable}</span>
      )}
    </div>
  )
}

/**
 * What an id parameter depends on, which the variant can change (10
 * § Dependencies). Choosing the base's goes back to following it.
 */
function Dependency({
  row,
  targets,
  base,
  variant,
  onResult
}: Readonly<{
  row: ParameterRow
  targets: readonly RelationTarget[]
  base: JsonObject
  variant: VariantDef
  onResult: Run
}>): React.JSX.Element | null {
  const { run: runCommand, origin, fixedIds } = useParameterTarget()
  const { parameter: p, key, relationAt, title } = row
  const relation = rowRelation(row)
  const worked = fixedIds.get(p.index)
  const id = row.value?.type === 'id' ? row.value.value.name : p.id
  // Nothing to choose: filled in, or the first parameter of the list.
  if (relationAt === undefined && (!isPlaceholder(id) || (!relation && targets.length === 0)))
    return null

  const inherit = (): void => {
    if (relationAt === undefined) return
    const blocker = inheritBlocker(base, variant.relations ?? [], relationAt, { entries: true })
    if (blocker) onResult(blockedResult(parameterTitle(blocker.key), title, origin))
    else onResult(runCommand(clearVariantRelation, { at: relationAt, title }))
  }
  const change = (next: Relation | null): void => {
    if (sameRelation(next, p.relation)) inherit()
    else
      onResult(
        runCommand(setVariantRelation, {
          relation: { key, type: 'id', relation: next },
          ...(relationAt === undefined ? {} : { at: relationAt }),
          title
        })
      )
  }
  return (
    <div>
      <RelationField
        relation={relation}
        targets={targets}
        title={title}
        onChange={change}
        testId={`parameter-relation-${p.index}`}
      />
      {worked && (
        <div
          className="text-[10px] text-ink-muted"
          data-testid={`parameter-relation-worked-${p.index}`}
        >
          (worked out: {signalText(worked)})
        </div>
      )}
      {relationAt !== undefined && (
        <div className="flex items-center gap-1 text-[10px] text-ink-muted">
          <span className="min-w-0 truncate">was {relationText(p.relation)}</span>
          <RemoveButton
            label={`Inherit what ${title} depends on from the ${origin}`}
            onClick={inherit}
            testId={`parameter-relation-inherit-${p.index}`}
          />
        </div>
      )}
    </div>
  )
}

/**
 * A dependent parameter's formula, which the variant can change (10
 * § Formulas), and what the game would compute, which the variant can take.
 * Clearing the formula, or typing the base's, goes back to the base's.
 */
function Formula({
  row,
  base,
  variant,
  formula,
  computed,
  onUse,
  onResult
}: Readonly<{
  row: ParameterRow
  base: JsonObject
  variant: VariantDef
  /** As resolved: with renamed variables and placeholders. */
  formula: string | undefined
  computed: number | undefined
  onUse: (value: number) => void
  onResult: Run
}>): React.JSX.Element | null {
  const { run: runCommand, origin, fixed } = useParameterTarget()
  const { parameter: p, key, formulaAt, title } = row
  if (!p.dependent && formulaAt === undefined) return null
  const set = row.value?.type === 'number' ? row.value.value : undefined

  const inherit = (): void => {
    if (formulaAt === undefined) return
    const blocker = inheritBlocker(base, variant.formulas ?? [], formulaAt, { entries: true })
    if (blocker) onResult(blockedResult(parameterTitle(blocker.key), title, origin))
    else onResult(runCommand(clearVariantFormula, { at: formulaAt, title }))
  }
  const commit = (text: string): void => {
    // Typed as shown, with the variant's names; stored in the base's, so it follows renames.
    const own = formulaInBaseNames(base, variant, text.trim())
    if (!own || own === p.formula) inherit()
    else if (own !== row.formula)
      onResult(
        runCommand(setVariantFormula, {
          formula: { key, type: 'number', formula: own },
          ...(formulaAt === undefined ? {} : { at: formulaAt }),
          title
        })
      )
  }
  return (
    <div
      className="mt-0.5 font-mono text-[11px] text-ink-muted"
      data-testid={`parameter-formula-${p.index}`}
    >
      <div className="flex items-center gap-1">
        <span className="shrink-0">=</span>
        <div className="min-w-0 flex-1 break-words">
          <EditableText
            value={formula ?? ''}
            onCommit={commit}
            placeholder="?"
            testId={`parameter-formula-text-${p.index}`}
          />
        </div>
        {p.dependent && (
          <span className="shrink-0 text-[10px]">{computedText(set, fixed.get(p.index))}</span>
        )}
        {computed !== undefined && computed !== set && !fixed.has(p.index) && (
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => onUse(computed)}
            title="Set the value the formula gives for this variant's values"
            data-testid={`parameter-use-computed-${p.index}`}
          >
            Use {computed}
          </button>
        )}
      </div>
      {formulaAt !== undefined && (
        <div className="flex items-center gap-1 text-[10px]">
          <span className="min-w-0 truncate" title={p.formula}>
            {p.formula === undefined ? `no formula in the ${origin}` : `was ${p.formula}`}
          </span>
          <RemoveButton
            label={`Inherit the formula of ${title} from the ${origin}`}
            onClick={inherit}
            testId={`parameter-formula-inherit-${p.index}`}
          />
        </div>
      )}
    </div>
  )
}

/** Where a dependent parameter's value comes from; `fixed` is one the editor worked out. */
function computedText(set: number | undefined, fixed: number | undefined): string {
  if (fixed !== undefined) return set === undefined ? `(worked out: ${fixed})` : '(set)'
  return set === undefined ? '(computed in game)' : '(set, computed in game)'
}

/** The name and formula variable a changed number parameter of an instance has in the parent. */
function OwnEntryNote({ index }: Readonly<{ index: number }>): React.JSX.Element | null {
  const { own } = useParameterTarget()
  const entry = own.get(index)
  const text = [entry?.name, entry?.variable].filter((t) => t !== undefined).join(', ')
  if (!text) return null
  return (
    <div
      className="truncate text-[10px] text-ink-muted"
      title="The game asks for it, or computes it, apart from the source's"
      data-testid={`parameter-own-${index}`}
    >
      in the parent: {text}
    </div>
  )
}

/**
 * Inherit refused: an orphan would then match the parameter by a looser
 * rule and take its place (10 § Editing a variant).
 */
function blockedResult(
  other: string,
  title: string,
  origin: ParameterTarget['origin']
): CommandResult {
  return {
    ok: false,
    message: `“${other}” is no longer in the ${origin} but would take ${title}'s place. Assign or remove it first.`
  }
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
  const { run: runCommand } = useParameterTarget()
  // A placeholder value cannot go to a settings value: resolving ignores it there (10 § Resolving step 2).
  const placeholder = orphan.value.type === 'id' && isPlaceholder(orphan.value.value.name)
  const targets = rows.filter(
    (r) => r.parameter.type === orphan.value.type && !(placeholder && r.parameter.setting)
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

const CLEAR_OWN = {
  name: clearVariantName,
  variable: clearVariantVariable,
  formula: clearVariantFormula,
  relation: clearVariantRelation
}

/** A name, variable, formula or dependency whose parameter is no longer in the base: it can only be removed. */
function OwnOrphanView({
  kind,
  orphan,
  onResult
}: Readonly<{
  kind: keyof typeof CLEAR_OWN
  orphan: NameOrphanRow
  onResult: Run
}>): React.JSX.Element {
  const { run: runCommand } = useParameterTarget()
  return (
    <div className="flex items-center gap-1" data-testid={`variant-${kind}-orphan`}>
      <span className="min-w-0 flex-1 truncate" title={`${orphan.title} (${orphan.detail})`}>
        {orphan.title} <span className="text-ink-muted">({orphan.detail})</span>
      </span>
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={() =>
          onResult(
            runCommand(CLEAR_OWN[kind], {
              at: orphan.at,
              title: orphan.title,
              orphan: true
            })
          )
        }
        data-testid={`variant-${kind}-orphan-remove`}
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
