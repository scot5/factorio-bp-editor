import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import type { PrototypeDb } from '../prototypes'
import { jsonEqual } from '../analysis/match'
import { copy } from '../edit/properties'
import {
  isPlaceholder,
  listText,
  parametersOf,
  parameterTitle,
  relationOf,
  relationText,
  sameRelation,
  wholeNumber,
  type BaseParameter
} from '../variants'
import { evaluateFormula, parseFormula, variablesOf } from './formula'
import type { Instance } from './types'

/**
 * Parameters and sub-blueprints (docs/spec/11-sub-blueprints.md
 * § Parameters): a source's entries merged into the parent's list, and
 * dependent formulas worked out with game data (for a variant's Use N,
 * 10 § Editing a variant).
 */

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647
/** `pN_s`, `pN_t`, `pN_r`, `pN_i1` … `pN_i6` (10 § Background). */
const GAME_VARIABLE = /^p(\d+)_(s|t|r|i([1-6]))$/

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
    return gameValueOf(name, m, target.id, this.db)
  }
}

/** What a game variable (`name`, matched as `m`) gives for an item, fluid or recipe. */
function gameValueOf(
  name: string,
  m: RegExpExecArray,
  id: string,
  db: PrototypeDb | undefined
): number | Missing {
  if (!db) return new Missing('needs game data')
  if (m[2] === 's') {
    const size = db.items[id]?.stackSize
    return size ?? new Missing(`needs the stack size of ${id}, which is unknown`, true)
  }
  if (m[3] !== undefined) {
    const recipe = db.recipes[id]
    if (!recipe) return new Missing(`needs the recipe ${id}, which is unknown`, true)
    return recipe.ingredients[Number(m[3]) - 1]?.amount ?? 0
  }
  // Crafting time (seconds or ticks?) and rocket capacity (item weights) are not in the dump.
  return new Missing(`uses ${name}, which the editor cannot work out`)
}

/** A formula's game variable split up: the placeholder's number and what it reads (`s`, `i1`). */
export function gameVariable(name: string): { n: number; reads: string } | undefined {
  const m = GAME_VARIABLE.exec(name)
  return m ? { n: Number(m[1]), reads: m[2]! } : undefined
}

/** A game variable's value for `id`, or undefined without (that) game data. */
export function gameNumber(name: string, id: string, db?: PrototypeDb): number | undefined {
  const m = GAME_VARIABLE.exec(name)
  const value = m ? gameValueOf(name, m, id, db) : undefined
  return typeof value === 'number' ? value : undefined
}

/**
 * Which parent entry a source entry is (docs/spec/11-sub-blueprints.md
 * § Parameters): an id entry by its placeholder, a number entry by its
 * formula variable, else its name, else its value. Undefined for anything
 * else.
 */
export function entryKey(entry: JsonValue): string | undefined {
  if (!isJsonObject(entry)) return undefined
  if (entry['type'] === 'id')
    return typeof entry['id'] === 'string' ? `id:${entry['id']}` : undefined
  if (entry['type'] !== 'number') return undefined
  const { variable, name, number } = entry
  if (typeof variable === 'string' && variable) return `variable:${variable}`
  if (typeof name === 'string' && name) return `name:${name}`
  return typeof number === 'string' ? `number:${number}` : undefined
}

/** One instance's entries, for `mergeEntries`. */
export interface InstanceEntries {
  title: string
  entries: readonly JsonObject[]
  /**
   * The source's whole list, to check that the parent keeps which ingredient
   * an entry gets (`placeWarnings`); absent: `entries`.
   */
  source?: JsonValue
}

export interface MergedEntries {
  /** The parent's new list; the same array when nothing changed. */
  list: JsonValue[]
  /**
   * Keys the parent had as its own (no instance held them): the instances
   * use the parent's entry and do not record it, so it is never theirs to
   * change or remove.
   */
  parents: Set<string>
  warnings: string[]
}

/**
 * Puts instances' entries into the parent's parameter list. An entry the
 * parent already has (by `entryKey`) is shared: the parent's stays, with a
 * warning when a number entry differs. One the updated instances held before
 * (`owned`) and no other instance needs (`others`) is theirs: it takes the
 * new contents, or is removed when no instance needs it any more. New ones
 * are appended in order. A changed list is put in the game's order
 * (`siblingsInOrder`, `inOrder`).
 */
