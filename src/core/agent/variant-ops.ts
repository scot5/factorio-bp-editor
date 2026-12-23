import { current, isDraft, produce, type Draft } from 'immer'
import { z } from 'zod'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import {
  clearVariantEntity,
  clearVariantFormula,
  clearVariantName,
  clearVariantRelation,
  clearVariantValue,
  clearVariantVariable,
  CommandRejected,
  excludeVariantEntities,
  includeVariantEntities,
  NOTHING_TO_EXCLUDE,
  ownSettings,
  setVariantEntities,
  setVariantFormula,
  setVariantMeta,
  setVariantName,
  setVariantRelation,
  setVariantValue,
  setVariantVariable,
  VARIANT_READ_ONLY,
  type DocumentLinks,
  type EditState,
  type SetVariantMetaArgs
} from '../edit'
import { rootBlueprint } from '../edit/item'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import {
  entityRows,
  entityTakeover,
  excludedRows,
  excludedTakeover,
  excludedTakeoverMessage,
  excludeKeys,
  formulaInBaseNames,
  inheritBlocker,
  parametersOf,
  parameterTitle,
  resolveEnvelope,
  sameRelation,
  takeoverMessage,
  variantFile,
  VariantDefSchema,
  variantRows,
  type ParameterRow,
  type ParameterValue,
  type Relation,
  type ResolveResult,
  type VariantDef,
  type VariantEntityKey
} from '../variants'
import { BaseEntities, entitiesOf, matchKeys } from '../variants/entities'
import type { AgentOp, OpResult } from './ops'
import {
  isParameterOp,
  missingParameter,
  parameterTarget,
  type ParameterOp,
  type ParameterOpContext
} from './parameter-ops'
import { isSettingOp, settingStep, type SettingOp } from './setting-ops'
import { usedBy } from './structures'

/**
 * Agent ops on a variant document (docs/spec/10-variants.md § Agent access).
 * They change the definition (`links.variant`) with the variant commands, as
 * the inspector does; the blueprint is resolved from it again and never
 * changed itself. `runVariantOp` maps an op to its commands.
 */

const icons = VariantDefSchema.shape.icons.unwrap().unwrap()

export const VARIANT_OPS = [
  z.object({
    op: z.literal('set_variant_meta'),
    field: z.enum(['label', 'description', 'icons']),
    value: z
      .union([z.string(), icons])
      .nullable()
      .describe(
        'Text for label and description, a list of { index: 1 to 4, signal: { name, type? } } for icons ("" or [] for none); null: the base’s again'
      )
  }),
  z.object({
    op: z.literal('clear_variant_entity'),
    entities: z
      .array(z.int().positive())
      .min(1)
      .max(10_000)
      .describe('entity_numbers of the entities that get the base’s settings again')
  }),
  z.object({
    op: z.literal('include_entities'),
    entities: z
      .array(z.int().positive())
      .min(1)
      .max(10_000)
      .describe(
        'entity_numbers in the base of excluded entities, from excluded in get_document_info or in a delete result'
      )
  })
] as const

export type VariantOp = z.infer<(typeof VARIANT_OPS)[number]>

const VARIANT_OP_NAMES: ReadonlySet<string> = new Set(VARIANT_OPS.map((s) => s.shape.op.value))

/** Whether an op works on a variant only. */
export const isVariantOp = (op: { op: string }): op is VariantOp => VARIANT_OP_NAMES.has(op.op)

/** "entity 4", "2 entities" */
export const entitiesText = (list: readonly number[]): string =>
  list.length === 1 ? `entity ${list[0]}` : `${list.length} entities`

/** A short description of a variant op for the proposal list. */
export function describeVariantOp(op: VariantOp): string {
  switch (op.op) {
    case 'include_entities':
      return `Include ${entitiesText(op.entities)} of the base`
    case 'clear_variant_entity':
      return `Inherit the settings of ${entitiesText(op.entities)}`
    case 'set_variant_meta':
      return `${op.value === null ? 'Inherit' : 'Set'} ${op.field}`
  }
}

/** An op that names entities and can run on a variant. */
type EntityTargetOp =
  SettingOp | Extract<AgentOp, { op: 'delete' | 'clear_variant_entity' | 'include_entities' }>

