import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { ITEM_ORDER } from '../edit/book'
import { copy } from '../edit/properties'
import { insertKey } from '../edit/wires'
import type { PrototypeDb } from '../prototypes'
import { replaceIds, replaceNumbers, type IdUse } from './fields'
import { matchValues } from './match'
import {
  keyOf,
  parametersOf,
  type BaseParameter,
  type ParameterValue,
  type VariantDef,
  type VariantSignal
} from './types'
import { variantWarnings, type VariantWarning } from './warnings'

/**
 * Works out a variant's blueprint from its base (docs/spec/10-variants.md
 * § Resolving). Pure: the base is not changed, and the same inputs give the
 * same blueprint.
 */

export type VariantChanges = Pick<VariantDef, 'label' | 'description' | 'icons' | 'values'>

export interface ResolveResult {
  blueprint: JsonObject
  /** The variant's values in order, with out-of-date keys refreshed (saved with the variant). */
  values: ParameterValue[]
  /** Values that match no parameter of the base; they are skipped. */
  orphans: ParameterValue[]
  warnings: VariantWarning[]
}

/** A set id value, and where it was used, for the warnings. */
export interface IdChange {
  parameter: BaseParameter
  value: VariantSignal
  uses: IdUse[]
}

/** A set number value whose base value it replaces. */
export interface NumberChange {
  parameter: BaseParameter
  from: number
  to: number
}

export function resolveVariant(
  base: JsonObject,
  variant: VariantChanges,
  db?: PrototypeDb
): ResolveResult {
  const blueprint = copy(base)
  const parameters = parametersOf(base)
  const { matches, orphans } = matchValues(parameters, variant.values)

  const ids = new Map<string, IdChange>()
  const numbers: NumberChange[] = []
  const badNumbers: BaseParameter[] = []
  const values = [...variant.values]
  for (const { value: i, parameter } of matches) {
    const value = variant.values[i]!
    const key = keyOf(parameter, parameters)
    if (JSON.stringify(key) !== JSON.stringify(value.key)) values[i] = { ...value, key }
    if (value.type === 'id') {
      if (parameter.id !== undefined && value.value.name !== parameter.id)
        ids.set(parameter.id, { parameter, value: value.value, uses: [] })
      continue
    }
    const from = Number(parameter.number)
    if (!Number.isInteger(from)) badNumbers.push(parameter)
    else if (from !== value.value) numbers.push({ parameter, from, to: value.value })
  }

  setMeta(blueprint, variant)
  replaceIds(
    blueprint,
    new Map([...ids].map(([name, change]) => [name, change.value])),
    (name, use) => ids.get(name)?.uses.push(use)
  )
  replaceNumbers(blueprint, new Map(numbers.map((n) => [n.from, n.to])))
  updateEntries(blueprint, ids, numbers)

  return {
    blueprint,
    values,
    orphans: orphans.map((i) => variant.values[i]!),
    warnings: variantWarnings({
      base,
      blueprint,
      parameters,
      ids: [...ids.values()],
      numbers,
      badNumbers,
      orphans: orphans.map((i) => variant.values[i]!),
      ...(db ? { db } : {})
    })
  }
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

/**
 * The parameter entries: a filled id entry names its value and is no longer
 * asked (`parameter: false`, the shape the game writes for a listed signal);
 * other entries that point at it (`ingredient-of`) follow. A number entry
 * takes the new value as the one the game asks with.
 */
function updateEntries(
  blueprint: JsonObject,
  ids: ReadonlyMap<string, IdChange>,
  numbers: readonly NumberChange[]
): void {
  const list = blueprint['parameters']
  if (!Array.isArray(list)) return
  const filled = new Set([...ids.values()].map((c) => c.parameter.index))
  list.forEach((entry, index) => {
    if (!isJsonObject(entry)) return
    if (filled.has(index)) {
      const change = [...ids.values()].find((c) => c.parameter.index === index)!
      entry['id'] = change.value.name
      if ('parameter' in entry) entry['parameter'] = false
      else insertKey(entry, 'parameter', false, ENTRY_ORDER)
    }
    for (const key of Object.keys(entry)) {
      const value = entry[key]
      if (key === 'id' || typeof value !== 'string') continue
      const change = ids.get(value)
      if (change) entry[key] = change.value.name
    }
  })
  for (const change of numbers) {
    const entry = list[change.parameter.index]
    if (isJsonObject(entry)) entry['number'] = String(change.to)
  }
}
