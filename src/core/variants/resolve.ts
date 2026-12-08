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
import { matchValues, type Match } from './match'
import { variantTargets } from './targets'
import {
  isPlaceholder,
  keyOf,
  parametersOf,
  wholeNumber,
  type BaseParameter,
  type ParameterValue,
  type VariantDef,
  type VariantName,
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
  'label' | 'description' | 'icons' | 'values' | 'names' | 'variables'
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
  replaceIds(
    blueprint,
    new Map<string, VariantSignal>([
      ...[...ids].map(([name, change]): [string, VariantSignal] => [name, change.value]),
      ...[...renames].map(([name, change]): [string, VariantSignal] => [
        name,
        { name: change.to, ...(change.quality === undefined ? {} : { quality: change.quality }) }
      ])
    ]),
    (name, use) => ids.get(name)?.uses.push(use)
  )
  replaceNumbers(blueprint, new Map(numbers.map((n) => [n.from, n.to])))
  updateEntries(blueprint, parameters, collected)
  const entries = parametersOf(base)
  const named = applyNames(blueprint, entries, variant.names ?? [])
  const variables = applyVariables(blueprint, entries, variant.variables ?? [])

  return {
    blueprint,
    values,
    orphans: orphans.map((i) => variant.values[i]!),
    names: named.names,
    nameOrphans: named.orphans,
    variables: variables.variables,
    variableOrphans: variables.orphans,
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
      ...(db ? { db } : {})
    })
  }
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
 * Where a new entry key goes, as in the corpus: `parameter` and
 * `quality-condition` after `id`, `variable` after `name`.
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
  'formula',
  'dependent'
]

/** Entry keys that refer to another id parameter. */
const ENTRY_REFERENCES = ['ingredient-of']

/**
 * The parameter entries: a filled id entry names its value and is no longer
 * asked (`parameter: false`, the shape the game writes for a listed signal);
 * a renamed one names its new placeholder and stays asked; entries that refer
 * to either (`ingredient-of`) follow, and so do formulas that read a renamed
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
    if (rename.quality !== undefined) setCondition(entry, rename.quality, true)
  }
}

/** Rewrites every formula of a parameter list. */
function renameFormulas(list: readonly JsonValue[], rename: (formula: string) => string): void {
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

/** `ingredient-of` follows a filled or renamed id. */
function followReferences(entry: JsonObject, follow: ReadonlyMap<string, string>): void {
  for (const key of ENTRY_REFERENCES) {
    const target = entry[key]
    const to = typeof target === 'string' ? follow.get(target) : undefined
    if (to !== undefined) entry[key] = to
  }
}

/**
 * The variant's own parameter names (§ Renaming), written into the entries
 * they match (by the rules of § Matching, over the entries only). Returns the
 * names with refreshed keys, and those that match nothing.
 */
function applyNames(
  blueprint: JsonObject,
  entries: readonly BaseParameter[],
  names: readonly VariantName[]
): { names: VariantName[]; orphans: VariantName[] } {
  const out = [...names]
  if (!names.length) return { names: out, orphans: [] }
  const list = blueprint['parameters']
  const { matches, orphans } = matchValues(entries, names, { byNumber: false })
  for (const { value: i, parameter } of matches) {
    const name = names[i]!
    const key = keyOf(parameter, entries)
    if (JSON.stringify(key) !== JSON.stringify(name.key)) out[i] = { ...name, key }
    const entry = Array.isArray(list) ? list[parameter.index] : undefined
    if (!isJsonObject(entry)) continue
    if ('name' in entry) entry['name'] = name.name
    else insertKey(entry, 'name', name.name, ENTRY_ORDER)
  }
  return { names: out, orphans: orphans.map((i) => names[i]!) }
}

/**
 * The variant's own formula variables (§ Renaming), written into the number
 * entries they match (as names are matched), and every formula of the list
 * that reads a renamed variable follows, in one pass. Returns the variables
 * with refreshed keys, and those that match nothing.
 */
function applyVariables(
  blueprint: JsonObject,
  entries: readonly BaseParameter[],
  variables: readonly VariantVariable[]
): { variables: VariantVariable[]; orphans: VariantVariable[] } {
  const out = [...variables]
  const list = blueprint['parameters']
  if (!variables.length || !Array.isArray(list)) return { variables: out, orphans: [...variables] }
  const { matches, orphans } = matchValues(entries, variables, { byNumber: false })
  const renamed = new Map<string, string>()
  for (const { value: i, parameter } of matches) {
    const variable = variables[i]!
    const key = keyOf(parameter, entries)
    if (JSON.stringify(key) !== JSON.stringify(variable.key)) out[i] = { ...variable, key }
    if (parameter.variable !== undefined && parameter.variable !== variable.variable)
      renamed.set(parameter.variable, variable.variable)
    const entry = list[parameter.index]
    if (isJsonObject(entry)) writeVariable(entry, variable.variable)
  }
  renameFormulas(list, (formula) => renameFormulaVariables(formula, renamed))
  return { variables: out, orphans: orphans.map((i) => variables[i]!) }
}

/** An entry's `variable`, in its place or after `name`. */
function writeVariable(entry: JsonObject, variable: string): void {
  if ('variable' in entry) entry['variable'] = variable
  else insertKey(entry, 'variable', variable, ENTRY_ORDER)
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
 * The definition as Save writes it (10 § Matching): values matched by a loose
 * rule get their parameter's current key, so a later base change cannot
 * match them to another parameter. Orphans and order are kept. Unchanged when
 * the base is no single blueprint.
 */
export function rekeyVariant(base: BlueprintEnvelope, variant: VariantDef): VariantDef {
  const resolved = resolveEnvelope(base, variant)
  if (!resolved) return variant
  const { values, names, variables } = resolved.result
  return {
    ...variant,
    values,
    ...(variant.names ? { names } : {}),
    ...(variant.variables ? { variables } : {})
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