export function mergeEntries(
  current: readonly JsonValue[],
  added: readonly InstanceEntries[],
  owned: ReadonlySet<string>,
  others: ReadonlySet<string>
): MergedEntries {
  const merger = new EntryMerger(current, added, owned, others)
  for (const { title, entries } of added) for (const entry of entries) merger.put(title, entry)
  const { parents } = merger
  const same = jsonEqual(merger.list, current)
  const list = same ? (current as JsonValue[]) : inOrder(merger.siblingsInOrder(added))
  const warnings = [
    ...merger.warnings,
    ...merger.relationWarnings(),
    ...added.flatMap((a) => placeWarnings(a, list))
  ]
  return { list, parents, warnings }
}

/** The dependency of an entry as text, the same for entries that share a recipe's ingredients out. */
function siblingKey(entry: JsonValue): string | undefined {
  const relation = isJsonObject(entry) ? relationOf(entry) : undefined
  return relation && `${relation.kind} ${relation.of}`
}

/** Which ingredient or product (from 1) each entry that depends on another one gets, by `entryKey`. */
function placesOf(list: readonly JsonValue[]): Map<string, { sibling: string; nth: number }> {
  const counts = new Map<string, number>()
  const out = new Map<string, { sibling: string; nth: number }>()
  for (const entry of list) {
    const sibling = siblingKey(entry)
    const key = entryKey(entry)
    if (sibling === undefined || key === undefined) continue
    const nth = (counts.get(sibling) ?? 0) + 1
    counts.set(sibling, nth)
    out.set(key, { sibling, nth })
  }
  return out
}

/**
 * The first entry that is an ingredient of a recipe gets its first
 * ingredient, the second its second (10 § Dependencies). Entries of other
 * sources, or one an instance filled in itself, can change that count.
 */
function placeWarnings(
  { title, entries, source }: InstanceEntries,
  list: readonly JsonValue[]
): string[] {
  const wanted = placesOf(Array.isArray(source) ? source : entries)
  if (!wanted.size) return []
  const got = placesOf(list)
  const moved = new Map<string, string[]>()
  for (const entry of entries) {
    const key = entryKey(entry) ?? ''
    const [a, b] = [wanted.get(key), got.get(key)]
    // Another dependency in the parent has its own warning.
    if (!isPlaceholder(entry['id']) || !a || a.sibling !== b?.sibling || a.nth === b.nth) continue
    const what = relationText(relationOf(entry))
    moved.set(what, [...(moved.get(what) ?? []), entry['id']])
  }
  return [...moved].map(
    ([what, ids]) =>
      `${title}: ${listText(ids)} ${ids.length === 1 ? 'is' : 'are'} ${what}, but not in the same place in the parent's list, so the game fills in another one than in the source.`
  )
}

/**
 * What each entry has to stay below, by index: what it reads, and the entry
 * before it with the same dependency, so that moving one up never changes
 * the ingredient another gets. Entries that read each other have no order,
 * so they do not hold each other.
 */
function heldBelow(list: readonly JsonValue[]): number[][] {
  const byKey = new Map<string, number>()
  list.forEach((entry, i) => {
    const key = entryKey(entry)
    if (key !== undefined && !byKey.has(key)) byKey.set(key, i)
  })
  const reads = list.map((entry) => readsOf(entry).flatMap((key) => byKey.get(key) ?? []))
  const reached = reads.map((_, i) => reachedFrom(reads, i))
  const previous = new Map<string, number>()
  return reads.map((ats, i) => {
    const below = ats.filter((at) => !reached[at]!.has(i))
    const sibling = siblingKey(list[i]!)
    if (sibling === undefined) return below
    const before = previous.get(sibling)
    previous.set(sibling, i)
    return before === undefined ? below : [...below, before]
  })
}

