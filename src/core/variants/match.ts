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
 * Settings values (§ Settings values) have no name and no stable place:
 * their keys match settings values only, by rules 1 and 3, and entry keys
 * match entries only. So a parameter removed from the base's list makes its
 * value an orphan, which the user can assign to the settings value. (An entry
 * the game keeps unticked, `parameter: false`, is still an entry.)
 *
 * Names (§ Renaming) skip rule 3: entries that share a number would let a
 * removed parameter's name move to another one. Dependent number
 * parameters can be matched too: a variant may set them (§ Resolving step 4).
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
 * A matching rule. `candidates` are the parameters and settings values of the
 * value's type not yet taken, and `entries` every entry of `parameters` of
 * that type (their count is what `keyOf` records).
 */
type Rule = (
  key: ParameterKey,
  candidates: BaseParameter[],
  entries: BaseParameter[]
) => BaseParameter | undefined

const only = (list: BaseParameter[]): BaseParameter | undefined =>
  list.length === 1 ? list[0] : undefined

/** Rule 3, by `number` and `formula`. */
const NUMBER_RULE = 2

const RULES: Rule[] = [
  (key, candidates) =>
    key.id === undefined ? undefined : candidates.find((p) => p.type === 'id' && p.id === key.id),
  (key, candidates, entries) => {
    if (key.name === undefined || key.setting) return undefined
    // Unique among every parameter of the type, dependent ones too.
    const found = only(entries.filter((p) => p.name === key.name))
    return found && candidates.includes(found) ? found : undefined
  },
  (key, candidates) =>
    key.number === undefined
      ? undefined
      : only(candidates.filter((p) => p.number === key.number && p.formula === key.formula)),
  (key, candidates, entries) => {
    if (key.setting) return undefined
    const found = entries.find((p) => p.index === key.index)
    return found && candidates.includes(found) && key.count === entries.length ? found : undefined
  }
]

export function matchValues(
  parameters: readonly BaseParameter[],
  values: readonly Pick<ParameterValue, 'key' | 'type'>[],
  { byNumber = true }: { byNumber?: boolean } = {}
): MatchResult {
  const used = new Set<BaseParameter>()
  const matched = new Map<number, Match>()
  RULES.forEach((rule, ruleIndex) => {
    if (!byNumber && ruleIndex === NUMBER_RULE) return
    values.forEach((value, i) => {
      if (matched.has(i)) return
      const entries = parameters.filter((p) => p.type === value.type && !p.setting)
      // Entry keys match entries, settings keys settings values: a value never moves between them unseen.
      const setting = value.key.setting === true
      const candidates = parameters.filter(
        (p) => p.type === value.type && !used.has(p) && (p.setting === true) === setting
      )
      const parameter = rule(value.key, candidates, entries)
      if (!parameter) return
      used.add(parameter)
      matched.set(i, { value: i, parameter, loose: ruleIndex > 0 })
    })
  })
  const matches = [...matched.values()].sort((a, b) => a.value - b.value)
  const orphans = values.map((_, i) => i).filter((i) => !matched.has(i))
  return { matches, orphans }
}
