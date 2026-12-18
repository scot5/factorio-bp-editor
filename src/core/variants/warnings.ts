import { isJsonObject, type JsonObject } from '../codec'
import type { PrototypeDb } from '../prototypes'
import { parseFormula, variablesOf } from '../subbp/formula'
import { entityOrphanText, settingLabel, type EntitySettingChange } from './entities'
import { excludedText } from './excluded'
import { numberSlotValues, settingSignals } from './fields'
import type { IdChange, NumberChange, NumberConflict, PlaceholderChange } from './resolve'
import { relationKindText, relationText, type Relation } from './relations'
import { orphanText, parameterTitle, signalText } from './rows'
import {
  isGameVariable,
  isPlaceholder,
  parametersOf,
  wholeNumber,
  type BaseParameter,
  type ParameterValue,
  type VariantEntity,
  type VariantEntityKey,
  type VariantFormula,
  type VariantName,
  type VariantRelation,
  type VariantVariable
} from './types'

/**
 * What a variant should tell the user before it is exported
 * (docs/spec/10-variants.md § Warnings). None of these block anything.
 */

export type VariantWarningKind =
  | 'orphan'
  | 'shared-value'
  | 'wrong-kind'
  | 'quality'
  | 'ingredient-of'
  | 'bad-number'
  | 'same-placeholder'
  | 'same-variable'
  | 'formula'
  | 'relation'
  | 'placeholder'
  | 'unused'

export interface VariantWarning {
  kind: VariantWarningKind
  message: string
}

export interface WarningInput {
  base: JsonObject
  blueprint: JsonObject
  parameters: readonly BaseParameter[]
  ids: readonly IdChange[]
  renames?: readonly PlaceholderChange[]
  numbers: readonly NumberChange[]
  conflicts: readonly NumberConflict[]
  badNumbers: readonly BaseParameter[]
  orphans: readonly ParameterValue[]
  nameOrphans?: readonly VariantName[]
  variableOrphans?: readonly VariantVariable[]
  /** The entries that have a formula of the variant's own. */
  formulas?: readonly BaseParameter[]
  formulaOrphans?: readonly VariantFormula[]
  /** The entries that have a dependency of the variant's own. */
  relations?: readonly BaseParameter[]
  relationOrphans?: readonly VariantRelation[]
  /** The id each entry (by index) depends on, in the base's names. */
  targets: ReadonlyMap<number, string | undefined>
  /** The variant's own entity settings, as written. */
  entitySettings?: readonly EntitySettingChange[]
  entityOrphans?: readonly VariantEntity[]
  excludedOrphans?: readonly VariantEntityKey[]
  /** Entries unticked because only excluded entities used them. */
  unused?: readonly BaseParameter[]
  db?: PrototypeDb
}

export function variantWarnings(input: WarningInput): VariantWarning[] {
  return [
    ...input.orphans.map(orphanWarning),
    ...(input.nameOrphans ?? []).map((n) => ({
      kind: 'orphan' as const,
      message: `No longer in the base: ${parameterTitle(n.key)} (renamed to ${n.name}).`
    })),
    ...(input.variableOrphans ?? []).map((v) => ({
      kind: 'orphan' as const,
      message: `No longer in the base: ${parameterTitle(v.key)} (variable ${v.variable}).`
    })),
    ...(input.formulaOrphans ?? []).map((f) => ({
      kind: 'orphan' as const,
      message: `No longer in the base: ${parameterTitle(f.key)} (formula ${f.formula}).`
    })),
    ...(input.relationOrphans ?? []).map((r) => ({
      kind: 'orphan' as const,
      message: `No longer in the base: ${parameterTitle(r.key)} (${relationText(r.relation)}).`
    })),
    ...(input.entityOrphans ?? []).map((e) => {
      const { title, detail } = entityOrphanText(e)
      return { kind: 'orphan' as const, message: `No longer in the base: ${title} (${detail}).` }
    }),
    ...(input.excludedOrphans ?? []).map((key) => ({
      kind: 'orphan' as const,
      message: `No longer in the base: ${excludedText(key)}. The entity it excluded, if it is still there, is in this variant again.`
    })),
    ...(input.unused ?? []).map((p) => ({
      kind: 'unused' as const,
      message: `${parameterTitle(p)} is used only by excluded entities, so the game no longer asks for it.`
    })),
    ...input.badNumbers.map((p) => ({
      kind: 'bad-number' as const,
      message: `${parameterTitle(p)} has no whole number in the base, so it was left as it is.`
    })),
    ...sharedValues(input),
    ...input.ids.flatMap((change) => idWarnings(change, input)),
    ...samePlaceholder(input),
    ...sameVariable(input),
    ...ownFormulas(input),
    ...ownRelations(input),
    ...ownSettings(input)
  ]
}