const isEntityTargetOp = (op: AgentOp): op is EntityTargetOp =>
  isSettingOp(op) ||
  op.op === 'delete' ||
  op.op === 'clear_variant_entity' ||
  op.op === 'include_entities'

/**
 * The base entities an op names, found when it was proposed: excluding
 * entities numbers the resolved blueprint again, so a number alone would name
 * another entity after a `delete`, in a partial Accept or after a user's edit.
 */
export type EntityPin =
  | { entities: readonly { number: number; key: VariantEntityKey }[] }
  /** Why the op names no entities. */
  | { problem: string }

export interface VariantOpContext {
  /** A variant document's base; without it every op on a variant is refused. */
  base?: BlueprintEnvelope
  /**
   * What an op was pinned to when it was proposed (`pinVariantOps`). Absent:
   * its numbers are those of the state the ops start from.
   */
  pinned?: (op: AgentOp) => EntityPin | undefined
}

type RunContext = VariantOpContext &
  ParameterOpContext & { db: PrototypeDb | null; lookup: PrototypeLookup }

interface Resolved {
  envelope: BlueprintEnvelope
  result: ResolveResult
}

/** The last resolve of each definition, since each op and its draft read need it. */
const resolvedCache = new WeakMap<
  VariantDef,
  { base: BlueprintEnvelope; db: PrototypeDb | null; resolved: Resolved }
>()

function resolve(base: BlueprintEnvelope, variant: VariantDef, db: PrototypeDb | null): Resolved {
  const cached = resolvedCache.get(variant)
  if (cached?.base === base && cached.db === db) return cached.resolved
  const resolved = resolveEnvelope(base, variant, db ?? undefined)
  if (!resolved) throw new CommandRejected('The base is no longer a blueprint.')
  resolvedCache.set(variant, { base, db, resolved })
  return resolved
}

/** A draft's current value, or the value itself when it is not a draft. */
const plain = <T>(value: T): T => (isDraft(value) ? current(value as Draft<T>) : value)

const numberOf = (entity: JsonObject | undefined): number | undefined => {
  const n = entity?.['entity_number']
  return typeof n === 'number' ? n : undefined
}

/**
 * Pins ops to the base entities they name, all with the numbers of the same
 * state: `variant` as it is before the ops. `include_entities` names
 * entities by their number in the base.
 */
export function pinVariantOps(
  base: BlueprintEnvelope,
  variant: VariantDef,
  ops: readonly AgentOp[]
): Map<AgentOp, EntityPin> {
  const pins = new Map<AgentOp, EntityPin>()
  const targeted = ops.filter(isEntityTargetOp)
  if (targeted.length === 0) return pins
  const from = new BaseEntities(rootBlueprint(base))
  // Game data only changes the warnings, so any resolve of this definition will do.
  const { envelope, result } = resolve(base, variant, resolvedCache.get(variant)?.db ?? null)
  const inBase = indexByNumber(entitiesOf(rootBlueprint(base)))
  const inVariant = indexByNumber(
    entitiesOf(rootBlueprint(envelope)),
    (i) => result.baseIndexes[i] ?? i
  )
  for (const op of targeted) {
    const known = op.op === 'include_entities' ? inBase : inVariant
    pins.set(op, pinOf(op, known, from))
  }
  return pins
}

function indexByNumber(
  entities: readonly (JsonObject | undefined)[],
  baseIndex: (i: number) => number = (i) => i
): Map<number, number> {
  return new Map(
    entities.flatMap((entity, i): [number, number][] => {
      const n = numberOf(entity)
      return n === undefined ? [] : [[n, baseIndex(i)]]
    })
  )
}

function pinOf(
  op: EntityTargetOp,
  known: ReadonlyMap<number, number>,
  from: BaseEntities
): EntityPin {
  const entities: { number: number; key: VariantEntityKey }[] = []
  for (const number of new Set(op.entities)) {
    const index = known.get(number)
    const key = index === undefined ? undefined : from.key(index)
    if (!key)
      return {
        problem:
          op.op === 'include_entities'
            ? `The base has no entity ${number}. get_document_info lists the excluded entities.`
            : `No entity with entity_number ${number}. The blueprint may have changed; query again.`
      }
    entities.push({ number, key })
  }
  return { entities }
}

/** A pinned entity as the base has it now. */
interface Target {
  number: number
  /** Index in the base's entities. */
  index: number
}

