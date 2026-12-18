import { isJsonObject, type BlueprintEnvelope, type JsonObject } from '../codec'
import { removeReferences } from '../edit/entities'
import { renumberEntities } from '../edit/export'
import { parseFormula, variablesOf } from '../subbp/formula'
import { BaseEntities, entitiesOf, entityTitle, matchKeys } from './entities'
import { numberSlotValues, settingSignals } from './fields'
import {
  isGameVariable,
  parametersOf,
  wholeNumber,
  type BaseParameter,
  type VariantDef,
  type VariantEntityKey
} from './types'

/**
 * Entities of the base that a variant leaves out (docs/spec/10-variants.md
 * § Excluded entities): finding them again, taking them out of the resolved
 * blueprint with what refers to them, and unticking the parameters only they
 * used.
 */

/** An excluded entity as it would have been resolved, for the canvas to draw faded. */
export interface ExcludedEntity {
  /** Its index in the base's entities. */
  index: number
  entity: JsonObject
}

export interface ExcludeResult {
  /** The exclusions in order, with out-of-date keys refreshed. */
  excluded: VariantEntityKey[]
  /** Exclusions whose entity is no longer in the base; they are skipped. */
  orphans: VariantEntityKey[]
  /** For each entity of the resolved blueprint, the index of its base entity. */
  baseIndexes: number[]
  /** The entities taken out, in base order. */
  entities: ExcludedEntity[]
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

/** The base indexes `keys` match, by position in `keys`. */
function matchExcluded(
  base: JsonObject,
  keys: readonly VariantEntityKey[]
): { from: BaseEntities; matched: Map<number, number> } {
  const from = new BaseEntities(base)
  return { from, matched: matchKeys(from, keys) }
}

/**
 * Takes the excluded entities out of `blueprint`, which is resolved but for
 * them and has the base's entities in order: their wires, train schedule
 * locomotives and stock connections go with them, and what is left is
 * numbered 1..n again. Nothing changes when nothing is excluded.
 */
export function applyExcluded(
  blueprint: JsonObject,
  base: JsonObject,
  keys: readonly VariantEntityKey[]
): ExcludeResult {
  const list = blueprint['entities']
  const count = Array.isArray(list) ? list.length : 0
  if (keys.length === 0)
    return { excluded: [], orphans: [], baseIndexes: range(count), entities: [] }
  if (!Array.isArray(list))
    return { excluded: [...keys], orphans: [...keys], baseIndexes: [], entities: [] }
  const { from, matched } = matchExcluded(base, keys)
  const out = new Set(matched.values())
  const entities: ExcludedEntity[] = []
  const numbers = new Set<number>()
  const baseIndexes: number[] = []
  const kept = list.filter((item, index) => {
    if (!out.has(index)) {
      baseIndexes.push(index)
      return true
    }
    if (isJsonObject(item)) {
      entities.push({ index, entity: item })
      const n = item['entity_number']
      if (typeof n === 'number') numbers.add(n)
    }
    return false
  })
  if (out.size > 0) {
    blueprint['entities'] = kept
    removeReferences(blueprint, numbers)
    renumberEntities(blueprint)
  }
  return {
    excluded: keys.map((key, at) => refreshedKey(from, key, matched.get(at))),
    orphans: keys.filter((_, at) => !matched.has(at)),
    baseIndexes,
    entities
  }
}

/** A key as its entity has it now; the same object when nothing changed. */
function refreshedKey(
  base: BaseEntities,
  key: VariantEntityKey,
  index: number | undefined
): VariantEntityKey {
  const now = index === undefined ? undefined : base.key(index)
  return now === undefined || JSON.stringify(now) === JSON.stringify(key) ? key : now
}

/** The base indexes a variant excludes. */
export function excludedIndexes(
  base: JsonObject,
  keys: readonly VariantEntityKey[] | undefined
): Set<number> {
  if (!keys?.length) return new Set()
  return new Set(matchExcluded(base, keys).matched.values())
}

/** What a blueprint's settings use: signal names and whole amounts. */
interface Uses {
  ids: ReadonlySet<string>
  numbers: ReadonlySet<number>
}

const usesOf = (blueprint: JsonObject): Uses => ({
  ids: new Set(settingSignals(blueprint).keys()),
  numbers: new Set(numberSlotValues(blueprint))
})

function uses(parameter: BaseParameter, { ids, numbers }: Uses): boolean {
  if (parameter.type === 'id') return parameter.id !== undefined && ids.has(parameter.id)
  const value = wholeNumber(parameter.number)
  return value !== undefined && numbers.has(value)
}

/** The variables a formula reads; game variables (`p0_s`) as the placeholder they read. */
function formulaReads(formula: string | undefined): Set<string> {
  if (formula === undefined) return new Set()
  const parsed = parseFormula(formula)
  // A formula the parser cannot read (`min(lim,100)`) still reads every name it mentions.
  const names = parsed ? variablesOf(parsed) : (formula.match(/[A-Za-z_]\w*/g) ?? [])
  return new Set(
    names.map((name) => (isGameVariable(name) ? `parameter-${/^p(\d+)/.exec(name)![1]}` : name))
  )
}

/** Whether `reader` needs `entry` to be asked: its formula or its dependency reads it. */
function reads(reader: BaseParameter, entry: BaseParameter): boolean {
  if (entry.type === 'id') {
    if (entry.id === undefined) return false
    return reader.relation?.of === entry.id || formulaReads(reader.formula).has(entry.id)
  }
  return entry.variable !== undefined && formulaReads(reader.formula).has(entry.variable)
}

/**
 * The asked entries of `after` that the settings of `before` used and those
 * of `after` no longer do, unless an entry that stays asked reads them: what
 * the variant unticks (`parameter: false`, `not-parametrised: true`).
 */
export function unusedEntries(before: JsonObject, after: JsonObject): BaseParameter[] {
  const entries = parametersOf(after)
  const was = usesOf(before)
  const now = usesOf(after)
  const unused = new Set(
    entries.filter((p) => p.asked && uses(p, was) && !uses(p, now)).map((p) => p.index)
  )
  let changed = unused.size > 0
  while (changed) {
    changed = false
    for (const index of unused) {
      const entry = entries.find((p) => p.index === index)!
      const needed = entries.some((r) => r.asked && !unused.has(r.index) && reads(r, entry))
      if (needed) {
        unused.delete(index)
        changed = true
      }
    }
  }
  return entries.filter((p) => unused.has(p.index))
}

export interface ExcludedRow {
  /** Index in the definition's `excluded`. */
  at: number
  /** Index in the base's entities. */
  index: number
  title: string
}

/** What the inspector lists: the excluded entities in base order, and the orphans. */
export function excludedRows(
  base: JsonObject,
  variant: Pick<VariantDef, 'excluded'>
): { rows: ExcludedRow[]; orphans: { at: number; title: string }[] } {
  const keys = variant.excluded ?? []
  if (keys.length === 0) return { rows: [], orphans: [] }
  const { from, matched } = matchExcluded(base, keys)
  const rows = [...matched].map(([at, index]) => ({
    at,
    index,
    title: entityTitle(from.key(index) ?? keys[at]!)
  }))
  return {
    rows: rows.toSorted((a, b) => a.index - b.index),
    orphans: keys.flatMap((key, at) => (matched.has(at) ? [] : [{ at, title: entityTitle(key) }]))
  }
}

/** The keys exclusions of the base entities at `indexes` get, skipping those already excluded. */
export function excludeKeys(
  base: JsonObject,
  variant: Pick<VariantDef, 'excluded'>,
  indexes: Iterable<number>
): VariantEntityKey[] {
  const from = new BaseEntities(base)
  const already = excludedIndexes(base, variant.excluded)
  const count = entitiesOf(base).length
  const out: VariantEntityKey[] = []
  for (const index of new Set(indexes)) {
    if (already.has(index) || index < 0 || index >= count) continue
    const key = from.key(index)
    if (key) out.push(key)
  }
  return out
}

/**
 * An orphan exclusion of `before` that would exclude an entity in `after`:
 * including an entity again must not let an orphan take its place unseen (as
 * `entityTakeover` checks for own settings).
 */
export function excludedTakeover(
  base: JsonObject,
  before: readonly VariantEntityKey[],
  after: readonly VariantEntityKey[]
): VariantEntityKey | undefined {
  const was = matchExcluded(base, before).matched
  const orphans = new Set(before.filter((_, at) => !was.has(at)))
  if (orphans.size === 0) return undefined
  return [...matchExcluded(base, after).matched.keys()]
    .map((at) => after[at]!)
    .find((key) => orphans.has(key))
}

/** Why an entity cannot be included again while `orphan` would exclude it instead. */
export const excludedTakeoverMessage = (orphan: VariantEntityKey): string =>
  `The exclusion of “${entityTitle(orphan)}”, which is no longer in the base, would take its place. Remove it first.`

/** Exclusions with an entity in the saved base but none in the next one (§ Updating the base). */
export function newExcludedOrphans(
  before: BlueprintEnvelope,
  after: BlueprintEnvelope,
  variant: Pick<VariantDef, 'excluded'>
): VariantEntityKey[] {
  const keys = variant.excluded ?? []
  if (keys.length === 0) return []
  const matchedIn = (envelope: BlueprintEnvelope): Map<number, number> =>
    'blueprint' in envelope ? matchExcluded(envelope.blueprint, keys).matched : new Map()
  const was = matchedIn(before)
  const is = matchedIn(after)
  return keys.filter((_, at) => was.has(at) && !is.has(at))
}

/** "inserter at 3, 5 (excluded)" */
export const excludedText = (key: VariantEntityKey): string => `${entityTitle(key)} (excluded)`