/**
 * What is wrong with a blueprint's own parameters (05 § Parameters): what a
 * formula or a dependency reads is not above it, two entries share a variable,
 * or the settings use a placeholder that is no parameter.
 */
export function parameterWarnings(blueprint: JsonObject): string[] {
  const parameters = parametersOf(blueprint)
  const input: WarningInput = {
    base: blueprint,
    blueprint,
    parameters,
    ids: [],
    numbers: [],
    conflicts: [],
    badNumbers: [],
    orphans: [],
    formulas: parameters,
    relations: parameters,
    targets: new Map()
  }
  const declared = new Set(parameters.map((p) => p.id))
  const unknown = [...settingSignals(blueprint).keys()].filter(
    (name) => isPlaceholder(name) && !declared.has(name)
  )
  return [
    ...[...sameVariable(input), ...ownFormulas(input), ...ownRelations(input)].map(
      (w) => w.message
    ),
    ...readsBelow(parameters),
    ...unknown.map(
      (name) =>
        `${name} is still in the settings, but is no parameter, so the game may not ask for it.`
    )
  ]
}

/** Formulas that read a variable of an entry below them: the game reads the list from the top. */
function readsBelow(parameters: readonly BaseParameter[]): string[] {
  return parameters.flatMap((p, i) => {
    const formula = p.formula === undefined ? null : parseFormula(p.formula)
    if (!formula) return []
    const reads = new Set(variablesOf(formula))
    const above = new Set(parameters.slice(0, i).map((q) => q.variable))
    return parameters
      .slice(i)
      .filter((q) => q.variable !== undefined && reads.has(q.variable) && !above.has(q.variable))
      .map(
        (q) =>
          `The formula of ${parameterTitle(p)} reads ${q.variable}, which is not above it. Move ${parameterTitle(q)} up.`
      )
  })
}

/**
 * Own entity settings (§ Entity settings) that the game would still change, or
 * could not fill: an amount equal to an asked parameter's value, and a
 * placeholder no entry declares. What the inherited setting already held is
 * not reported.
 */
function ownSettings(input: WarningInput): VariantWarning[] {
  if (!input.entitySettings?.length) return []
  const declared = new Set(parametersOf(input.blueprint).map((p) => p.id))
  const asked = askedValues(input.blueprint)
  return input.entitySettings.flatMap(({ title, path, before, after }): VariantWarning[] => {
    const what = `${title}: ${settingLabel(path)}`
    const numbers = new Set(numberSlotValues(before))
    const signals = settingSignals(before)
    const shared = [...new Set(numberSlotValues(after))].flatMap((value): VariantWarning[] => {
      const other = numbers.has(value) ? undefined : asked.get(value)
      if (!other) return []
      const message = `${what} is ${value}, the same as ${parameterTitle(other)}; the game will change them together.`
      return [{ kind: SHARED, message }]
    })
    const unknown = [...settingSignals(after).keys()]
      .filter((name) => isPlaceholder(name) && !declared.has(name) && !signals.has(name))
      .map((name): VariantWarning => ({
        kind: 'placeholder',
        message: `${what} uses ${name}, which is no parameter of this variant, so the game cannot fill it in.`
      }))
    return [...shared, ...unknown]
  })
}

/**
 * The variant's own formulas (§ Formulas) that the editor cannot read, or
 * that read a variable no entry has once the variant is resolved.
 */
function ownFormulas(input: WarningInput): VariantWarning[] {
  if (!input.formulas?.length) return []
  const own = new Set(input.formulas.map((p) => p.index))
  const resolved = parametersOf(input.blueprint)
  const known = new Set(resolved.map((p) => p.variable))
  return resolved.flatMap((p): VariantWarning[] => {
    if (!own.has(p.index) || p.formula === undefined) return []
    const formula = parseFormula(p.formula)
    if (!formula)
      return [
        {
          kind: 'formula',
          message: `The editor cannot read the formula of ${parameterTitle(p)} (${p.formula}). Check in game that it works.`
        }
      ]
    return variablesOf(formula)
      .filter((name) => !isGameVariable(name) && !known.has(name))
      .map((name) => ({
        kind: 'formula',
        message: `The formula of ${parameterTitle(p)} reads ${name}, which is no parameter's variable.`
      }))
  })
}