function targetsOf(base: BlueprintEnvelope, pin: EntityPin | undefined): Target[] {
  if (!pin) throw new CommandRejected(VARIANT_READ_ONLY)
  if ('problem' in pin) throw new CommandRejected(pin.problem)
  const matched = matchKeys(
    new BaseEntities(rootBlueprint(base)),
    pin.entities.map((e) => e.key)
  )
  return pin.entities.map(({ number }, at) => {
    const index = matched.get(at)
    if (index === undefined)
      throw new CommandRejected(`Entity ${number} is no longer in the base; query again.`)
    return { number, index }
  })
}

/** What an op did, for its result. */
interface Outcome {
  warnings?: string[]
  /** Base indexes of the entities to highlight, as far as the draft has them. */
  touched?: readonly number[]
  /** Base numbers of the entities a `delete` excluded. */
  excluded?: number[]
}

/** Runs one op on a variant's edit state; `pin` is what it was pinned to, for ops on entities. */
export function runVariantOp(
  draft: EditState,
  op: AgentOp,
  ctx: RunContext,
  pin?: EntityPin
): Outcome {
  const { base } = ctx
  const variant = plain(draft.links.variant)
  if (!variant || !base) throw new CommandRejected(VARIANT_READ_ONLY)
  const state: VariantState = { draft, base, blueprint: rootBlueprint(base), variant, ctx }
  const outcome = runOn(state, op, pin)
  if (variantFile(plain(draft.links.variant)!) === null)
    throw new CommandRejected('The variant would be too large to save (64 KB).')
  return outcome
}

interface VariantState {
  draft: EditState
  base: BlueprintEnvelope
  /** The base's blueprint. */
  blueprint: JsonObject
  /** The definition before the op. */
  variant: VariantDef
  ctx: RunContext
}

function runOn(state: VariantState, op: AgentOp, pin: EntityPin | undefined): Outcome {
  if (isParameterOp(op)) return runParameter(state, op)
  if (isSettingOp(op)) return setOwnSettings(state, op, targetsOf(state.base, pin))
  switch (op.op) {
    case 'set_variant_meta':
      setVariantMeta.run(state.draft, metaArgs(op))
      return {}
    case 'delete':
      return exclude(state, targetsOf(state.base, pin))
    case 'include_entities':
      return include(state, targetsOf(state.base, pin))
    case 'clear_variant_entity':
      return clearSettings(state, targetsOf(state.base, pin))
    default:
      throw new CommandRejected(VARIANT_READ_ONLY)
  }
}

function metaArgs({
  field,
  value
}: Extract<VariantOp, { op: 'set_variant_meta' }>): SetVariantMetaArgs {
  if (field === 'icons') {
    if (typeof value === 'string')
      throw new CommandRejected('Icons are a list of { index, signal: { name, type? } }.')
    if (value === null) return { field, value: undefined }
    if (new Set(value.map((icon) => icon.index)).size !== value.length)
      throw new CommandRejected('Each icon index once.')
    // The definition writes "no icons" as null (10 § Variant definition).
    return { field, value: value.length > 0 ? value : null }
  }
  if (value !== null && typeof value !== 'string')
    throw new CommandRejected(`The ${field} is a text.`)
  return { field, value: value ?? undefined }
}

// Entities --------------------------------------------------------------------

function setOwnSettings(state: VariantState, op: SettingOp, targets: readonly Target[]): Outcome {
  const { draft, base, variant, ctx } = state
  const { envelope, result } = resolve(base, variant, ctx.db)
  const indexes = targets.map(({ number, index }) => {
    const at = result.baseIndexes.indexOf(index)
    if (at < 0) throw new CommandRejected(`Entity ${number} is excluded from this variant.`)
    return at
  })
  const [command, args] = settingStep(op, { lookup: ctx.lookup, indexes }, ctx.db)
  const own = ownSettings(base, variant, envelope, command, args as never)
  if (!own.ok) throw new CommandRejected(own.message)
  setVariantEntities.run(draft, own.args)
  return { warnings: own.warnings, touched: targets.map((t) => t.index) }
}

