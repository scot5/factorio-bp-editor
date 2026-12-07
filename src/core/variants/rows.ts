import type { JsonObject } from '../codec'
import { matchValues } from './match'
import type { VariantChanges } from './resolve'
import {
  keyOf,
  parametersOf,
  type BaseParameter,
  type ParameterKey,
  type ParameterValue,
  type VariantSignal
} from './types'

/**
 * What the Parameters section shows (docs/spec/10-variants.md § Editing a
 * variant): one row per base parameter, in base order, with the variant's
 * value where it sets one, and the orphans below.
 */

export interface ParameterRow {
  parameter: BaseParameter
  title: string
  /** The key a value set on this parameter gets. */
  key: ParameterKey
  /** Index in the definition's `values` of the value set on it; absent: inherited. */
  at?: number
  value?: ParameterValue
}

export interface OrphanRow {
  /** Index in the definition's `values`. */
  at: number
  value: ParameterValue
  title: string
  /** "was 3, set to 2" */
  detail: string
}

/** How the UI names a parameter: its name, else its id, else its place in the list. */
export function parameterTitle(parameter: Pick<BaseParameter, 'name' | 'id' | 'index'>): string {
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
  variant: Pick<VariantChanges, 'values'>
): { rows: ParameterRow[]; orphans: OrphanRow[] } {
  const parameters = parametersOf(base)
  const { matches, orphans } = matchValues(parameters, variant.values)
  const byParameter = new Map(matches.map((m) => [m.parameter, m.value]))
  const rows = parameters.map((parameter): ParameterRow => {
    const at = byParameter.get(parameter)
    return {
      parameter,
      title: parameterTitle(parameter),
      key: keyOf(parameter, parameters),
      ...(at === undefined ? {} : { at, value: variant.values[at]! })
    }
  })
  return {
    rows,
    orphans: orphans.map((at) => {
      const value = variant.values[at]!
      return { at, value, ...orphanText(value) }
    })
  }
}

/**
 * The value that would take over a parameter if the value at `at` were
 * cleared: an orphan that then matches the same parameter by a looser rule
 * (§ Matching; two parameters that shared a base number, one since removed).
 * Inherit must not silently turn into that value.
 */
export function inheritBlocker(
  base: JsonObject,
  values: readonly ParameterValue[],
  at: number
): ParameterValue | undefined {
  const parameters = parametersOf(base)
  const before = matchValues(parameters, values).matches.find((m) => m.value === at)
  if (!before) return undefined
  const rest = values.filter((_, i) => i !== at)
  const after = matchValues(parameters, rest).matches.find((m) => m.parameter === before.parameter)
  return after ? rest[after.value] : undefined
}
