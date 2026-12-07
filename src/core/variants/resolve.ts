import { isJsonObject, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { ITEM_ORDER } from '../edit/book'
import { copy } from '../edit/properties'
import { insertKey } from '../edit/wires'
import type { PrototypeDb } from '../prototypes'
import { renameIds, replaceIds, replaceNumbers, type IdUse } from './fields'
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
  type VariantSignal
} from './types'
import { variantWarnings, type VariantWarning } from './warnings'

/**
 * Works out a variant's blueprint from its base (docs/spec/10-variants.md
 * § Resolving). Pure: the base is not changed, and the same inputs give the
 * same blueprint.
 */

export type VariantChanges = Pick<
  VariantDef,
  'label' | 'description' | 'icons' | 'values' | 'names'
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
  warnings: VariantWarning[]
}

/** A set id value, and where it was used, for the warnings. */
export interface IdChange {
  parameter: BaseParameter
  value: VariantSignal
  uses: IdUse[]
}

/**
 * A set id value that is another placeholder (§ Resolving step 2): the
 * references are renamed and keep their kind, and the entry stays asked.
 */
export interface PlaceholderChange {
  parameter: BaseParameter
  to: string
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
  /** Dependent parameters the variant sets: no longer computed by the game. */
  overridden: Set<number>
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
  // Fills first, then renames: a placeholder renamed onto one that is filled is not filled.
  replaceIds(
    blueprint,
    new Map([...ids].map(([name, change]) => [name, change.value])),
    (name, use) => ids.get(name)?.uses.push(use)
  )
  renameIds(blueprint, new Map([...renames].map(([from, change]) => [from, change.to])))
  replaceNumbers(blueprint, new Map(numbers.map((n) => [n.from, n.to])))
  updateEntries(blueprint, parameters, collected)
  const named = applyNames(blueprint, parametersOf(base), variant.names ?? [])

  return {
    blueprint,
    values,
    orphans: orphans.map((i) => variant.values[i]!),
    names: named.names,
    nameOrphans: named.orphans,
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
    overridden: new Set(),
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
    if (value.type === 'id') {
      if (parameter.id === undefined) continue
      if (isPlaceholder(value.value.name)) {
        if (value.value.name !== parameter.id)
          out.renames.set(parameter.id, { parameter, to: value.value.name })
        continue
      }
      // Also when the name is the same: the quality may be new, and the entry is filled in.
      out.ids.set(parameter.id, { parameter, value: value.value, uses: [] })
      continue
    }
    const from = wholeNumber(parameter.number)
    if (from === undefined) {
      out.badNumbers.push(parameter)
      continue
    }
    const kept = byBase.get(from)
    if (kept === undefined) byBase.set(from, { parameter, from, to: value.value })
    else if (kept.to !== value.value) {
      out.conflicts.push({ parameter, wanted: value.value, kept })
      continue
    }
    if (parameter.dependent) out.overridden.add(parameter.index)
  }
  out.numbers = [...byBase.values()].filter((n) => n.from !== n.to)
  return out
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

/** Where a new `parameter` key goes: right after `id`, as in the corpus. */
const ENTRY_ORDER = ['type', 'name', 'id', 'parameter']

/** Entry keys that refer to another id parameter. */
const ENTRY_REFERENCES = ['ingredient-of']

/**
 * The parameter entries: a filled id entry names its value and is no longer
 * asked (`parameter: false`, the shape the game writes for a listed signal);
 * a renamed one names its new placeholder and stays asked; entries that refer
 * to either (`ingredient-of`) follow. Every number entry whose base value was
 * replaced takes the new value, since its settings now hold it (the game
 * matches numbers by value), and a dependent entry the variant sets becomes a
 * plain number. Settings values have no entry.
 */
function updateEntries(
  blueprint: JsonObject,
  parameters: readonly BaseParameter[],
  { ids, renames, numbers, overridden }: Collected
): void {
  const list = blueprint['parameters']
  if (!Array.isArray(list)) return
  const filled = new Map([...ids.values()].map((c) => [c.parameter.index, c]))
  const renamed = new Map([...renames.values()].map((c) => [c.parameter.index, c]))
  const replaced = new Map(numbers.map((n) => [n.from, n.to]))
  const follow = new Map<string, string>([
    ...[...ids].map(([from, c]): [string, string] => [from, c.value.name]),
    ...[...renames].map(([from, c]): [string, string] => [from, c.to])
  ])
  for (const parameter of parameters) {
    const entry = parameter.setting ? undefined : list[parameter.index]
    if (!isJsonObject(entry)) continue
    const change = filled.get(parameter.index)
    if (change) fillEntry(entry, change.value)
    const rename = renamed.get(parameter.index)
    if (rename) entry['id'] = rename.to
    followReferences(entry, follow)
    replaceEntryNumber(entry, parameter, replaced)
    if (overridden.has(parameter.index)) {
      delete entry['dependent']
      delete entry['formula']
    }
  }
}

/** A filled id entry names its value and is listed, unticked. */
function fillEntry(entry: JsonObject, value: VariantSignal): void {
  entry['id'] = value.name
  if ('parameter' in entry) entry['parameter'] = false
  else insertKey(entry, 'parameter', false, ENTRY_ORDER)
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
  const { matches, orphans } = matchValues(entries, names)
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
  const { values, names } = resolved.result
  return { ...variant, values, ...(variant.names ? { names } : {}) }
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