function exclude({ draft, blueprint, variant }: VariantState, targets: readonly Target[]): Outcome {
  const already = new Set(excludedRows(blueprint, variant).rows.map((r) => r.index))
  const fresh = targets.filter((t) => !already.has(t.index)).map((t) => t.index)
  const keys = excludeKeys(blueprint, variant, fresh)
  if (keys.length === 0) throw new CommandRejected(NOTHING_TO_EXCLUDE)
  excludeVariantEntities.run(draft, { keys })
  const entities = entitiesOf(blueprint)
  return { excluded: fresh.flatMap((i) => numberOf(entities[i]) ?? []) }
}

function include({ draft, blueprint, variant }: VariantState, targets: readonly Target[]): Outcome {
  const byIndex = new Map(excludedRows(blueprint, variant).rows.map((r) => [r.index, r.at]))
  const at = targets.map(({ number, index }) => {
    const found = byIndex.get(index)
    if (found === undefined)
      throw new CommandRejected(
        `Entity ${number} of the base is not excluded. get_document_info lists the excluded entities.`
      )
    return found
  })
  const before = variant.excluded ?? []
  const orphan = excludedTakeover(
    blueprint,
    before,
    before.filter((_, i) => !at.includes(i))
  )
  if (orphan) throw new CommandRejected(excludedTakeoverMessage(orphan))
  includeVariantEntities.run(draft, { at })
  return { touched: targets.map((t) => t.index) }
}

function clearSettings(
  { draft, blueprint, variant }: VariantState,
  targets: readonly Target[]
): Outcome {
  const wanted = new Set(targets.map((t) => t.index))
  const rows = entityRows(blueprint, variant).rows.filter((r) => wanted.has(r.baseIndex))
  if (rows.length === 0)
    throw new CommandRejected('The variant has no settings of its own for these entities.')
  const items = variant.entities ?? []
  const gone = new Set(rows.map((r) => r.at))
  const orphan = entityTakeover(
    blueprint,
    items,
    items.filter((_, i) => !gone.has(i))
  )
  if (orphan) throw new CommandRejected(takeoverMessage(orphan))
  // From the end, so the places of the others stay.
  for (const { at, title } of rows.toSorted((a, b) => b.at - a.at))
    clearVariantEntity.run(draft, { at, title })
  return { touched: rows.map((r) => r.baseIndex) }
}

// Parameters ------------------------------------------------------------------

const NOT_ON_VARIANT =
  'A variant cannot add, remove or move parameters, or change whether the game asks for one: edit the base.'

function runParameter(state: VariantState, op: ParameterOp): Outcome {
  if (op.op !== 'set_parameter' && op.op !== 'clear_parameter')
    throw new CommandRejected(NOT_ON_VARIANT)
  const row = parameterRow(state, op)
  if (!row) throw new CommandRejected(missingParameter(op))
  if (op.op === 'clear_parameter') clearParameter(state, row, op.field)
  else setParameterOf(state, row, op.change)
  return {}
}

/** The row of the entry an op names: `index` is the base's, which the resolved list shares. */
function parameterRow(
  { blueprint, variant, ctx }: Pick<VariantState, 'blueprint' | 'variant' | 'ctx'>,
  op: ParameterOp
): ParameterRow | undefined {
  if (op.op === 'add_parameter') return undefined
  const target = parameterTarget(blueprint, op, ctx)
  return (
    target &&
    variantRows(blueprint, variant).rows.find(
      (r) => !r.parameter.setting && r.parameter.index === target.index
    )
  )
}

type Change = Extract<ParameterOp, { op: 'set_parameter' }>['change']
type Field = Extract<ParameterOp, { op: 'clear_parameter' }>['field']

const place = (at: number | undefined): { at?: number } => (at === undefined ? {} : { at })

/** Refuses a change of the other kind of parameter. */
function only(row: ParameterRow, type: 'id' | 'number', what: string): void {
  if (row.parameter.type !== type)
    throw new CommandRejected(
      `${row.title} is ${type === 'id' ? 'a number' : 'an id'} parameter: it has no ${what}.`
    )
}

/** A text of the variant's own; an empty one is refused, since going back to the base is `clear_parameter`. */
function ownText(text: string, field: Field): string {
  const own = text.trim()
  if (!own)
    throw new CommandRejected(
      `A variant cannot remove a ${field}. clear_parameter gives it the base’s again.`
    )
  return own
}