/** Everything an entry reads, directly or through what it reads. */
function reachedFrom(reads: readonly number[][], from: number): Set<number> {
  const out = new Set<number>()
  const open = [...reads[from]!]
  while (open.length) {
    const at = open.pop()!
    if (out.has(at)) continue
    out.add(at)
    open.push(...reads[at]!)
  }
  return out
}

/**
 * The entries with each below what it reads: the game works parameters out
 * from top to bottom, so a dependency or a formula can only read entries
 * above it. Entries that are in order already keep their places, and so do
 * those that depend on the same one among each other (`heldBelow`).
 */
export function inOrder(list: readonly JsonValue[]): JsonValue[] {
  const below = heldBelow(list)
  const placed = new Set<number>()
  const seen = new Set<number>()
  const put = (i: number): void => {
    if (seen.has(i)) return
    seen.add(i)
    for (const at of below[i]!.toSorted((a, b) => a - b)) put(at)
    placed.add(i)
  }
  list.forEach((_, i) => put(i))
  return [...placed].map((i) => list[i]!)
}

/** The state of one `mergeEntries`. */
class EntryMerger {
  readonly list: JsonValue[]
  readonly parents = new Set<string>()
  readonly warnings: string[] = []
  /** Keys whose entry this merge wrote: the first instance to bring one wins. */
  private readonly written = new Set<string>()
  /** Placeholders the parent has with another dependency, by message. */
  private readonly clashes = new Map<string, { title: string; clash: string; names: string[] }>()

  constructor(
    current: readonly JsonValue[],
    added: readonly InstanceEntries[],
    private readonly owned: ReadonlySet<string>,
    private readonly others: ReadonlySet<string>
  ) {
    const needed = new Set(added.flatMap((a) => a.entries.map(entryKey)))
    this.list = current.filter((e) => {
      const key = entryKey(e)
      return key === undefined || !this.ours(key) || needed.has(key)
    })
  }

  /** Held by the updated instances and by no other: theirs to change or remove. */
  private ours(key: string): boolean {
    return this.owned.has(key) && !this.others.has(key)
  }

  put(title: string, entry: JsonObject): void {
    const key = entryKey(entry)
    if (key === undefined) return
    const at = this.list.findIndex((e) => entryKey(e) === key)
    if (at < 0) {
      this.list.push(copy(entry))
      this.written.add(key)
      return
    }
    if (this.ours(key) && !this.written.has(key)) {
      if (!jsonEqual(this.list[at], entry)) this.list[at] = copy(entry)
      this.written.add(key)
      return
    }
    if (!this.owned.has(key) && !this.others.has(key) && !this.written.has(key))
      this.parents.add(key)
    const kept = this.list[at] as JsonObject
    const name = parameterTitle(parametersOf({ parameters: [entry] })[0]!)
    if (entry['type'] === 'number' && !jsonEqual(kept, entry))
      this.warnings.push(
        `${title}: the parent already has ${name} with other values; the parent's is kept.`
      )
    const [theirs, ours] = [relationOf(kept), relationOf(entry)]
    if (!isPlaceholder(entry['id']) || sameRelation(theirs, ours)) return
    const clash = `${relationText(ours)}, but ${relationText(theirs)} in the parent`
    const names = this.clashes.get(`${title}: ${clash}`)?.names ?? []
    this.clashes.set(`${title}: ${clash}`, { title, clash, names: [...names, name] })
  }

  /** Placeholders that depend on something else in the parent, one message for those alike. */
  relationWarnings(): string[] {
    return [...this.clashes.values()].map(
      ({ title, clash, names }) =>
        `${title}: ${listText(names)} ${names.length === 1 ? 'is' : 'are'} ${clash}; the parent's is kept. Another placeholder keeps them apart.`
    )
  }

