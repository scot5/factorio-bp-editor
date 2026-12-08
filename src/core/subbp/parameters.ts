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
  /**
   * The game data the formulas read, by variable (`{ p0_s: 100 }`), for the
   * hash. `null` when game data is loaded but lacks it (an unknown item), so
   * the hash still says that the game data was looked at.
   */
  inputs: Record<string, number | null>
  /** Dependent parameters that kept their literal, and why. */
  kept: { parameter: BaseParameter; reason: string }[]
}

/** Why a variable has no value. */
class Missing {
  /** `lacking`: game data is loaded but does not have the value. */
  constructor(
    readonly reason: string,
    readonly lacking = false
  ) {}
}

/**
 * Works out the dependent number parameters of a resolved blueprint. Without
 * game data, with an unknown variable, or when a formula reads an unset
 * placeholder, the parameter keeps its literal.
 *
 * `pN` is the id parameter whose placeholder is `parameter-N` (said by the
 * user on 2026-12-08: renaming a placeholder renames its formula variables).
 * A parameter a variant filled in has no placeholder left: then `pN` is read
 * as the id parameter at position N of the list, which is `parameter-N` in
 * every corpus blueprint.
 */
export function computeDependents(blueprint: JsonObject, db?: PrototypeDb): Dependents {
  const solver = new Solver(blueprint, db)
  const out: Dependents = { values: new Map(), inputs: solver.inputs, kept: [] }
  const seen = new Map<number, number>()
  for (const p of solver.parameters) {
    if (p.type !== 'number' || !p.dependent || p.formula === undefined) continue
    const reason = record(p, solver.valueOf(p, new Set()), seen, out.values)
    if (reason !== undefined) out.kept.push({ parameter: p, reason })
  }
  return out
}

/**
 * Notes a dependent's value for `replaceNumbers`, or says why its literal is
 * kept. The game matches numbers by value: of two dependents with one
 * literal, the first in the list wins.
 */
function record(
  p: BaseParameter,
  value: number | Missing,
  seen: Map<number, number>,
  values: Map<number, number>
): string | undefined {
  const from = wholeNumber(p.number)
  if (value instanceof Missing) {
    // The literal stays, so a later dependent with the same literal cannot replace it.
    if (from !== undefined && !seen.has(from)) seen.set(from, from)
    return value.reason
  }
  if (from === undefined) return 'is not a whole number'
  if (seen.has(from) && seen.get(from) !== value)
    return 'shares its value with another dependent parameter'
  seen.set(from, value)
  if (from !== value) values.set(from, value)
  return undefined
}

/** Works out formulas, each dependent once, following named variables. */
class Solver {
  readonly parameters: BaseParameter[]
  /** The game data read, by variable. */
  readonly inputs: Record<string, number | null> = {}
  private readonly named = new Map<string, BaseParameter>()
  private readonly done = new Map<number, number | Missing>()

  constructor(
    blueprint: JsonObject,
    private readonly db: PrototypeDb | undefined
  ) {
    this.parameters = parametersOf(blueprint)
    const list = Array.isArray(blueprint['parameters']) ? blueprint['parameters'] : []
    for (const p of this.parameters) {
      const entry = list[p.index]
      const variable = isJsonObject(entry) ? entry['variable'] : undefined
      if (p.type === 'number' && typeof variable === 'string' && variable)
        this.named.set(variable, p)
    }
  }

  valueOf(p: BaseParameter, stack: Set<number>): number | Missing {
    const known = this.done.get(p.index)
    if (known !== undefined) return known
    if (stack.has(p.index)) return new Missing('has a formula that uses itself')
    stack.add(p.index)
    const result = this.compute(p.formula ?? '', stack)
    stack.delete(p.index)
    this.done.set(p.index, result)
    return result
  }

  private compute(text: string, stack: Set<number>): number | Missing {
    const formula = parseFormula(text)
    if (!formula) return new Missing('has a formula the editor cannot read')
    const values = new Map<string, number>()
    for (const name of variablesOf(formula)) {
      const value = this.variable(name, stack)
      if (value instanceof Missing) return value
      values.set(name, value)
    }
    // Whole numbers, as circuit values are; rounding toward zero (verify).
    const value = Math.trunc(evaluateFormula(formula, values)) + 0
    if (!Number.isFinite(value)) return new Missing('has no value (a division by zero?)')
    if (value < INT32_MIN || value > INT32_MAX) return new Missing(`gives ${value}, out of range`)
    return value
  }

  private variable(name: string, stack: Set<number>): number | Missing {
    const m = GAME_VARIABLE.exec(name)
    if (m) {
      const value = this.gameValue(name, m)
      if (typeof value === 'number') this.inputs[name] = value
      else if (value.lacking) this.inputs[name] = null
      return value
    }
    const p = this.named.get(name)
    if (!p) return new Missing(`uses the unknown variable ${name}`)
    if (p.dependent && p.formula !== undefined) return this.valueOf(p, stack)
    return wholeNumber(p.number) ?? new Missing(`uses ${name}, which is not a whole number`)
  }

  private gameValue(name: string, m: RegExpExecArray): number | Missing {
    const placeholder = `parameter-${m[1]}`
    const target =
      this.parameters.find((p) => p.type === 'id' && p.id === placeholder) ??
      this.parameters.find((p) => p.index === Number(m[1]))
    if (target?.type !== 'id' || target.id === undefined)
      return new Missing(`uses ${name}, which names no id parameter`)
    if (isPlaceholder(target.id))
      return new Missing(`uses the unset parameter ${parameterTitle(target)}`)
    if (!this.db) return new Missing('needs game data')
    if (m[2] === 's') {
      const size = this.db.items[target.id]?.stackSize
      return size ?? new Missing(`needs the stack size of ${target.id}, which is unknown`, true)
    }
    if (m[3] !== undefined) {
      const recipe = this.db.recipes[target.id]
      if (!recipe) return new Missing(`needs the recipe ${target.id}, which is unknown`, true)
      return recipe.ingredients[Number(m[3]) - 1]?.amount ?? 0
    }
    // Crafting time (seconds or ticks?) and rocket capacity (item weights) are not in the dump.
    return new Missing(`uses ${name}, which the editor cannot work out`)
  }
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
 * Free placeholders of the parent for the source's placeholders, lowest
 * first. When there are not enough, the source's placeholders the parent does
 * not use keep their names, the rest take what is left, and any still without
 * one keep their names (`clashing`: the game will treat them as the
 * parent's own).
 */
export function renumberPlaceholders(
  source: ReadonlySet<string>,
  parent: ReadonlySet<string>
): Renumbering {
  const free = PLACEHOLDERS.filter((p) => !parent.has(p))
  const sorted = [...source].sort(placeholderOrder)
  if (free.length < sorted.length) return scarceRenumbering(sorted, parent, free)
  return { map: new Map(sorted.map((from, i) => [from, free[i]!])), clashing: [] }
}

/**
 * Not enough free placeholders for all: those the parent does not use keep
 * their names, so a kept name can never be the target of another placeholder.
 */
function scarceRenumbering(
  sorted: readonly string[],
  parent: ReadonlySet<string>,
  free: readonly string[]
): Renumbering {
  const map = new Map<string, string>()
  for (const from of sorted) if (!parent.has(from)) map.set(from, from)
  const left = free.filter((p) => !map.has(p))
  const clashing: string[] = []
  for (const from of sorted.filter((p) => !map.has(p))) {
    const to = left.shift()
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