/** Runs the command of a change. */
function setParameterOf(state: VariantState, row: ParameterRow, change: Change): void {
  const { draft } = state
  const { key, title } = row
  if ('asked' in change) throw new CommandRejected(NOT_ON_VARIANT)
  if ('value' in change) {
    only(row, 'id', 'signal value')
    const { name, type } = change.value
    const value = { ...(type === undefined ? {} : { type }), name }
    setVariantValue.run(draft, { value: { key, type: 'id', value }, ...place(row.at), title })
  } else if ('number' in change) {
    only(row, 'number', 'number')
    const value = { key, type: 'number' as const, value: change.number }
    setVariantValue.run(draft, { value, ...place(row.at), title })
  } else if ('relation' in change) setRelation(state, row, change.relation)
  else if ('name' in change) setName(state, row, change.name)
  else if ('variable' in change) setVariable(state, row, change.variable)
  else setFormula(state, row, change.formula)
}

/** Given the base's own text or dependency, a field follows the base again, as in the inspector. */
function follow(
  state: VariantState,
  row: ParameterRow,
  field: Field,
  at: number | undefined
): void {
  if (at !== undefined) clearParameter(state, row, field)
}

function setName(state: VariantState, row: ParameterRow, text: string): void {
  const { parameter: p, key, nameAt, title } = row
  const name = ownText(text, 'name')
  if (name === p.name) follow(state, row, 'name', nameAt)
  else
    setVariantName.run(state.draft, {
      name: { key, type: p.type, name },
      ...place(nameAt),
      title
    })
}

function setVariable(state: VariantState, row: ParameterRow, text: string): void {
  only(row, 'number', 'variable')
  const { parameter: p, key, variableAt, title } = row
  const variable = ownText(text, 'variable')
  if (variable === p.variable) follow(state, row, 'variable', variableAt)
  else
    setVariantVariable.run(state.draft, {
      variable: { key, type: 'number', variable },
      ...place(variableAt),
      title
    })
}

function setFormula(state: VariantState, row: ParameterRow, text: string): void {
  only(row, 'number', 'formula')
  const { parameter: p, key, formulaAt, title } = row
  // Written with the names get_parameters shows; stored in the base's (10 § Formulas).
  const own = ownText(text, 'formula')
  const formula = formulaInBaseNames(state.blueprint, state.variant, own)
  if (formula === p.formula) follow(state, row, 'formula', formulaAt)
  else
    setVariantFormula.run(state.draft, {
      formula: { key, type: 'number', formula },
      ...place(formulaAt),
      title
    })
}

function setRelation(state: VariantState, row: ParameterRow, wanted: Relation | null): void {
  only(row, 'id', 'dependency')
  const { parameter: p, key, relationAt, title } = row
  const relation = relationInBaseIds(state, wanted)
  if (sameRelation(relation, p.relation)) follow(state, row, 'relation', relationAt)
  else
    setVariantRelation.run(state.draft, {
      relation: { key, type: 'id', relation },
      ...place(relationAt),
      title
    })
}

/** A dependency on an id as `get_parameters` shows it, with the id the base has for that entry. */
function relationInBaseIds(
  { base, blueprint, variant, ctx }: VariantState,
  relation: Relation | null
): Relation | null {
  if (!relation) return null
  const resolved = parametersOf(rootBlueprint(resolve(base, variant, ctx.db).envelope))
  const shown = resolved.find((p) => p.type === 'id' && p.id === relation.of)
  const id = parametersOf(blueprint).find((p) => p.index === shown?.index)?.id
  return { kind: relation.kind, of: id ?? relation.of }
}

function clearParameter(
  { draft, blueprint, variant }: VariantState,
  row: ParameterRow,
  field: Field
): void {
  const { title } = row
  /** The place to clear, unless there is nothing there or an orphan would take over (10 § Matching). */
  const cleared = (
    items: readonly Pick<ParameterValue, 'key' | 'type'>[] | undefined,
    at: number | undefined
  ): { at: number; title: string } => {
    if (at === undefined) throw new CommandRejected(`${title} has the base’s ${field} already.`)
    const blocker = inheritBlocker(blueprint, items ?? [], at, { entries: field !== 'value' })
    if (blocker)
      throw new CommandRejected(
        `The ${field} of “${parameterTitle(blocker.key)}”, which is no longer in the base, would take its place. The user can remove that one in the Parameters section first.`
      )
    return { at, title }
  }
  switch (field) {
    case 'value':
      clearVariantValue.run(draft, cleared(variant.values, row.at))
      break
    case 'name':
      clearVariantName.run(draft, cleared(variant.names, row.nameAt))
      break
    case 'variable':
      clearVariantVariable.run(draft, cleared(variant.variables, row.variableAt))
      break
    case 'formula':
      clearVariantFormula.run(draft, cleared(variant.formulas, row.formulaAt))
      break
    case 'relation':
      clearVariantRelation.run(draft, cleared(variant.relations, row.relationAt))
      break
  }
}

