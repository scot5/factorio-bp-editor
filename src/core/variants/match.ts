import type { BaseParameter, ParameterKey, ParameterValue } from './types'

/**
 * Finds the base parameter each variant value belongs to
 * (docs/spec/10-variants.md § Matching). The base may have been edited or
 * replaced with a new string from the game, which has no stable ids, so the
 * rules go from strict to loose, and each parameter takes at most one value:
 *
 * 1. id parameters: the same `id`;
 * 2. the same type and `name`, when exactly one parameter has that name;
 * 3. number parameters: the same `number` and `formula`, when exactly one fits;
 * 4. the same type at the same `index`, when the base still has as many
 *    parameters of that type as when the value was set.
 *
 * Dependent number parameters are never matched: the game computes them.
 */

export interface Match {
  /** Index into the variant's `values`. */
  value: number
  parameter: BaseParameter
  /** Matched by rules 2–4: the value's key is out of date. */
  loose: boolean
}

export interface MatchResult {
  matches: Match[]
  /** Indexes into `values` that match no parameter. */
  orphans: number[]
}

/**
 * A matching rule. `candidates` are the parameters of the value's type not yet
 * taken, `all` every settable one of that type, and `total` how many of that
 * type the base has, dependent ones included (as `keyOf` counts them).
 */
type Rule = (
  key: ParameterKey,
  candidates: BaseParameter[],
  all: BaseParameter[],
  total: number,
  ofType: BaseParameter[]
) => BaseParameter | undefined

const only = (list: BaseParameter[]): BaseParameter | undefined =>
  list.length === 1 ? list[0] : undefined

const RULES: Rule[] = [
  (key, candidates) =>
    key.id === undefined ? undefined : candidates.find((p) => p.type === 'id' && p.id === key.id),
  (key, candidates, _all, _total, ofType) => {
    if (key.name === undefined) return undefined
    // Unique among every parameter of the type, dependent ones too.
    const found = only(ofType.filter((p) => p.name === key.name))
    return found && candidates.includes(found) ? found : undefined
  },
  (key, candidates) =>
    key.number === undefined
      ? undefined
      : only(candidates.filter((p) => p.number === key.number && p.formula === key.formula)),
  (key, candidates, all, total) => {
    const found = all.find((p) => p.index === key.index)
    return found && candidates.includes(found) && key.count === total ? found : undefined
  }
]

export function matchValues(
  parameters: readonly BaseParameter[],
  values: readonly ParameterValue[]
): MatchResult {
  const used = new Set<BaseParameter>()
  const matched = new Map<number, Match>()
  RULES.forEach((rule, ruleIndex) => {
    values.forEach((value, i) => {
      if (matched.has(i)) return
      const ofType = parameters.filter((p) => p.type === value.type)
      const all = ofType.filter((p) => !p.dependent)
      const candidates = all.filter((p) => !used.has(p))
      const parameter = rule(value.key, candidates, all, ofType.length, ofType)
      if (!parameter) return
      used.add(parameter)
      matched.set(i, { value: i, parameter, loose: ruleIndex > 0 })
    })
  })
  const matches = [...matched.values()].sort((a, b) => a.value - b.value)
  const orphans = values.map((_, i) => i).filter((i) => !matched.has(i))
  return { matches, orphans }
}
