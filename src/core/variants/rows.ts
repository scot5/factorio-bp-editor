import type { JsonObject } from '../codec'
import { matchValues } from './match'
import { relationText, type Relation } from './relations'
import type { VariantChanges } from './resolve'
import { variantTargets } from './targets'
import {
  keyOf,
  parametersOf,
  type BaseParameter,
  type ParameterKey,
  type ParameterValue,
  type VariantFormula,
  type VariantName,
  type VariantRelation,
  type VariantSignal,
  type VariantVariable
} from './types'

/**
 * What the Parameters section shows (docs/spec/10-variants.md § Editing a
 * variant): one row per base parameter, in base order, then one per settings
 * value (§ Settings values), with the variant's value and name where it sets
 * them, and the orphans below.
 */

export interface ParameterRow {
  parameter: BaseParameter
  /** The variant's name when it renames the parameter, else the base's title. */
  title: string
  /** The key a value or name set on this parameter gets. */
  key: ParameterKey
  /** Index in the definition's `values` of the value set on it; absent: inherited. */
  at?: number
  value?: ParameterValue
  /** Index in the definition's `names` of the variant's name for it; absent: the base's. */
  nameAt?: number
  /** The variant's name for it. */
  name?: string
  /** Index in the definition's `variables` of the variant's variable for it; absent: the base's. */
  variableAt?: number
  /** The variant's formula variable for it. */
  variable?: string
  /** Index in the definition's `formulas` of the variant's formula for it; absent: the base's. */
  formulaAt?: number
  /** The variant's formula for it, in the base's names (§ Formulas). */
  formula?: string
  /** Index in the definition's `relations` of the variant's dependency for it; absent: the base's. */
  relationAt?: number
  /** The variant's dependency for it, in the base's names (§ Dependencies); `null`: independent. */
  relation?: Relation | null
  /** Shown under Other values: neither the base nor the variant names it. */
  hidden: boolean
}

export interface NameOrphanRow {
  /** Index in the definition's `names`, `variables`, `formulas` or `relations`. */
  at: number
  title: string
  /** "renamed to Ore", "variable iron_stack", "formula stack*80" */
  detail: string
}

export interface OrphanRow {
  /** Index in the definition's `values`. */
  at: number
  value: ParameterValue
  title: string
  /** "was 3, set to 2" */
  detail: string
}

/**
 * How the UI names a parameter: its name, else its id, else its place in the
 * list. A settings value is its id or its amount.
 */
export function parameterTitle(
  parameter: Pick<BaseParameter, 'name' | 'id' | 'index' | 'number'> & { setting?: boolean }
): string {
  if (parameter.setting) return parameter.id ?? `Amount ${parameter.number ?? '?'}`
  return parameter.name || parameter.id || `Parameter ${parameter.index + 1}`
}

/** A signal as text: its name, with its quality when it has one. */
export const signalText = (value: VariantSignal): string =>
  value.quality ? `${value.name} (${value.quality})` : value.name

/** An orphan's title and what it was and is set to, from its key. */
export function orphanText(value: ParameterValue): { title: string; detail: string } {
  const set = value.type === 'id' ? signalText(value.value) : String(value.value)
  const was =
    value.type === 'number' && value.key.number !== undefined ? `was ${value.key.number}, ` : ''
  return { title: parameterTitle(value.key), detail: `${was}set to ${set}` }
}

