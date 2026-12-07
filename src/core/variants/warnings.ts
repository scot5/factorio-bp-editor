import { isJsonObject, type JsonObject } from '../codec'
import type { PrototypeDb } from '../prototypes'
import { numberSlotValues } from './fields'
import type { IdChange, NumberChange } from './resolve'
import type { BaseParameter, ParameterValue } from './types'

/**
 * What a variant should tell the user before it is exported
 * (docs/spec/10-variants.md § Warnings). None of these block anything.
 */

export type VariantWarningKind =
  'orphan' | 'shared-value' | 'wrong-kind' | 'quality' | 'ingredient-of' | 'bad-number'

export interface VariantWarning {
  kind: VariantWarningKind
  message: string
}

export interface WarningInput {
  base: JsonObject
  blueprint: JsonObject
  parameters: readonly BaseParameter[]
  ids: readonly IdChange[]
  numbers: readonly NumberChange[]
  badNumbers: readonly BaseParameter[]
  orphans: readonly ParameterValue[]
  db?: PrototypeDb
}

/** How the UI names a parameter: its name, else its id, else its place in the list. */
export function parameterTitle(parameter: Pick<BaseParameter, 'name' | 'id' | 'index'>): string {
  return parameter.name || parameter.id || `Parameter ${parameter.index + 1}`
}

const signalText = (value: { type?: string; name: string; quality?: string }): string =>
  value.quality ? `${value.name} (${value.quality})` : value.name

export function variantWarnings(input: WarningInput): VariantWarning[] {
  return [
    ...input.orphans.map(orphanWarning),
    ...input.badNumbers.map((p) => ({
      kind: 'bad-number' as const,
      message: `${parameterTitle(p)} has no whole number in the base, so it was left as it is.`
    })),
    ...sharedValues(input),
    ...input.ids.flatMap((change) => idWarnings(change, input))
  ]
}

function orphanWarning(value: ParameterValue): VariantWarning {
  const title = value.key.name || value.key.id || `Parameter ${value.key.index + 1}`
  const set = value.type === 'id' ? signalText(value.value) : String(value.value)
  const was =
    value.type === 'number' && value.key.number !== undefined ? `was ${value.key.number}, ` : ''
  return {
    kind: 'orphan',
    message: `No longer in the base: ${title} (${was}set to ${set}).`
  }
}

/**
 * Number parameters are matched by value in game, so two of them with the same
 * value, or one with the value of another setting, change together.
 */
function sharedValues(input: WarningInput): VariantWarning[] {
  return [...sameAsParameters(input), ...sameAsSettings(input)]
}

/** Two number parameters that end up with the same value. */
function sameAsParameters(input: WarningInput): VariantWarning[] {
  const valueOf = new Map<BaseParameter, number>()
  for (const p of input.parameters) {
    const n = Number(p.number)
    if (p.type === 'number' && p.asked && Number.isInteger(n)) valueOf.set(p, n)
  }
  for (const change of input.numbers) valueOf.set(change.parameter, change.to)

  const out: VariantWarning[] = []
  const reported = new Set<string>()
  for (const change of input.numbers) {
    const others = [...valueOf].filter(([p, v]) => p !== change.parameter && v === change.to)
    for (const [other] of others) {
      const pair = [change.parameter.index, other.index].sort((a, b) => a - b).join(',')
      if (reported.has(pair)) continue
      reported.add(pair)
      out.push({
        kind: 'shared-value',
        message: `${parameterTitle(change.parameter)} and ${parameterTitle(other)} are both ${change.to}; the game will change them together.`
      })
    }
  }
  return out
}