// A whole proposal --------------------------------------------------------------

/**
 * Applies ops to a variant one by one, as `runOps` does for a blueprint:
 * refused ops are skipped and reported. The definition is drafted, and the
 * envelope returned is what it resolves to.
 */
export function runVariantOps(
  envelope: BlueprintEnvelope,
  ops: readonly AgentOp[],
  ctx: RunContext & { base: BlueprintEnvelope },
  links: DocumentLinks & { variant: VariantDef }
): { envelope: BlueprintEnvelope; links: DocumentLinks; results: OpResult[] } {
  const { base, db } = ctx
  const pins = pinVariantOps(base, links.variant, ops)
  let state: EditState = { envelope, links }
  const done: { out: OpResult; touched: readonly number[]; brought: string[] }[] = []
  const results = ops.map((op): OpResult => {
    const variant = state.links.variant!
    const parameter = isParameterOp(op) ? parameterFacts(base, variant, op, ctx) : undefined
    let outcome: Outcome = {}
    try {
      state = produce(state, (draft) => {
        outcome = runVariantOp(draft as EditState, op, ctx, ctx.pinned?.(op) ?? pins.get(op))
      })
    } catch (error) {
      if (!(error instanceof CommandRejected)) throw error
      return { ok: false, error: error.message, ...parameter?.title }
    }
    const before = new Set(messages(resolve(base, variant, db)))
    const brought = messages(resolve(base, state.links.variant!, db)).filter((m) => !before.has(m))
    const out: OpResult = { ok: true, ...parameter?.title, ...parameter?.index }
    if (outcome.warnings?.length) out.warnings = outcome.warnings
    if (outcome.excluded) out.excluded = outcome.excluded
    done.push({ out, touched: outcome.touched ?? parameter?.used ?? [], brought })
    return out
  })
  const last = resolve(base, state.links.variant!, db)
  const left = new Set(messages(last))
  const numbers = numbersByBase(last)
  for (const { out, touched, brought } of done) {
    // A later op may have put a warning right, or numbered the entities again.
    const kept = brought.filter((m) => left.has(m))
    if (kept.length > 0) out.warnings = [...(out.warnings ?? []), ...kept]
    const now = touched.flatMap((index) => numbers.get(index) ?? [])
    if (out.parameter !== undefined) out.used_by = now
    else if (touched.length > 0) out.entities = now
  }
  return { envelope: last.envelope, links: state.links, results }
}

const messages = ({ result }: Resolved): string[] => result.warnings.map((w) => w.message)

/** entity_numbers in the resolved blueprint, by base index. */
function numbersByBase({ envelope, result }: Resolved): Map<number, number> {
  return new Map(
    entitiesOf(rootBlueprint(envelope)).flatMap((entity, i): [number, number][] => {
      const n = numberOf(entity)
      const index = result.baseIndexes[i]
      return n === undefined || index === undefined ? [] : [[index, n]]
    })
  )
}

/** What a parameter op is about before it runs: the title, the index, and the base entities that use it. */
function parameterFacts(
  base: BlueprintEnvelope,
  variant: VariantDef,
  op: ParameterOp,
  ctx: RunContext
):
  | {
      title: Pick<OpResult, 'parameter'>
      index: Pick<OpResult, 'parameter_index'>
      used: number[]
    }
  | undefined {
  const row = parameterRow({ blueprint: rootBlueprint(base), variant, ctx }, op)
  if (!row) return undefined
  const { index } = row.parameter
  const resolved = resolve(base, variant, ctx.db)
  const blueprint = rootBlueprint(resolved.envelope)
  const shown = parametersOf(blueprint).find((p) => p.index === index)
  const numbers = new Set(shown ? usedBy(blueprint, shown) : [])
  return {
    title: { parameter: row.title },
    index: { parameter_index: index },
    used: [...numbersByBase(resolved)].flatMap(([at, n]) => (numbers.has(n) ? [at] : []))
  }
}
