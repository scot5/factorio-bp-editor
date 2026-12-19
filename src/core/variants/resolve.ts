import { isJsonObject, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { ITEM_ORDER } from '../edit/book'
import { copy } from '../edit/properties'
import { insertKey } from '../edit/wires'
import type { PrototypeDb } from '../prototypes'
import {
  renameFormulaPlaceholders,
  renameFormulaVariables,
  replaceIds,
  replaceNumbers,
  type IdUse
} from './fields'
import { applyEntities } from './entities'
import { applyExcluded, unusedEntries, type ExcludedEntity } from './excluded'
import { matchValues, type Match } from './match'
import { RELATION_KINDS, type Relation } from './relations'
import { variantTargets } from './targets'
import {
  isPlaceholder,
  keyOf,
  parametersOf,
  wholeNumber,
  type BaseParameter,
  type ParameterValue,
  type VariantDef,
  type VariantEntity,
  type VariantEntityKey,
  type VariantFormula,
  type VariantName,
  type VariantRelation,
  type VariantSignal,
  type VariantVariable
} from './types'
import { variantWarnings, type VariantWarning } from './warnings'

/**
 * Works out a variant's blueprint from its base (docs/spec/10-variants.md
 * § Resolving). Pure: the base is not changed, and the same inputs give the
 * same blueprint.
 */

export type VariantChanges = Pick<
  VariantDef,
  | 'label'
  | 'description'
  | 'icons'
  | 'values'
  | 'names'
  | 'variables'
  | 'formulas'
  | 'relations'
  | 'entities'
  | 'excluded'
>

export interface ResolveResult {
  blueprint: JsonObject
  /** The variant's values in order, with out-of-date keys refreshed (saved with the variant). */
  values: ParameterValue[]
  /** Values that match no parameter of the base; they are skipped. */
  orphans: ParameterValue[]
  /** The variant's names in order, with out-of-date keys refreshed. */
  names: VariantName[]
  /** Names that match no parameter entry of the base; they are skipped. */
  nameOrphans: VariantName[]
  /** The variant's formula variables in order, with out-of-date keys refreshed. */
  variables: VariantVariable[]
  /** Variables that match no number entry of the base; they are skipped. */
  variableOrphans: VariantVariable[]
  /** The variant's formulas in order, with out-of-date keys refreshed. */
  formulas: VariantFormula[]
  /** Formulas that match no number entry of the base; they are skipped. */
  formulaOrphans: VariantFormula[]
  /** The variant's dependencies in order, with out-of-date keys refreshed. */
  relations: VariantRelation[]
  /** Dependencies that match no id entry of the base; they are skipped. */
  relationOrphans: VariantRelation[]
  /** The variant's own entity settings in order, with out-of-date keys refreshed. */
  entities: VariantEntity[]
  /** Own settings whose entity is no longer in the base; they are skipped. */
  entityOrphans: VariantEntity[]
  /** The variant's exclusions in order, with out-of-date keys refreshed. */
  excluded: VariantEntityKey[]
  /** Exclusions whose entity is no longer in the base; they are skipped. */
  excludedOrphans: VariantEntityKey[]
  /** For each entity of `blueprint`, the index of its base entity. */
  baseIndexes: number[]
  /** The excluded entities as they would have been resolved, in base order. */
  excludedEntities: ExcludedEntity[]
  /** Entries unticked because only excluded entities used them, as they were. */
  unused: BaseParameter[]
  warnings: VariantWarning[]
}

/** A set id value, and where it was used, for the warnings. */
export interface IdChange {
  parameter: BaseParameter
  value: VariantSignal
  uses: IdUse[]
}

/**
 * A set id value that is a placeholder (§ Resolving step 2): another one
 * renames the references, which keep their kind, and the entry stays asked.
 * A quality is set on every reference, also when the placeholder is the
 * parameter's own.
 */
export interface PlaceholderChange {
  parameter: BaseParameter
  to: string
  quality?: string
}

/** A set number value whose base value it replaces. */
export interface NumberChange {
  parameter: BaseParameter
  from: number
  to: number
}

/**
 * A set number value that could not apply: another set parameter with the
 * same base value took that value first (lower in the list). The game matches
 * numbers by value, so the two cannot differ.
 */
export interface NumberConflict {
  parameter: BaseParameter
  wanted: number
  kept: NumberChange
}

interface Collected {
  ids: Map<string, IdChange>
  renames: Map<string, PlaceholderChange>
  numbers: NumberChange[]
  conflicts: NumberConflict[]
  badNumbers: BaseParameter[]
  values: ParameterValue[]
}

export function resolveVariant(
  base: JsonObject,
  variant: VariantChanges,
  db?: PrototypeDb
): ResolveResult {
  const blueprint = copy(base)
  const parameters = variantTargets(base)
  const { matches, orphans } = matchValues(parameters, variant.values)

  const collected = collect(parameters, variant, matches)
  const { ids, renames, numbers, conflicts, badNumbers, values } = collected

  setMeta(blueprint, variant)
  // Fills and renames in one pass, each by the reference's original id, so neither chains.
  const uses: { name: string; use: IdUse; entity: number | undefined }[] = []
  replaceIds(blueprint, idSignals(collected), (name, use, entity) =>
    uses.push({ name, use, entity })
  )
  replaceNumbers(blueprint, new Map(numbers.map((n) => [n.from, n.to])))
  const entries = parametersOf(base)
  // Before the renames, so a formula of the variant's own follows them as the base's do.
  const formulas = applyOwn(blueprint, entries, variant.formulas ?? [], (entry, { formula }) =>
    writeEntryText(entry, 'formula', formula)
  )
  const relations = applyOwn(blueprint, entries, variant.relations ?? [], (entry, { relation }) =>
    writeRelation(entry, relation)
  )
  // Before the fills: two parameters can be filled in with the same recipe.
  const targets = new Map(parametersOf(blueprint).map((p) => [p.index, p.relation?.of]))
  updateEntries(blueprint, parameters, collected)
  const named = applyOwn(blueprint, entries, variant.names ?? [], (entry, { name }) =>
    writeEntryText(entry, 'name', name)
  )
  const variables = applyVariables(blueprint, entries, variant.variables ?? [])
  // Last, so a parameter never changes an own setting; only its placeholders follow them.
  const own = applyEntities(blueprint, base, variant.entities ?? [], placeholderSignals(collected))
  const before = variant.excluded?.length ? copy(blueprint) : blueprint
  const excluded = applyExcluded(blueprint, base, variant.excluded ?? [])
  const unused = excluded.entities.length > 0 ? unusedEntries(before, blueprint) : []
  untick(blueprint, unused)
  // What excluded entities used is no evidence for the warnings.
  const gone = new Set(excluded.entities.map((e) => e.index))
  for (const { name, use, entity } of uses)
    if (entity === undefined || !gone.has(entity)) ids.get(name)?.uses.push(use)

  return {
    blueprint,
    values,
    orphans: orphans.map((i) => variant.values[i]!),
    names: named.own,
    nameOrphans: named.orphans,
    variables: variables.own,
    variableOrphans: variables.orphans,
    formulas: formulas.own,
    formulaOrphans: formulas.orphans,
    relations: relations.own,
    relationOrphans: relations.orphans,
    entities: own.entities,
    entityOrphans: own.orphans,
    excluded: excluded.excluded,
    excludedOrphans: excluded.orphans,
    baseIndexes: excluded.baseIndexes,
    excludedEntities: excluded.entities,
    unused,
    warnings: variantWarnings({
      base,
      blueprint,
      parameters,
      ids: [...ids.values()],
      renames: [...renames.values()],
      numbers,
      conflicts,
      badNumbers,
      orphans: orphans.map((i) => variant.values[i]!),
      nameOrphans: named.orphans,
      variableOrphans: variables.orphans,
      formulas: formulas.applied,
      formulaOrphans: formulas.orphans,
      relations: relations.applied,
      targets,
      relationOrphans: relations.orphans,
      entitySettings: own.changes,
      entityOrphans: own.orphans,
      excludedOrphans: excluded.orphans,
      unused,
      ...(db ? { db } : {})
    })
  }
}

type CollectedIds = Pick<Collected, 'ids' | 'renames'>

/** What every set id becomes: the value that fills it, or the placeholder that renames it. */
function idSignals({ ids, renames }: CollectedIds): Map<string, VariantSignal> {
  return new Map<string, VariantSignal>([
    ...[...ids].map(([name, change]): [string, VariantSignal] => [name, change.value]),
    ...[...renames].map(([name, change]): [string, VariantSignal] => [
      name,
      { name: change.to, ...(change.quality === undefined ? {} : { quality: change.quality }) }
    ])
  ])
}

/** The placeholders among `idSignals`: what own entity settings follow (§ Entity settings). */
const placeholderSignals = (collected: CollectedIds): Map<string, VariantSignal> =>
  new Map([...idSignals(collected)].filter(([name]) => isPlaceholder(name)))

/** What the variant's values make of the base's placeholders. */
export function variantPlaceholders(
  base: JsonObject,
  variant: VariantChanges
): Map<string, VariantSignal> {
  const parameters = variantTargets(base)
  const { matches } = matchValues(parameters, variant.values)
  return placeholderSignals(collect(parameters, variant, matches))
}

/** Sorts the matched values into id and number changes, and refreshes out-of-date keys. */
function collect(
  parameters: readonly BaseParameter[],
  variant: VariantChanges,
  matches: readonly Match[]
): Collected {
  const out: Collected = {
    ids: new Map(),
    renames: new Map(),
    numbers: [],
    conflicts: [],
    badNumbers: [],
    values: [...variant.values]
  }
  const byBase = new Map<number, NumberChange>()
  // Lower in the list wins when two set parameters share a base value.
  const ordered = [...matches].sort((a, b) => a.parameter.index - b.parameter.index)
  for (const { value: i, parameter } of ordered) {
    const value = variant.values[i]!
    const key = keyOf(parameter, parameters)
    if (JSON.stringify(key) !== JSON.stringify(value.key)) out.values[i] = { ...value, key }
    if (value.type === 'id') collectId(out, parameter, value.value)
    else collectNumber(out, byBase, parameter, value.value)
  }
  out.numbers = [...byBase.values()].filter((n) => n.from !== n.to)
  return out
}

/**
 * A set id value: a fill, or a rename to another placeholder. A settings
 * value cannot take a placeholder: it has no entry to declare it, so the game
 * could not place the blueprint.
 */
function collectId(out: Collected, parameter: BaseParameter, value: VariantSignal): void {
  if (parameter.id === undefined) return
  if (isPlaceholder(value.name)) {
    const { quality } = value
    if (!parameter.setting && (value.name !== parameter.id || quality !== undefined))
      out.renames.set(parameter.id, {
        parameter,
        to: value.name,
        ...(quality === undefined ? {} : { quality })
      })
    return
  }
  // Also when the name is the same: the quality may be new, and the entry is filled in.
  out.ids.set(parameter.id, { parameter, value, uses: [] })
}

/** A set number value, unless an earlier one with the same base value wants another. */
function collectNumber(
  out: Collected,
  byBase: Map<number, NumberChange>,
  parameter: BaseParameter,
  to: number
): void {
  const from = wholeNumber(parameter.number)
  if (from === undefined) {
    out.badNumbers.push(parameter)
    return
  }
  const kept = byBase.get(from)
  if (kept === undefined) byBase.set(from, { parameter, from, to })
  else if (kept.to !== to) out.conflicts.push({ parameter, wanted: to, kept })
}

/** Label, description and icons, where the variant has its own. */
function setMeta(blueprint: JsonObject, variant: VariantChanges): void {
  const order = ITEM_ORDER.blueprint
  const set = (key: string, value: JsonValue | undefined): void => {
    if (value === undefined) delete blueprint[key]
    else if (key in blueprint) blueprint[key] = value
    else insertKey(blueprint, key, value, order)
  }
  if (variant.label !== undefined) set('label', variant.label || undefined)
  if (variant.description !== undefined) set('description', variant.description || undefined)
  if (variant.icons === null) set('icons', undefined)
  else if (variant.icons !== undefined)
    set(
      'icons',
      variant.icons.map(({ signal, index }) => ({ signal: { ...signal }, index }))
    )
}

/**
 * Where a new entry key goes, as in the corpus: `parameter`,
 * `quality-condition` and the dependency after `id`, `variable` after `name`.
 */
const ENTRY_ORDER = [
  'type',
  'not-parametrised',
  'number',
  'name',
  'variable',
  'id',
  'parameter',
  'quality-condition',
  ...RELATION_KINDS,
  'formula',
  'dependent'
]

/**
 * The parameter entries: a filled id entry names its value and is no longer
 * asked (`parameter: false`, the shape the game writes for a listed signal);
 * a renamed one names its new placeholder and stays asked; entries that refer
 * to either (`ingredient-of`, § Dependencies) follow, and so do formulas that read a renamed
 * placeholder (`p0_s` → `p1_s`). Every number entry whose base value was
 * replaced takes the new value, since its settings now hold it (the game
 * matches numbers by value); a dependent entry keeps its formula, so the game
 * still computes it. Settings values have no entry.
 */
function updateEntries(
  blueprint: JsonObject,
  parameters: readonly BaseParameter[],
  { ids, renames, numbers }: Collected
): void {
  const list = blueprint['parameters']
  if (!Array.isArray(list)) return
  const filled = new Map([...ids.values()].map((c) => [c.parameter.index, c]))
  const renamed = new Map([...renames.values()].map((c) => [c.parameter.index, c]))
  const replaced = new Map(numbers.map((n) => [n.from, n.to]))
  const placeholders = new Map(
    [...renames].flatMap(([from, c]): [string, string][] => (from === c.to ? [] : [[from, c.to]]))
  )
  const follow = new Map<string, string>([
    ...[...ids].map(([from, c]): [string, string] => [from, c.value.name]),
    ...placeholders
  ])
  for (const parameter of parameters) {
    const entry = parameter.setting ? undefined : list[parameter.index]
    if (!isJsonObject(entry)) continue
    changeId(entry, filled.get(parameter.index), renamed.get(parameter.index))
    followReferences(entry, follow)
    replaceEntryNumber(entry, parameter, replaced)
  }
  renameFormulas(list, (formula) => renameFormulaPlaceholders(formula, placeholders))
}

/** A filled or renamed id entry: its `id`, and its condition when the value has a quality. */
function changeId(
  entry: JsonObject,
  fill: IdChange | undefined,
  rename: PlaceholderChange | undefined
): void {
  if (fill) {
    fillEntry(entry, fill.value)
    if (fill.value.quality !== undefined) setCondition(entry, fill.value.quality, false)
  }
  if (rename) {
    entry['id'] = rename.to
    // A filled-in (unticked) entry given a placeholder again: the game must ask for it.
    if (!isPlaceholder(rename.parameter.id)) delete entry['parameter']
    if (rename.quality !== undefined) setCondition(entry, rename.quality, true)
  }
}

/** Rewrites every formula of a parameter list. */
export function renameFormulas(
  list: readonly JsonValue[],
  rename: (formula: string) => string
): void {
  for (const entry of list) {
    if (!isJsonObject(entry)) continue
    const formula = entry['formula']
    if (typeof formula === 'string') entry['formula'] = rename(formula)
  }
}

/** A filled id entry names its value and is listed, unticked. */
function fillEntry(entry: JsonObject, value: VariantSignal): void {
  entry['id'] = value.name
  if ('parameter' in entry) entry['parameter'] = false
  else insertKey(entry, 'parameter', false, ENTRY_ORDER)
}

/**
 * A value's quality becomes the entry's `quality-condition`, `=` that
 * quality, so the game's check agrees with the references (asked by the user
 * on 2026-12-08). An asked entry without one gets it too, in the shape the
 * game writes; a filled one is no longer asked, so none is added.
 */
function setCondition(entry: JsonObject, quality: string, add: boolean): void {
  const condition = entry['quality-condition']
  if (isJsonObject(condition)) {
    condition['quality'] = quality
    condition['comparator'] = '='
  } else if (add) insertKey(entry, 'quality-condition', { quality, comparator: '=' }, ENTRY_ORDER)
}

/** A dependency (`ingredient-of`) follows a filled or renamed id. */
function followReferences(entry: JsonObject, follow: ReadonlyMap<string, string>): void {
  for (const key of RELATION_KINDS) {
    const target = entry[key]
    const to = typeof target === 'string' ? follow.get(target) : undefined
    if (to !== undefined) entry[key] = to
  }
}

/** Makes an id entry depend on another one, or on nothing (`null`). */
export function writeRelation(entry: JsonObject, relation: Relation | null): void {
  for (const kind of RELATION_KINDS) if (kind !== relation?.kind) delete entry[kind]
  if (!relation) return
  if (relation.kind in entry) entry[relation.kind] = relation.of
  else insertKey(entry, relation.kind, relation.of, ENTRY_ORDER)
}

/**
 * The variant's own names, variables, formulas or dependencies (§ Renaming, § Formulas),
 * each written with `write` into the entry it matches (by the rules of
 * § Matching, over the entries only). Returns them with refreshed keys, the
 * ones that were written, and those that match nothing.
 */
function applyOwn<T extends Pick<ParameterValue, 'key' | 'type'>>(
  blueprint: JsonObject,
  entries: readonly BaseParameter[],
  items: readonly T[],
  write: (entry: JsonObject, item: T, parameter: BaseParameter) => void
): { own: T[]; applied: BaseParameter[]; orphans: T[] } {
  const own = [...items]
  const list = blueprint['parameters']
  const { matches, orphans } = matchValues(entries, items, { byNumber: false })
  for (const { value: i, parameter } of matches) {
    const item = items[i]!
    const key = keyOf(parameter, entries)
    if (JSON.stringify(key) !== JSON.stringify(item.key)) own[i] = { ...item, key }
    const entry = Array.isArray(list) ? list[parameter.index] : undefined
    if (isJsonObject(entry)) write(entry, item, parameter)
  }
  return { own, applied: matches.map((m) => m.parameter), orphans: orphans.map((i) => items[i]!) }
}

/**
 * The variant's own formula variables (§ Renaming), written into the number
 * entries they match, and every formula of the list that reads a renamed
 * variable follows, in one pass.
 */
function applyVariables(
  blueprint: JsonObject,
  entries: readonly BaseParameter[],
  variables: readonly VariantVariable[]
): { own: VariantVariable[]; orphans: VariantVariable[] } {
  const renamed = new Map<string, string>()
  const result = applyOwn(blueprint, entries, variables, (entry, { variable }, parameter) => {
    if (parameter.variable !== undefined && parameter.variable !== variable)
      renamed.set(parameter.variable, variable)
    writeEntryText(entry, 'variable', variable)
  })
  const list = blueprint['parameters']
  if (Array.isArray(list))
    renameFormulas(list, (formula) => renameFormulaVariables(formula, renamed))
  return result
}

/** An entry's `name`, `variable` or `formula`, in its place or where the game writes it. */
export function writeEntryText(
  entry: JsonObject,
  key: 'name' | 'variable' | 'formula',
  text: string
): void {
  if (key in entry) entry[key] = text
  else insertKey(entry, key, text, ENTRY_ORDER)
}

/** An entry's flag, in its place or where the game writes it; `undefined` removes it. */
export function writeEntryFlag(
  entry: JsonObject,
  key: 'not-parametrised' | 'parameter' | 'dependent',
  value: boolean | undefined
): void {
  if (value === undefined) delete entry[key]
  else if (key in entry) entry[key] = value
  else insertKey(entry, key, value, ENTRY_ORDER)
}

/** Entries only excluded entities used are listed but no longer asked (§ Excluded entities). */
function untick(blueprint: JsonObject, entries: readonly BaseParameter[]): void {
  const list = blueprint['parameters']
  if (!Array.isArray(list)) return
  for (const p of entries) {
    const entry = list[p.index]
    if (!isJsonObject(entry)) continue
    if (p.type === 'id') writeEntryFlag(entry, 'parameter', false)
    else writeEntryFlag(entry, 'not-parametrised', true)
  }
}

/** A number entry whose base value was replaced takes the new one. */
function replaceEntryNumber(
  entry: JsonObject,
  parameter: BaseParameter,
  replaced: ReadonlyMap<number, number>
): void {
  if (parameter.type !== 'number') return
  const to = replaced.get(wholeNumber(parameter.number) ?? Number.NaN)
  if (to !== undefined) entry['number'] = String(to)
}

/**
 * A formula typed against the resolved blueprint, in the base's names, as the
 * definition stores it (10 § Formulas): renamed variables and placeholders go
 * back to the base's, so the formula follows when they are renamed again.
 * Names the variant did not rename stay as typed.
 */
export function formulaInBaseNames(
  base: JsonObject,
  variant: VariantChanges,
  formula: string
): string {
  const resolved = new Map(
    parametersOf(resolveVariant(base, variant).blueprint).map((p) => [p.index, p])
  )
  const placeholders = new Map<string, string>()
  const variables = new Map<string, string>()
  const note = (
    map: Map<string, string>,
    to: string | undefined,
    from: string | undefined
  ): void => {
    if (to !== undefined && from !== undefined && to !== from && !map.has(to)) map.set(to, from)
  }
  for (const p of parametersOf(base)) {
    const now = resolved.get(p.index)
    if (isPlaceholder(p.id) && isPlaceholder(now?.id)) note(placeholders, now?.id, p.id)
    note(variables, now?.variable, p.variable)
  }
  return renameFormulaVariables(renameFormulaPlaceholders(formula, placeholders), variables)
}

/**
 * The definition as Save writes it (10 § Matching): values matched by a loose
 * rule get their parameter's current key, so a later base change cannot
 * match them to another parameter. Orphans and order are kept. Unchanged when
 * the base is no single blueprint.
 */
export function rekeyVariant(base: BlueprintEnvelope, variant: VariantDef): VariantDef {
  const resolved = resolveEnvelope(base, variant)
  if (!resolved) return variant
  const { values, names, variables, formulas, relations, entities, excluded } = resolved.result
  return {
    ...variant,
    values,
    ...(variant.names ? { names } : {}),
    ...(variant.variables ? { variables } : {}),
    ...(variant.formulas ? { formulas } : {}),
    ...(variant.relations ? { relations } : {}),
    ...(variant.entities ? { entities } : {}),
    ...(variant.excluded ? { excluded } : {})
  }
}

/**
 * A variant's envelope from its base's envelope (10 § Editing a variant), or
 * null when the base is no single blueprint.
 */
export function resolveEnvelope(
  base: BlueprintEnvelope,
  variant: VariantChanges,
  db?: PrototypeDb
): { envelope: BlueprintEnvelope; result: ResolveResult } | null {
  if (!('blueprint' in base)) return null
  const result = resolveVariant(base.blueprint, variant, db)
  return { envelope: { blueprint: result.blueprint }, result }
}

/**
 * The values of `variant` that match a parameter of the saved base `before`
 * but none of `after` (10 § Updating the base): what saving `after` would
 * turn into orphans.
 */
export function newOrphans(
  before: BlueprintEnvelope,
  after: BlueprintEnvelope,
  variant: Pick<VariantDef, 'values'>
): ParameterValue[] {
  const orphansIn = (envelope: BlueprintEnvelope): Set<number> =>
    'blueprint' in envelope
      ? new Set(matchValues(variantTargets(envelope.blueprint), variant.values).orphans)
      : new Set(variant.values.map((_, i) => i))
  const was = orphansIn(before)
  return [...orphansIn(after)].filter((i) => !was.has(i)).map((i) => variant.values[i]!)
}