/**
 * The variant's own dependencies (§ Dependencies) on an id no entry above
 * has: the game reads the parameters top to bottom.
 */
function ownRelations(input: WarningInput): VariantWarning[] {
  if (!input.relations?.length) return []
  const own = new Set(input.relations.map((p) => p.index))
  const above = new Set<string | undefined>()
  return parametersOf(input.blueprint).flatMap((p): VariantWarning[] => {
    const found = !own.has(p.index) || !p.relation || above.has(p.relation.of)
    if (p.type === 'id') above.add(p.id)
    if (found) return []
    return [
      {
        kind: 'relation',
        message: `${parameterTitle(p)} is set to ${relationText(p.relation)}, which is no parameter above it, so the game cannot work it out.`
      }
    ]
  })
}

/**
 * Number entries that share a formula variable once the variant's variables
 * are written: formulas cannot tell them apart.
 */
function sameVariable(input: WarningInput): VariantWarning[] {
  const byVariable = new Map<string, BaseParameter[]>()
  for (const p of parametersOf(input.blueprint))
    if (p.variable !== undefined)
      byVariable.set(p.variable, [...(byVariable.get(p.variable) ?? []), p])
  return [...byVariable]
    .filter(([, list]) => list.length > 1)
    .map(([variable, list]) => ({
      kind: 'same-variable' as const,
      message: `${list.map(parameterTitle).join(' and ')} ${
        list.length === 2 ? 'both' : 'all'
      } have the variable ${variable}; formulas cannot tell them apart.`
    }))
}

/**
 * Asked id entries that use one placeholder after a rename: the game asks
 * for it once, so they get the same value.
 */
function samePlaceholder(input: WarningInput): VariantWarning[] {
  const renamed = new Set((input.renames ?? []).map((r) => r.parameter.index))
  if (renamed.size === 0) return []
  const byId = new Map<string, number[]>()
  for (const p of parametersOf(input.blueprint))
    if (p.type === 'id' && p.asked && isPlaceholder(p.id))
      byId.set(p.id, [...(byId.get(p.id) ?? []), p.index])
  const titles = new Map(input.parameters.map((p) => [p.index, parameterTitle(p)]))
  return [...byId]
    .filter(([, indexes]) => indexes.length > 1 && indexes.some((i) => renamed.has(i)))
    .map(([id, indexes]) => {
      const names = indexes.map((i) => titles.get(i) ?? 'Parameter ' + String(i + 1)).join(' and ')
      const all = indexes.length === 2 ? 'both' : 'all'
      return {
        kind: 'same-placeholder' as const,
        message: `${names} ${all} use ${id}; the game will ask for it once.`
      }
    })
}

function orphanWarning(value: ParameterValue): VariantWarning {
  const { title, detail } = orphanText(value)
  return { kind: 'orphan', message: `No longer in the base: ${title} (${detail}).` }
}

/**
 * Number parameters are matched by value in game, so parameters that share a
 * value, or a parameter and another setting with that value, change together.
 */
function sharedValues(input: WarningInput): VariantWarning[] {
  return [
    ...input.conflicts.map(conflictWarning),
    ...sharedBase(input),
    ...sameAsParameters(input),
    ...sameAsSettings(input)
  ]
}

const SHARED = 'shared-value' as const

function conflictWarning(conflict: NumberConflict): VariantWarning {
  const kept = conflict.kept
  return {
    kind: SHARED,
    message: `${parameterTitle(kept.parameter)} and ${parameterTitle(conflict.parameter)} both hold ${kept.from} in the base, so they cannot differ: ${parameterTitle(conflict.parameter)} gets ${kept.to}, not ${conflict.wanted}.`
  }
}

/** Other parameters (dependent ones too) whose base value a set parameter replaces. */
function sharedBase(input: WarningInput): VariantWarning[] {
  const conflicted = new Set(input.conflicts.map((c) => c.parameter))
  return input.numbers.flatMap((change) =>
    input.parameters
      .filter(
        (p) =>
          p.type === 'number' &&
          p !== change.parameter &&
          !conflicted.has(p) &&
          wholeNumber(p.number) === change.from
      )
      .map((other) => ({
        kind: SHARED,
        message: `${parameterTitle(change.parameter)} and ${parameterTitle(other)} both hold ${change.from} in the base; the game cannot tell their settings apart, so ${parameterTitle(other)} changes to ${change.to} too.`
      }))
  )
}

