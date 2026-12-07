import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import type { PrototypeDb } from '../prototypes'
import {
  idsInSettings,
  isPlaceholder,
  parametersOf,
  parameterTitle,
  renameIds,
  wholeNumber,
  type BaseParameter
} from '../variants'
import { evaluateFormula, parseFormula, variablesOf } from './formula'

/**
 * A materialised source's parameters (docs/spec/11-sub-blueprints.md
 * § Parameters): dependent formulas worked out with game data, and unset
 * placeholders renumbered to free placeholders of the parent.
 */

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647
/** `pN_s`, `pN_t`, `pN_r`, `pN_i1` … `pN_i6` (10 § Background). */
const GAME_VARIABLE = /^p(\d+)_(s|t|r|i([1-6]))$/
const PLACEHOLDERS = Array.from({ length: 10 }, (_, i) => `parameter-${i}`)

export interface Dependents {
  /** Base literal → computed value, for `replaceNumbers`. */
  values: Map<number, number>
  /** The game data the formulas read, by variable (`{ p0_s: 100 }`), for the hash. */
  inputs: Record<string, number>
  /** Dependent parameters that kept their literal, and why. */
  kept: { parameter: BaseParameter; reason: string }[]
}

/** Why a variable has no value. */
class Missing {
  constructor(readonly reason: string) {}
}

/**
 * Works out the dependent number parameters of a resolved blueprint. Without
 * game data, with an unknown variable, or when a formula reads an unset
 * placeholder, the parameter keeps its literal.
 *
 * `pN` is read as the id parameter at position N of the list **(verify)**:
 * in every corpus blueprint that is also `parameter-N`.
 */
export function computeDependents(blueprint: JsonObject, db?: PrototypeDb): Dependents {
  const parameters = parametersOf(blueprint)
  const list = Array.isArray(blueprint['parameters']) ? blueprint['parameters'] : []
  const out: Dependents = { values: new Map(), inputs: {}, kept: [] }
  const named = new Map<string, BaseParameter>()
  for (const p of parameters) {
    const entry = list[p.index]
    const variable = isJsonObject(entry) ? entry['variable'] : undefined
    if (p.type === 'number' && typeof variable === 'string' && variable) named.set(variable, p)
  }
  const done = new Map<number, number | Missing>()

  const gameValue = (name: string, m: RegExpExecArray): number | Missing => {
    const target = parameters.find((p) => p.index === Number(m[1]))
    if (target?.type !== 'id' || target.id === undefined)
      return new Missing(`uses ${name}, which names no id parameter`)
    if (isPlaceholder(target.id))
      return new Missing(`uses the unset parameter ${parameterTitle(target)}`)
    if (!db) return new Missing('needs game data')
    if (m[2] === 's') {
      const size = db.items[target.id]?.stackSize
      return size ?? new Missing(`needs the stack size of ${target.id}, which is unknown`)
    }
    if (m[3] !== undefined) {
      const recipe = db.recipes[target.id]
      if (!recipe) return new Missing(`needs the recipe ${target.id}, which is unknown`)
      return recipe.ingredients[Number(m[3]) - 1]?.amount ?? 0
    }
    // Crafting time (seconds or ticks?) and rocket capacity (item weights) are not in the dump.
    return new Missing(`uses ${name}, which the editor cannot work out`)
  }

  const variableValue = (name: string, stack: Set<number>): number | Missing => {
    const m = GAME_VARIABLE.exec(name)
    if (m) {
      const value = gameValue(name, m)
      if (typeof value === 'number') out.inputs[name] = value
      return value
    }
    const p = named.get(name)
    if (!p) return new Missing(`uses the unknown variable ${name}`)
    if (p.dependent && p.formula !== undefined) return valueOf(p, stack)
    return wholeNumber(p.number) ?? new Missing(`uses ${name}, which is not a whole number`)
  }

  const valueOf = (p: BaseParameter, stack: Set<number>): number | Missing => {
    const known = done.get(p.index)
    if (known !== undefined) return known
    if (stack.has(p.index)) return new Missing('has a formula that uses itself')
    stack.add(p.index)
    const result = compute(p.formula ?? '', stack)
    stack.delete(p.index)
    done.set(p.index, result)
    return result
  }

  const compute = (text: string, stack: Set<number>): number | Missing => {
    const formula = parseFormula(text)
    if (!formula) return new Missing('has a formula the editor cannot read')
    const values = new Map<string, number>()
    for (const name of variablesOf(formula)) {
      const value = variableValue(name, stack)
      if (value instanceof Missing) return value
      values.set(name, value)
    }
    // Whole numbers, as circuit values are; rounding toward zero (verify).
    const value = Math.trunc(evaluateFormula(formula, values)) + 0
    if (!Number.isFinite(value)) return new Missing('has no value (a division by zero?)')
    if (value < INT32_MIN || value > INT32_MAX) return new Missing(`gives ${value}, out of range`)
    return value
  }

  const seen = new Map<number, number>()
  for (const p of parameters) {
    if (p.type !== 'number' || !p.dependent || p.formula === undefined) continue
    const from = wholeNumber(p.number)
    const value = valueOf(p, new Set())
    if (value instanceof Missing) out.kept.push({ parameter: p, reason: value.reason })
    else if (from === undefined) out.kept.push({ parameter: p, reason: 'is not a whole number' })
    else if (seen.has(from) && seen.get(from) !== value)
      // The game matches numbers by value: the first parameter with this literal wins.
      out.kept.push({ parameter: p, reason: 'shares its value with another dependent parameter' })
    else {
      seen.set(from, value)
      if (from !== value) out.values.set(from, value)
    }
  }
  return out
}

/** Placeholders a blueprint uses: in its settings and its parameter list. */
export function usedPlaceholders(blueprint: JsonObject): Set<string> {
  const used = idsInSettings(blueprint, isPlaceholder)
  for (const p of parametersOf(blueprint))
    if (p.id !== undefined && isPlaceholder(p.id)) used.add(p.id)
  return used
}

export interface Renumbering {
  /** Old placeholder → new one, for the placeholders that got a free one. */
  map: Map<string, string>
  /** Placeholders left as they were: the parent had no free placeholder left. */
  clashing: string[]
}

/**
 * Free placeholders of the parent for the source's placeholders, in order.
 * When they run out, the rest keep their names (and will be mixed up by the
 * game with the parent's own).
 */
export function renumberPlaceholders(
  source: ReadonlySet<string>,
  parent: ReadonlySet<string>
): Renumbering {
  const free = PLACEHOLDERS.filter((p) => !parent.has(p))
  const map = new Map<string, string>()
  const clashing: string[] = []
  for (const from of [...source].sort(placeholderOrder)) {
    const to = free.shift()
    if (to === undefined) clashing.push(from)
    else map.set(from, to)
  }
  return { map, clashing }
}

/** Sorts placeholders by their number. */
export const placeholderOrder = (a: string, b: string): number =>
  Number(a.slice('parameter-'.length)) - Number(b.slice('parameter-'.length))

/**
 * Renames placeholders in a blueprint's settings and in parameter entries
 * (their `id` and `ingredient-of`), in place.
 */
export function applyRenumbering(
  blueprint: JsonObject,
  entries: JsonValue[],
  map: ReadonlyMap<string, string>
): void {
  renameIds(blueprint, map)
  for (const entry of entries) {
    if (!isJsonObject(entry)) continue
    for (const key of ['id', 'ingredient-of']) {
      const value = entry[key]
      if (typeof value === 'string' && map.has(value)) entry[key] = map.get(value)!
    }
  }
}