/** A number parameter whose new value is already held by a setting that is no parameter's. */
function sameAsSettings(input: WarningInput): VariantWarning[] {
  const parameterValues = new Set(
    input.parameters
      .filter((p) => p.type === 'number')
      .map((p) => Number(p.number))
      .filter(Number.isInteger)
  )
  const plain = new Set(numberSlotValues(input.base).filter((v) => !parameterValues.has(v)))
  return input.numbers
    .filter((change) => plain.has(change.to))
    .map((change) => ({
      kind: 'shared-value',
      message: `${parameterTitle(change.parameter)} is now ${change.to}, the same as another setting; the game will change them together.`
    }))
}

function idWarnings(change: IdChange, input: WarningInput): VariantWarning[] {
  const out: VariantWarning[] = []
  const title = parameterTitle(change.parameter)
  const value = change.value
  const type = value.type ?? 'item'
  const uses = new Set(change.uses)
  const { db } = input

  if (uses.has('item') && type !== 'item')
    out.push({
      kind: 'wrong-kind',
      message: `${title} is used as an item filter, but ${value.name} is a ${type}.`
    })
  if (db && uses.has('recipe') && !db.recipes[value.name])
    out.push({
      kind: 'wrong-kind',
      message: `${title} is used as a recipe, but there is no recipe named ${value.name}.`
    })
  if (db && !knownSignal(db, type, value.name))
    out.push({ kind: 'wrong-kind', message: `${value.name} is not a known ${type}.` })

  const condition = qualityCondition(input.blueprint, change.parameter.index)
  if (db && condition && !qualityPasses(db, value.quality ?? 'normal', condition))
    out.push({
      kind: 'quality',
      message: `${title} asks for quality ${condition.comparator} ${condition.quality}, but ${signalText(value)} is not.`
    })

  return [...out, ...ingredientWarnings(change, input)]
}

/** Asked parameters that are ingredients of a parameter the variant fills in. */
function ingredientWarnings(change: IdChange, input: WarningInput): VariantWarning[] {
  const dependents = input.parameters.filter(
    (p) => p.asked && entryAt(input.base, p.index)?.['ingredient-of'] === change.parameter.id
  )
  if (dependents.length === 0) return []
  const names = dependents.map(parameterTitle).join(', ')
  const one = dependents.length === 1
  const what = one ? 'is an ingredient' : 'are ingredients'
  const pronoun = one ? 'it' : 'them'
  return [
    {
      kind: 'ingredient-of',
      message: `${names} ${what} of ${parameterTitle(change.parameter)}, which this variant fills in. Check in game that the game still asks for ${pronoun}.`
    }
  ]
}

function knownSignal(db: PrototypeDb, type: string, name: string): boolean {
  switch (type) {
    case 'item':
      return name in db.items
    case 'fluid':
      return db.fluids.includes(name)
    case 'virtual':
      return db.virtualSignals.includes(name)
    case 'recipe':
      return name in db.recipes
    default:
      return true
  }
}

function entryAt(blueprint: JsonObject, index: number): JsonObject | undefined {
  const list = blueprint['parameters']
  const entry = Array.isArray(list) ? list[index] : undefined
  return isJsonObject(entry) ? entry : undefined
}

interface QualityCondition {
  quality: string
  comparator: string
}

function qualityCondition(blueprint: JsonObject, index: number): QualityCondition | undefined {
  const condition = entryAt(blueprint, index)?.['quality-condition']
  if (!isJsonObject(condition)) return undefined
  const { quality, comparator } = condition
  return typeof quality === 'string' && typeof comparator === 'string'
    ? { quality, comparator }
    : undefined
}

function qualityPasses(db: PrototypeDb, quality: string, condition: QualityCondition): boolean {
  const level = db.qualities[quality]?.level
  const target = db.qualities[condition.quality]?.level
  if (level === undefined || target === undefined) return true
  switch (condition.comparator) {
    case '=':
      return level === target
    case '!=':
    case '≠':
      return level !== target
    case '<':
      return level < target
    case '>':
      return level > target
    case '<=':
    case '≤':
      return level <= target
    case '>=':
    case '≥':
      return level >= target
    default:
      return true
  }
}