export function variantRows(
  base: JsonObject,
  variant: Pick<VariantChanges, 'values' | 'names' | 'variables' | 'formulas' | 'relations'>
): {
  rows: ParameterRow[]
  orphans: OrphanRow[]
  nameOrphans: NameOrphanRow[]
  variableOrphans: NameOrphanRow[]
  formulaOrphans: NameOrphanRow[]
  relationOrphans: NameOrphanRow[]
} {
  const parameters = variantTargets(base)
  const { matches, orphans } = matchValues(parameters, variant.values)
  const byParameter = new Map(matches.map((m) => [m.parameter, m.value]))
  const entries = parametersOf(base)
  const names = variant.names ?? []
  const named = matchEntries(entries, names)
  const variables = variant.variables ?? []
  const varied = matchEntries(entries, variables)
  const formulas = variant.formulas ?? []
  const formulated = matchEntries(entries, formulas)
  const relations = variant.relations ?? []
  const related = matchEntries(entries, relations)
  const rows = parameters.map((parameter): ParameterRow => {
    const at = byParameter.get(parameter)
    // Settings values have indexes past the entries, so they match none of these.
    const nameAt = named.byIndex.get(parameter.index)
    const name = nameAt === undefined ? undefined : names[nameAt]!.name
    const variableAt = varied.byIndex.get(parameter.index)
    const formulaAt = formulated.byIndex.get(parameter.index)
    const relationAt = related.byIndex.get(parameter.index)
    return {
      parameter,
      title: name ?? parameterTitle(parameter),
      key: keyOf(parameter, parameters),
      ...(at === undefined ? {} : { at, value: variant.values[at]! }),
      ...(nameAt === undefined ? {} : { nameAt, name }),
      ...(variableAt === undefined
        ? {}
        : { variableAt, variable: variables[variableAt]!.variable }),
      ...(formulaAt === undefined ? {} : { formulaAt, formula: formulas[formulaAt]!.formula }),
      ...(relationAt === undefined
        ? {}
        : { relationAt, relation: relations[relationAt]!.relation }),
      hidden: !parameter.name && name === undefined
    }
  })
  return {
    rows,
    orphans: orphans.map((at) => {
      const value = variant.values[at]!
      return { at, value, ...orphanText(value) }
    }),
    nameOrphans: named.orphans.map((at) => nameOrphanText(names[at]!, at)),
    variableOrphans: varied.orphans.map((at) => variableOrphanText(variables[at]!, at)),
    formulaOrphans: formulated.orphans.map((at) => formulaOrphanText(formulas[at]!, at)),
    relationOrphans: related.orphans.map((at) => relationOrphanText(relations[at]!, at))
  }
}

/** Names, variables, formulas or dependencies matched to entries (§ Matching): their position by entry index. */
function matchEntries(
  entries: readonly BaseParameter[],
  items: readonly Pick<ParameterValue, 'key' | 'type'>[]
): { byIndex: Map<number, number>; orphans: number[] } {
  const { matches, orphans } = matchValues(entries, items, { byNumber: false })
  return { byIndex: new Map(matches.map((m) => [m.parameter.index, m.value])), orphans }
}

function formulaOrphanText(formula: VariantFormula, at: number): NameOrphanRow {
  return { at, title: parameterTitle(formula.key), detail: `formula ${formula.formula}` }
}

function relationOrphanText({ key, relation }: VariantRelation, at: number): NameOrphanRow {
  return { at, title: parameterTitle(key), detail: relationText(relation) }
}

function variableOrphanText(variable: VariantVariable, at: number): NameOrphanRow {
  return { at, title: parameterTitle(variable.key), detail: `variable ${variable.variable}` }
}

function nameOrphanText(name: VariantName, at: number): NameOrphanRow {
  return { at, title: parameterTitle(name.key), detail: `renamed to ${name.name}` }
}

/** What a row's parameter depends on: the variant's own dependency, or the base's. */
export const rowRelation = (row: ParameterRow): Relation | undefined =>
  row.relationAt === undefined ? row.parameter.relation : (row.relation ?? undefined)

/** A parameter another one can depend on (§ Dependencies). */
export interface RelationTarget {
  id: string
  title: string
}

/** The id parameters above the one at `index`: the game reads them from top to bottom. */
export function relationTargets(
  rows: readonly Pick<ParameterRow, 'parameter' | 'title'>[],
  index: number
): RelationTarget[] {
  const out = new Map<string, RelationTarget>()
  for (const { parameter: p, title } of rows) {
    if (p.type !== 'id' || p.setting || p.id === undefined || p.index >= index) continue
    if (!out.has(p.id))
      out.set(p.id, { id: p.id, title: title === p.id ? title : `${title} (${p.id})` })
  }
  return [...out.values()]
}

/**
 * The value that would take over a parameter if the value at `at` were
 * cleared: an orphan that then matches the same parameter by a looser rule
 * (§ Matching; two parameters that shared a base number, one since removed).
 * Inherit must not silently turn into that value.
 */
export function inheritBlocker<T extends Pick<ParameterValue, 'key' | 'type'>>(
  base: JsonObject,
  values: readonly T[],
  at: number,
  { entries = false }: { entries?: boolean } = {}
): T | undefined {
  // Names, variables, formulas and dependencies match entries only, without the number rule (§ Matching).
  const parameters = entries ? parametersOf(base) : variantTargets(base)
  const options = { byNumber: !entries }
  const before = matchValues(parameters, values, options).matches.find((m) => m.value === at)
  if (!before) return undefined
  const rest = values.filter((_, i) => i !== at)
  const after = matchValues(parameters, rest, options).matches.find(
    (m) => m.parameter.index === before.parameter.index
  )
  return after ? rest[after.value] : undefined
}