  /**
   * The list with entries that depend on the same one in their source's
   * order, which decides the ingredient each gets. Only where this merge
   * wrote all of them: others' entries keep theirs.
   */
  siblingsInOrder(added: readonly InstanceEntries[]): JsonValue[] {
    const list = [...this.list]
    const rank = new Map<string, number>()
    for (const { entries } of added)
      for (const entry of entries) {
        const key = entryKey(entry)
        if (key !== undefined && !rank.has(key)) rank.set(key, rank.size)
      }
    const groups = new Map<string, number[]>()
    list.forEach((entry, i) => {
      const sibling = siblingKey(entry)
      if (sibling !== undefined) groups.set(sibling, [...(groups.get(sibling) ?? []), i])
    })
    const rankAt = (i: number): number => rank.get(entryKey(this.list[i]!) ?? '') ?? 0
    for (const places of groups.values()) {
      if (!places.every((i) => this.written.has(entryKey(list[i]!) ?? ''))) continue
      const sorted = places.toSorted((a, b) => rankAt(a) - rankAt(b))
      places.forEach((place, n) => {
        list[place] = this.list[sorted[n]!]!
      })
    }
    return list
  }
}

/**
 * The parent's list once instances are deleted (docs/spec/11-sub-blueprints.md
 * § Parameters): an entry the deleted instances held (`gone`) and no other
 * instance holds (`others`) is removed, unless the parent still uses it: an
 * id entry whose placeholder is still in the parent's settings (`used`, asked
 * only when an id entry would go), or read by a kept entry's formula or named
 * by its dependency (`ingredient-of`); a number entry whose variable a kept entry's formula
 * reads. An entry kept that way keeps what it reads in turn. The same array
 * when nothing goes.
 */
export function dropEntries(
  current: readonly JsonValue[],
  gone: ReadonlySet<string>,
  others: ReadonlySet<string>,
  used: () => ReadonlySet<string>
): JsonValue[] {
  const ours = (e: JsonValue): boolean => {
    const key = entryKey(e)
    return key !== undefined && gone.has(key) && !others.has(key)
  }
  if (!current.some(ours)) return current as JsonValue[]
  const kept = new Set(current.filter((e) => !ours(e)))
  const reads = new Reads(used)
  for (const e of kept) reads.add(e)
  // Keeping an entry can make another one needed (`ts = p0_s`): repeat until nothing changes.
  let grew = true
  while (grew) {
    grew = false
    for (const e of current)
      if (!kept.has(e) && reads.needs(e as JsonObject)) {
        kept.add(e)
        reads.add(e)
        grew = true
      }
  }
  const left = current.filter((e) => kept.has(e))
  return left.length === current.length ? (current as JsonValue[]) : left
}

/**
 * What an entry reads, as entry keys: the variables in its formula (`ts`, or
 * `p0_s` for `parameter-0`), and the id it depends on (`ingredient-of`).
 */
function readsOf(entry: JsonValue): string[] {
  if (!isJsonObject(entry)) return []
  const relation = relationOf(entry)
  const related = relation ? [`id:${relation.of}`] : []
  const text = entry['formula']
  if (typeof text !== 'string') return related
  const formula = parseFormula(text)
  // A formula the parser cannot read (`min(ts,100)`) still reads every name it mentions.
  const names = formula ? variablesOf(formula) : (text.match(/[A-Za-z_]\w*/g) ?? [])
  return [
    ...related,
    ...names.map((name) => {
      const n = GAME_VARIABLE.exec(name)?.[1]
      return n === undefined ? `variable:${name}` : `id:parameter-${n}`
    })
  ]
}

/** What the kept entries read. */
class Reads {
  private readonly keys = new Set<string>()

  constructor(private readonly used: () => ReadonlySet<string>) {}

  add(entry: JsonValue): void {
    for (const key of readsOf(entry)) this.keys.add(key)
  }

  /** Whether an entry a deleted instance held is still needed. */
  needs(entry: JsonObject): boolean {
    if (entry['type'] === 'id') {
      const id = entry['id'] as string
      // A filled-in entry is there for what depends on it, not for the settings with its signal.
      return this.keys.has(`id:${id}`) || (isPlaceholder(id) && this.used().has(id))
    }
    const variable = entry['variable']
    return typeof variable === 'string' && this.keys.has(`variable:${variable}`)
  }
}

/**
 * The parent entries an instance holds: its `entries`, or for a record from
 * before build step 7 the id entries of its renumbered placeholders.
 */
export function instanceEntryKeys(instance: Pick<Instance, 'entries' | 'parameters'>): string[] {
  return instance.entries ?? instance.parameters.map((p) => `id:${p.to}`)
}