/** Asked number parameters with different base values that end up with the same value. */
function sameAsParameters(input: WarningInput): VariantWarning[] {
  const replaced = new Map(input.numbers.map((n) => [n.from, n.to]))
  const asked = input.parameters.flatMap((p) => {
    const from = p.type === 'number' && p.asked ? wholeNumber(p.number) : undefined
    return from === undefined ? [] : [{ parameter: p, from, to: replaced.get(from) ?? from }]
  })
  const changed = new Set(input.numbers.map((n) => n.parameter))
  const out: VariantWarning[] = []
  asked.forEach((a, i) => {
    for (const b of asked.slice(i + 1)) {
      if (a.from === b.from || a.to !== b.to) continue
      if (!changed.has(a.parameter) && !changed.has(b.parameter)) continue
      out.push({
        kind: SHARED,
        message: `${parameterTitle(a.parameter)} and ${parameterTitle(b.parameter)} are both ${a.to}; the game will change them together.`
      })
    }
  })
  return out
}

/**
 * A set number whose new value a setting that is no asked parameter's already
 * holds; or a settings amount (§ Settings values) set to an asked parameter's
 * value, which the game then changes with that parameter.
 */
function sameAsSettings(input: WarningInput): VariantWarning[] {
  return [...sameAsPlainSettings(input), ...settingsAsParameters(input)]
}

/** A resolved blueprint's asked number parameters by value, the first of each. */
function askedValues(blueprint: JsonObject): Map<number, BaseParameter> {
  const asked = new Map<number, BaseParameter>()
  for (const p of parametersOf(blueprint)) {
    const value = p.type === 'number' && p.asked ? wholeNumber(p.number) : undefined
    if (value !== undefined && !asked.has(value)) asked.set(value, p)
  }
  return asked
}

function settingsAsParameters(input: WarningInput): VariantWarning[] {
  const asked = askedValues(input.blueprint)
  return input.numbers.flatMap((change) => {
    const other = change.parameter.setting ? asked.get(change.to) : undefined
    return other
      ? [
          {
            kind: SHARED,
            message: `${parameterTitle(change.parameter)} is now ${change.to}, the same as ${parameterTitle(other)}; the game will change them together.`
          }
        ]
      : []
  })
}

function sameAsPlainSettings(input: WarningInput): VariantWarning[] {
  const askedValues = new Set(
    input.parameters
      .filter((p) => p.type === 'number' && p.asked)
      .map((p) => wholeNumber(p.number))
      .filter((v) => v !== undefined)
  )
  const plain = [...new Set(numberSlotValues(input.base).filter((v) => !askedValues.has(v)))]
  // What those settings hold once resolved: a settings amount the variant sets has moved.
  const replaced = new Map(input.numbers.map((n) => [n.from, n.to]))
  return input.numbers
    .filter((change) =>
      plain.some((v) => v !== change.from && (replaced.get(v) ?? v) === change.to)
    )
    .map((change) => ({
      kind: SHARED,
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

/** Asked parameters that are ingredients or products of a parameter the variant fills in. */
function ingredientWarnings(change: IdChange, input: WarningInput): VariantWarning[] {
  // Still asked after resolving: an ingredient the variant fills in too is not asked.
  const titles = new Map(input.parameters.map((p) => [p.index, parameterTitle(p)]))
  const dependents = parametersOf(input.blueprint).flatMap((p): [string, Relation][] =>
    p.asked && p.relation && input.targets.get(p.index) === change.parameter.id
      ? [[titles.get(p.index) ?? parameterTitle(p), p.relation]]
      : []
  )
  if (dependents.length === 0) return []
  const names = dependents.map(([title]) => title).join(', ')
  const one = dependents.length === 1
  const what = dependencyText(dependents.map(([, relation]) => relation))
  const pronoun = one ? 'it' : 'them'
  return [
    {
      kind: 'ingredient-of',
      message: `${names} ${what} ${parameterTitle(change.parameter)}, which this variant fills in. Check in game that the game still asks for ${pronoun}.`
    }
  ]
}

/** "is an ingredient of", "are products of", or "depend on" when they differ in kind. */
function dependencyText(relations: readonly Relation[]): string {
  const ending = (r: Relation): string => relationKindText(r.kind).split(' ').at(-2)!
  const noun = ending(relations[0]!)
  if (relations.some((r) => ending(r) !== noun)) return 'depend on'
  if (relations.length > 1) return `are ${noun}s of`
  return noun === 'ingredient' ? 'is an ingredient of' : 'is a product of'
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
