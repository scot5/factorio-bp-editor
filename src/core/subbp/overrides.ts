import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import type { PrototypeDb } from '../prototypes'
import {
  isPlaceholder,
  listText,
  matchValues,
  numberSlotValues,
  parametersOf,
  parameterTitle,
  relatedSignal,
  relationKindText,
  renameFormulaVariables,
  resolveVariant,
  rowRelation,
  variantRows,
  wholeNumber,
  type ParameterChanges,
  type ParameterRow,
  type ParameterValue,
  type RelationKind,
  type VariantSignal,
  type VariantVariable
} from '../variants'
import { evaluateFormula, parseFormula, variablesOf } from './formula'
import { materialiseResolved, type Materialised } from './materialise'
import { entryKey, gameNumber, gameVariable, instanceEntryKeys } from './parameters'
import { MAX_OWN_NAME, MAX_OWN_VARIABLE, type Instance, type OwnEntry } from './types'

/**
 * An instance's own parameters (docs/spec/11-sub-blueprints.md § Own
 * parameters): its values, names, variables and formulas applied to the
 * resolved source, as a variant's are to its base. On top of that:
 *
 * - parameters that are an ingredient or a product of a filled-in one are
 *   filled in too, since the parent has no such parameter to depend on;
 * - formulas that read a filled-in placeholder are worked out, since the
 *   parent's `pN` is another parameter;
 * - every number parameter that then differs from the source's gets an entry of
 *   its own in the parent, with a name, variable and literal nothing else uses.
 */

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

/** Whether there is anything in an instance's own parameters. */
export const hasOverrides = (changes: ParameterChanges | undefined): changes is ParameterChanges =>
  changes !== undefined &&
  changes.values.length +
    (changes.names?.length ?? 0) +
    (changes.variables?.length ?? 0) +
    (changes.formulas?.length ?? 0) +
    (changes.relations?.length ?? 0) >
    0

// ---------------------------------------------------------------------------
// Names in use

/** An asked number entry: the game replaces its value everywhere. */
export interface AskedNumber {
  key: string | undefined
  title: string
  number: number
}

/**
 * The names, formula variables and numbers in use, to pick free ones. Every
 * instance of an update is reserved before anything is picked, so nothing
 * picked equals what any of them uses, whatever their order. Which instance
 * gets which free one does follow the order.
 */
export class TakenNames {
  /** The parent's asked number entries. */
  private readonly asked: readonly AskedNumber[]
  private readonly names = new Set<string>()
  private readonly variables = new Set<string>()
  private readonly numbers = new Set<number>()
  /** Names, variables and numbers of the sources: what was picked before must not equal these either. */
  private readonly sourceWords = new Set<string>()
  private readonly sourceNumbers = new Set<number>()
  private readonly seen = new Set<JsonObject>()
  /** Numbers the instances set or work out: they are written as they are, so a picked one gives way. */
  private readonly written = new Set<number>()

  constructor(parent: JsonObject) {
    this.add(parent)
    this.asked = askedNumbers(parent)
  }

  private add(blueprint: JsonObject): void {
    for (const p of parametersOf(blueprint)) {
      if (p.name) this.names.add(p.name)
      if (p.variable) this.variables.add(p.variable)
    }
    for (const n of numbersIn(blueprint)) this.numbers.add(n)
  }

  /**
   * Adds what one instance of the update uses: its source, its changes, what
   * was worked out, and what was picked for it before (`own`), which the
   * parent no longer has when the instance is added again.
   */
  reserve(
    source: JsonObject,
    own: readonly OwnEntry[],
    prepared: PreparedOverrides | undefined
  ): void {
    this.addSource(source)
    if (!prepared) return
    this.addChanges(prepared.overrides)
    for (const { name, variable, number } of own) {
      if (name !== undefined) this.names.add(name)
      if (variable !== undefined) this.variables.add(variable)
      if (number !== undefined) this.numbers.add(number)
    }
    for (const n of numbersWritten(prepared)) {
      this.numbers.add(n)
      this.written.add(n)
    }
  }

  /** Adds what a resolved source uses (once). */
  private addSource(source: JsonObject): void {
    if (this.seen.has(source)) return
    this.seen.add(source)
    this.add(source)
    for (const p of parametersOf(source)) {
      if (p.name) this.sourceWords.add(p.name)
      if (p.variable) this.sourceWords.add(p.variable)
    }
    for (const n of numbersIn(source)) this.sourceNumbers.add(n)
  }

  /** Whether a name or variable picked before is still apart from the sources'. */
  keepsWord = (word: string): boolean => !this.sourceWords.has(word)

  /**
   * Whether a literal picked before is still apart from the sources' numbers,
   * from what the instances of the update write, and from the parent's
   * parameters the instance does not hold (`held`).
   * Plain settings with it are left out: a pasted copy of the instance
   * shares its parameter on purpose.
   */
  keepsNumber = (n: number, held: ReadonlySet<string>): boolean =>
    !this.sourceNumbers.has(n) &&
    !this.written.has(n) &&
    !this.asked.some((a) => a.number === n && (a.key === undefined || !held.has(a.key)))

  /** Adds what one instance's own parameters set, so that nothing picked equals it. */
  private addChanges(changes: ParameterChanges): void {
    for (const v of changes.values) if (v.type === 'number') this.numbers.add(v.value)
    for (const n of changes.names ?? []) this.names.add(n.name)
    for (const v of changes.variables ?? []) this.variables.add(v.variable)
  }

  freeName = (name: string): string => numbered(this.names, (n) => withSuffix(name, ` ${n}`))
  freeVariable = (name: string): string =>
    numbered(this.variables, (n) => withSuffix(name, `_${n}`))

  /** The first free number after `from`, so it is about as large as the one it stands for. */
  freeNumber(from: number): number {
    // A number past 32 bits (or past 2^53, where adding 1 changes nothing) is no place to start.
    let n = from >= INT32_MIN && from <= INT32_MAX ? from : 0
    do n = n >= INT32_MAX ? INT32_MIN : n + 1
    while (this.numbers.has(n))
    this.numbers.add(n)
    return n
  }
}

/** `Stack 2` or `stack_2`, cut short before the suffix where a record could not hold it. */
function withSuffix(word: string, suffix: string): string {
  const max = suffix.startsWith('_') ? MAX_OWN_VARIABLE : MAX_OWN_NAME
  // Never half of a surrogate pair at the cut.
  return word.slice(0, max - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
}

/** The first of `make(2)`, `make(3)`, … not in `used`, which it joins. */
function numbered(used: Set<string>, make: (n: number) => string): string {
  let n = 2
  while (used.has(make(n))) n++
  used.add(make(n))
  return make(n)
}

/** Every number of a blueprint's number entries and settings. */
function numbersIn(blueprint: JsonObject): number[] {
  const own = parametersOf(blueprint).flatMap((p) => wholeNumber(p.number) ?? [])
  return [...own, ...numberSlotValues(blueprint)]
}

export function askedNumbers(blueprint: JsonObject): AskedNumber[] {
  const list = blueprint['parameters'] as JsonValue[] | undefined
  return parametersOf(blueprint).flatMap((p) => {
    const number = wholeNumber(p.number)
    // The game computes a dependent itself, but it finds its slots by value too.
    if (p.type !== 'number' || number === undefined || !(p.asked || p.dependent)) return []
    return [{ key: entryKey(list![p.index]!), title: parameterTitle(p), number }]
  })
}

// ---------------------------------------------------------------------------
// Dependencies on a filled-in placeholder

/** Id parameters that depend on one that is filled in (§ Own parameters). */
interface Related {
  /** The rows, with a value for each that was worked out. */
  rows: ParameterRow[]
  /** What was worked out, by index in the source's list. */
  ids: Map<number, VariantSignal>
  /** Those with no such ingredient or product, or without game data. */
  left: LeftRelation[]
}

interface LeftRelation {
  row: ParameterRow
  kind: RelationKind
  /** The recipe it depends on. */
  of: string
}

/**
 * Fills in what depends on a filled-in parameter, as the game does: the first
 * entry in the list that is an ingredient of a recipe gets its first
 * ingredient, the second its second. One the instance fills in itself keeps
 * that, and counts. A parameter is worked out after the one it depends on,
 * also when the source has that one below it: the parent's list puts them in
 * order (`inOrder`).
 */
function fillRelated(rows: readonly ParameterRow[], db?: PrototypeDb): Related {
  const places = placesAmongRelated(rows)
  const filled = new Map<string, string>()
  const ids = new Map<number, VariantSignal>()
  const left = new Map<ParameterRow, LeftRelation>()
  for (const row of targetsFirst(rows)) {
    const found = relatedValue(row, filled, places.get(row) ?? 0, db)
    if (found && 'left' in found) left.set(row, found.left)
    else if (found) ids.set(row.parameter.index, found.value)
    const { id, setting, index } = row.parameter
    const set = row.value?.type === 'id' ? row.value.value : undefined
    const name = (ids.get(index) ?? set)?.name ?? id
    if (id !== undefined && name !== undefined && !setting && !isPlaceholder(name))
      filled.set(id, name)
  }
  return {
    rows: rows.map((row) => {
      const value = ids.get(row.parameter.index)
      if (value) return { ...row, value: { key: row.key, type: 'id' as const, value } }
      // The recipe has no such ingredient: the game asks for it like any other parameter. Left
      // depending on the recipe without the others, it would get the first ingredient.
      const of = left.get(row)?.of
      return of !== undefined && db?.recipes[of] ? { ...row, relation: null } : row
    }),
    ids,
    left: rows.flatMap((row) => left.get(row) ?? [])
  }
}

/** Which of the entries with the same dependency each row is (from 0), in the list's order. */
function placesAmongRelated(rows: readonly ParameterRow[]): Map<ParameterRow, number> {
  const counts = new Map<string, number>()
  const out = new Map<ParameterRow, number>()
  for (const row of rows) {
    const relation = rowRelation(row)
    if (!relation) continue
    const key = `${relation.kind} ${relation.of}`
    const nth = counts.get(key) ?? 0
    counts.set(key, nth + 1)
    out.set(row, nth)
  }
  return out
}

/** The rows with each after the one it depends on. */
function targetsFirst(rows: readonly ParameterRow[]): Set<ParameterRow> {
  const byId = new Map<string, ParameterRow>()
  for (const row of rows) {
    const { id, setting } = row.parameter
    if (id !== undefined && !setting && !byId.has(id)) byId.set(id, row)
  }
  const out = new Set<ParameterRow>()
  for (const row of rows) {
    const chain = new Set<ParameterRow>()
    let at: ParameterRow | undefined = row
    while (at && !out.has(at) && !chain.has(at)) {
      chain.add(at)
      at = byId.get(rowRelation(at)?.of ?? '')
    }
    for (const r of [...chain].toReversed()) out.add(r)
  }
  return out
}

/** The ingredient or product a row stands for, or that there is none, when what it depends on is filled in. */
function relatedValue(
  row: ParameterRow,
  filled: ReadonlyMap<string, string>,
  nth: number,
  db?: PrototypeDb
): { value: VariantSignal } | { left: LeftRelation } | undefined {
  const relation = rowRelation(row)
  if (!relation) return undefined
  const of = filled.get(relation.of)
  const set = row.value?.type === 'id' ? row.value.value : undefined
  if (of === undefined || !isPlaceholder(set?.name ?? row.parameter.id)) return undefined
  const found = db ? relatedSignal(db, relation.kind, of, nth) : undefined
  if (!found) return { left: { row, kind: relation.kind, of } }
  return {
    value: { ...found, ...(set?.quality === undefined ? {} : { quality: set.quality }) }
  }
}

/** Why parameters that depend on a filled-in one are still parameters, one message per recipe. */
function leftWarnings(title: string, left: readonly LeftRelation[], db?: PrototypeDb): string[] {
  const groups = new Map<string, LeftRelation[]>()
  for (const item of left) {
    const key = `${item.kind} ${item.of}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups.values()].map((group) => {
    const { kind, of } = group[0]!
    const names = listText(group.map((item) => item.row.title))
    const stay = group.length === 1 ? 'stays a parameter' : 'stay parameters'
    if (!db)
      return `${title}: ${names} ${stay}; load game data and update it to work out what ${of} needs.`
    const what = relationKindText(kind).replace(/ of$/, '')
    const why = db.recipes[of] ? `${of} has no other ${what}` : `there is no recipe named ${of}`
    return `${title}: ${names} ${stay}; ${why}.`
  })
}

// ---------------------------------------------------------------------------
// Formulas that read a filled-in placeholder

export interface WorkedOut {
  /** Dependent entries that became a plain number, by index in the source's list. */
  values: Map<number, number>
  /** Formulas with the numbers that are known filled in, by index. */
  formulas: Map<number, string>
  /**
   * Titles of entries that share a number in the source but would differ once
   * worked out: their settings cannot be told apart, so they stay formulas.
   */
  mixed: string[][]
}

/**
 * A source's filled-in entry given placeholder M is read as `pM` with this
 * private-use character for its `p` until the source is resolved, so that a
 * rename of `parameter-M` itself does not rename it again. No name in a
 * formula can contain it, so only what was translated is turned back.
 */
const TRANSLATED = '\uE000'
const unmarked = (formula: string): string => formula.replaceAll(TRANSLATED, 'p')

/** The formula an entry has before anything is worked out: the instance's own, or the source's. */
const formulaOf = (row: ParameterRow): string | undefined =>
  row.parameter.dependent ? (row.formula ?? row.parameter.formula) : undefined

/** A formula's names, also when the parser cannot read it (`min(ts,100)`). */
const namesIn = (formula: string): string[] => formula.match(/\b[A-Za-z_]\w*/g) ?? []

/** A number as it can stand in a formula. */
const asTerm = (n: number): string => (n < 0 ? `(${n})` : String(n))

/**
 * Works out the ids that depend on a filled-in placeholder, then the
 * formulas that read a placeholder the instance (or the
 * source's variant) filled in: what is known becomes a number, and a formula
 * with nothing left to read becomes its value, which the formulas that read
 * its variable then use. A formula that also reads what the game asks for
 * stays a formula. Nothing is worked out without game data.
 */
export function workOut(
  source: JsonObject,
  overrides: ParameterChanges,
  db?: PrototypeDb
): WorkedOut & Pick<Related, 'ids'> {
  const { rows, ids } = fillRelated(variantRows(source, overrides).rows, db)
  const out = solve(rows, db)
  return { ...out, ids, formulas: new Map([...out.formulas].map(([i, f]) => [i, unmarked(f)])) }
}

/** The number an entry holds in the source, however it is written (`01011` is 1011). */
const literalOf = (row: ParameterRow): number | undefined => wholeNumber(row.parameter.number)

/** Works the formulas out, leaving alone the entries whose shared literal would get two values. */
function solve(rows: readonly ParameterRow[], db?: PrototypeDb): WorkedOut {
  const blocked = new Set<number>()
  const mixed: string[][] = []
  for (;;) {
    const out = solveOnce(rows, blocked, db)
    const clash = literalClash(rows, out)
    if (!clash) return { ...out, mixed }
    blocked.add(clash.number)
    mixed.push(clash.titles)
  }
}

/** Number entries that share a literal of which some got a value the others do not have. */
function literalClash(
  rows: readonly ParameterRow[],
  { values }: WorkedOut
): { number: number; titles: string[] } | undefined {
  for (const row of rows) {
    const number = literalOf(row)
    const value = values.get(row.parameter.index)
    if (value === undefined || number === undefined) continue
    const sharing = rows.filter((r) => r.parameter.type === 'number' && literalOf(r) === number)
    if (sharing.some((r) => values.get(r.parameter.index) !== value))
      return { number, titles: sharing.map((r) => r.title) }
  }
  return undefined
}

function solveOnce(
  rows: readonly ParameterRow[],
  blocked: ReadonlySet<number>,
  db?: PrototypeDb
): WorkedOut {
  const out: WorkedOut = { values: new Map(), formulas: new Map(), mixed: [] }
  const dependents = rows.filter((r) => formulaOf(r) !== undefined)
  const known = filledReads(rows, dependents, db)
  // A value can make another formula's variable known: repeat until nothing changes.
  let grew = known.size > 0
  while (grew) {
    grew = false
    for (const row of dependents)
      if (!out.values.has(row.parameter.index) && workOutRow(row, known, blocked, out)) grew = true
  }
  return out
}

/** What every formula reads from a filled-in placeholder, as text, by game variable. */
function filledReads(
  rows: readonly ParameterRow[],
  dependents: readonly ParameterRow[],
  db: PrototypeDb | undefined
): Map<string, string> {
  const known = new Map<string, string>()
  for (const name of new Set(dependents.flatMap((r) => namesIn(formulaOf(r)!)))) {
    const text = filledRead(rows, name, db)
    if (text !== undefined) known.set(name, text)
  }
  return known
}

/** Fills what is known into one formula; true when that gives its value. */
function workOutRow(
  row: ParameterRow,
  known: Map<string, string>,
  blocked: ReadonlySet<number>,
  out: WorkedOut
): boolean {
  const { index, variable } = row.parameter
  const number = literalOf(row)
  const formula = formulaOf(row)!
  const text = renameFormulaVariables(formula, known)
  if (text === formula) return false
  const value = number !== undefined && blocked.has(number) ? undefined : constantOf(row, text)
  if (value === undefined) {
    out.formulas.set(index, text)
    return false
  }
  out.formulas.delete(index)
  out.values.set(index, value)
  if (variable !== undefined) known.set(variable, asTerm(value))
  return true
}

/** What a game variable reads once its placeholder is filled in, or undefined when it is not. */
function filledRead(
  rows: readonly ParameterRow[],
  name: string,
  db: PrototypeDb | undefined
): string | undefined {
  const read = gameVariable(name)
  if (!read) return undefined
  const ids = rows.filter((r) => r.parameter.type === 'id' && !r.parameter.setting)
  const asked = ids.find((r) => r.parameter.id === `parameter-${read.n}`)
  // No such placeholder: the entry at that place, as `computeDependents` reads it. The source's
  // variant filled it in, or it has another placeholder (a lone `parameter-1` read as `p0_s`).
  const row = asked ?? ids.find((r) => r.parameter.index === read.n)
  if (!row) return undefined
  const set = row.value?.type === 'id' ? row.value.value.name : undefined
  if (set === undefined && isPlaceholder(row.parameter.id)) return undefined
  const id = set ?? row.parameter.id
  if (id === undefined) return undefined
  if (isPlaceholder(id))
    // Renaming a placeholder renames its variables when the source is resolved.
    return asked ? undefined : `${TRANSLATED}${id.slice('parameter-'.length)}_${read.reads}`
  const value = gameNumber(name, id, db)
  return value === undefined ? undefined : asTerm(value)
}

/** The value of a formula that reads nothing any more; a value the instance set itself wins. */
function constantOf(row: ParameterRow, text: string): number | undefined {
  if (literalOf(row) === undefined) return undefined
  const formula = parseFormula(text)
  if (!formula || variablesOf(formula).length) return undefined
  if (row.value?.type === 'number') return row.value.value
  const value = Math.trunc(evaluateFormula(formula, new Map())) + 0
  return value >= INT32_MIN && value <= INT32_MAX ? value : undefined
}

// ---------------------------------------------------------------------------
// Applying

export interface Overridden {
  materialised: Materialised
  /** The instance's changes with refreshed keys (10 § Matching); absent when there are none. */
  overrides?: ParameterChanges
  /** The separate entries its number parameters got. */
  own?: OwnEntry[]
  /** Warnings for numbers that equal another parameter's, given the parent's entries after the update. */
  collisions?: (parent: readonly AskedNumber[]) => string[]
}

const NOTHING: WorkedOut = { values: new Map(), formulas: new Map(), mixed: [] }

/** An instance's own parameters matched to its source and worked out, before anything is picked for it. */
export interface PreparedOverrides {
  overrides: ParameterChanges
  /** Matched to the source; the rows also have the ids that were worked out. */
  found: ReturnType<typeof variantRows>
  worked: WorkedOut
  /** Parameters whose ingredient or product could not be worked out. */
  left: LeftRelation[]
}

/** Matches and works out an instance's own parameters; undefined when it has none. */
export function prepareOverrides(
  source: JsonObject,
  overrides: ParameterChanges | undefined,
  db?: PrototypeDb
): PreparedOverrides | undefined {
  if (!hasOverrides(overrides)) return undefined
  const found = variantRows(source, overrides)
  const { rows, left } = fillRelated(found.rows, db)
  return { overrides, found: { ...found, rows }, worked: solve(rows, db), left }
}

/** The numbers an instance writes into its settings: those worked out, and those it sets. */
const numbersWritten = ({ found, worked }: PreparedOverrides): number[] => [
  ...worked.values.values(),
  ...found.rows.flatMap((row) => numberSet(row) ?? [])
]

/** What an instance with its own parameters gets of its source. `used` has every instance of the update reserved. */
export function applyOverrides(
  source: { title: string; materialised: Materialised },
  instance: Pick<Instance, 'own' | 'entries' | 'parameters'>,
  prepared: PreparedOverrides,
  used: TakenNames,
  db?: PrototypeDb
): Overridden {
  const { title, materialised } = source
  const { overrides, found, worked, left } = prepared
  const { rows } = found
  const blueprint = materialised.source
  const held = new Set(instanceEntryKeys(instance))
  const own = ownEntries(blueprint, rows, worked, { own: instance.own ?? [], held }, used)

  const resolved = resolveVariant(blueprint, changesOf(rows, worked, own)).blueprint
  const list = resolved['parameters']
  for (const entry of Array.isArray(list) ? list : [])
    if (isJsonObject(entry) && typeof entry['formula'] === 'string')
      entry['formula'] = unmarked(entry['formula'])
  const checked = ownWarnings(blueprint, rows, worked, own, db)
  const result = materialiseResolved(
    title,
    resolved,
    materialised.hash,
    new Set(worked.values.keys())
  )
  const orphans = [
    ...found.orphans,
    ...found.nameOrphans,
    ...found.variableOrphans,
    ...found.formulaOrphans,
    ...found.relationOrphans
  ]
  const warnings = [
    ...(db || !result.warnings.length
      ? result.warnings
      : [...result.warnings, `${title}: load game data and update it to work its formulas out.`]),
    ...leftWarnings(title, left, db),
    ...orphans.map((o) => `${title}: ${o.title} (${o.detail}) is no longer in the source.`),
    ...checked.map((message) => `${title}: ${message.replaceAll('in the base', 'in the source')}`),
    ...worked.mixed.map(
      (titles) =>
        `${title}: ${titles.join(' and ')} share a value in the source but need different ones, so their formulas were not worked out.`
    )
  ]
  const inside = askedNumbers({ parameters: result.parameters })
  return {
    materialised: { ...result, warnings },
    overrides: rekeyed(overrides, rows),
    own,
    collisions: (parent) => {
      const outside = parent.filter(
        (a) => !inside.some((b) => b.key === a.key && b.number === a.number)
      )
      return mixedUp(title, rows, worked, inside, outside)
    }
  }
}

/**
 * What the instance set itself, checked as a variant's changes are. Of the
 * numbers that equal another parameter's, only those that still do with the
 * numbers the instance gets: a worked-out parameter has no entry in the
 * parent, and one with a literal of its own has another number.
 */
function ownWarnings(
  blueprint: JsonObject,
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  own: readonly OwnEntry[],
  db?: PrototypeDb
): string[] {
  // What still depends on a filled-in parameter is said in `leftWarnings`, with the reason.
  const warnings = resolveVariant(blueprint, changesOf(rows, NOTHING, []), db).warnings.filter(
    (w) => w.kind !== 'ingredient-of'
  )
  if (!warnings.some((w) => w.kind === 'shared-value')) return warnings.map((w) => w.message)
  const list = blueprint['parameters']
  const unasked: JsonObject = Array.isArray(list)
    ? {
        ...blueprint,
        parameters: list.map((entry, i) =>
          worked.values.has(i) && isJsonObject(entry)
            ? { ...entry, 'not-parametrised': true }
            : entry
        )
      }
    : blueprint
  // Without the names and variables picked, so the messages name the parameters alike.
  const literals = own.map(({ key, type, number }) => ({
    key,
    type,
    ...(number === undefined ? {} : { number })
  }))
  const after = resolveVariant(unasked, changesOf(rows, worked, literals)).warnings
  const still = new Set(after.map((w) => w.message))
  return warnings
    .filter((w) => w.kind !== 'shared-value' || still.has(w.message))
    .map((w) => w.message)
}

/** Picks a name, variable and literal for each number entry that differs from the source's. */
function ownEntries(
  blueprint: JsonObject,
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  before: { own: readonly OwnEntry[]; held: ReadonlySet<string> },
  taken: TakenNames
): OwnEntry[] {
  const kept = new Map(
    matchValues(parametersOf(blueprint), before.own).matches.map((m) => [
      m.parameter.index,
      before.own[m.value]!
    ])
  )
  // Literals by the source's: entries that share one keep sharing it, as the game matches by value.
  const literals = new Map<number, number>()
  for (const row of rows) {
    const from = literalOf(row)
    const to = worked.values.get(row.parameter.index) ?? numberSet(row)
    if (from !== undefined && to !== undefined) literals.set(from, to)
  }
  /** The name (`Stack 2`) or variable (`stack_2`) for an entry that has one: the one picked before, or a free one. */
  const wordFor = (
    word: string | undefined,
    old: string | undefined,
    separator: ' ' | '_'
  ): string | undefined => {
    if (!word) return undefined
    const at = old?.lastIndexOf(separator) ?? -1
    if (old !== undefined && at > 0 && withSuffix(word, old.slice(at)) === old)
      if (taken.keepsWord(old)) return old
    return separator === ' ' ? taken.freeName(word) : taken.freeVariable(word)
  }
  const literalFor = (row: ParameterRow, old: number | undefined): number | undefined => {
    const from = literalOf(row)
    if (formulaOf(row) === undefined || from === undefined || literals.has(from)) return undefined
    const keeps = old !== undefined && taken.keepsNumber(old, before.held)
    const number = keeps ? old : taken.freeNumber(from)
    literals.set(from, number)
    return number
  }
  return changedEntries(rows, worked).flatMap((row): OwnEntry[] => {
    const old = kept.get(row.parameter.index)
    const name = row.name === undefined ? wordFor(row.parameter.name, old?.name, ' ') : undefined
    const variable =
      row.variable === undefined ? wordFor(row.parameter.variable, old?.variable, '_') : undefined
    const number = literalFor(row, old?.number)
    if (name === undefined && variable === undefined && number === undefined) return []
    return [
      {
        key: row.key,
        type: 'number',
        ...(name === undefined ? {} : { name }),
        ...(variable === undefined ? {} : { variable }),
        ...(number === undefined ? {} : { number })
      }
    ]
  })
}

/** The number value set on a row, when it is another than the source's. */
const numberSet = (row: ParameterRow): number | undefined =>
  row.value?.type === 'number' && row.value.value !== literalOf(row) ? row.value.value : undefined

/**
 * The number entries that differ from the source's: those changed, those
 * that share a changed literal, and those whose formula reads one of them
 * (its variable gets another name).
 */
function changedEntries(rows: readonly ParameterRow[], worked: WorkedOut): ParameterRow[] {
  const entries = rows.filter(
    (r) =>
      r.parameter.type === 'number' && !r.parameter.setting && !worked.values.has(r.parameter.index)
  )
  const literals = new Set<number | undefined>()
  for (const row of rows)
    if (worked.values.has(row.parameter.index) || numberSet(row) !== undefined)
      literals.add(literalOf(row))
  const renamed = new Set(rows.flatMap(renamedPlaceholder))
  const changed = new Set<ParameterRow>()
  const differs = (row: ParameterRow): boolean => {
    const { index, formula } = row.parameter
    const number = literalOf(row)
    if (row.nameAt !== undefined || row.variableAt !== undefined) return true
    if (number !== undefined && literals.has(number)) return true
    const text = worked.formulas.get(index) ?? formulaOf(row)
    if (text === undefined) return false
    return unmarked(text) !== formula || namesIn(text).some((name) => renamed.has(gamePart(name)))
  }
  let grew = true
  while (grew) {
    grew = false
    for (const row of entries) {
      if (changed.has(row) || !differs(row)) continue
      changed.add(row)
      grew = true
      if (row.parameter.variable !== undefined) renamed.add(row.parameter.variable)
      // It gets a literal of its own, and with it the entries that share it.
      if (formulaOf(row) !== undefined) literals.add(literalOf(row))
    }
  }
  return entries.filter((r) => changed.has(r))
}

/** `p0` for a game variable (`p0_s`); any other name is itself. */
function gamePart(name: string): string {
  const read = gameVariable(name)
  return read ? `p${read.n}` : name
}

/** `p0` when the instance renames `parameter-0` to another placeholder. */
function renamedPlaceholder({ parameter: { id }, value }: ParameterRow): string[] {
  if (value?.type !== 'id' || !isPlaceholder(id)) return []
  const to = value.value.name
  return isPlaceholder(to) && to !== id ? [`p${id.slice('parameter-'.length)}`] : []
}

/** Everything the source is resolved with: the instance's changes, what was worked out, and its own entries. */
function changesOf(
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  own: readonly OwnEntry[]
): ParameterChanges {
  const ownOf = new Map(own.map((entry) => [entry.key.index, entry]))
  const values: ParameterValue[] = []
  const names: NonNullable<ParameterChanges['names']> = []
  const variables: VariantVariable[] = []
  const formulas: NonNullable<ParameterChanges['formulas']> = []
  const relations: NonNullable<ParameterChanges['relations']> = []
  for (const row of rows) {
    const { parameter: p, key } = row
    const entry = ownOf.get(p.index)
    const number = worked.values.get(p.index) ?? entry?.number
    const name = row.name ?? entry?.name
    const variable = row.variable ?? entry?.variable
    const formula = worked.formulas.get(p.index) ?? row.formula
    if (row.value) values.push({ ...row.value, key })
    else if (number !== undefined) values.push({ key, type: 'number', value: number })
    if (name !== undefined) names.push({ key, type: p.type, name })
    if (variable !== undefined) variables.push({ key, type: 'number', variable })
    if (formula !== undefined) formulas.push({ key, type: 'number', formula })
    if (row.relation !== undefined) relations.push({ key, type: 'id', relation: row.relation })
  }
  return { values, names, variables, formulas, relations }
}

/** The instance's changes with the keys their parameters have now; orphans and the order are kept. */
function rekeyed(changes: ParameterChanges, rows: readonly ParameterRow[]): ParameterChanges {
  const refresh = <T extends { key: ParameterRow['key'] }>(
    items: readonly T[],
    at: (row: ParameterRow) => number | undefined
  ): T[] => {
    const keys = new Map(rows.map((r) => [at(r), r.key]))
    return items.map((item, i) => ({ ...item, key: keys.get(i) ?? item.key }))
  }
  const { values, names, variables, formulas, relations } = changes
  return {
    values: refresh(values, (r) => r.at),
    ...(names?.length ? { names: refresh(names, (r) => r.nameAt) } : {}),
    ...(variables?.length ? { variables: refresh(variables, (r) => r.variableAt) } : {}),
    ...(formulas?.length ? { formulas: refresh(formulas, (r) => r.formulaAt) } : {}),
    ...(relations?.length ? { relations: refresh(relations, (r) => r.relationAt) } : {})
  }
}

/**
 * Numbers the instance set or worked out that equal another parameter's
 * value: the game replaces a parameter's value wherever it stands. Numbers it
 * set were checked against its own parameters already (`inside`), as a
 * variant's are.
 */
function mixedUp(
  title: string,
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  inside: readonly AskedNumber[],
  outside: readonly AskedNumber[]
): string[] {
  return rows.flatMap((row) => {
    const value = worked.values.get(row.parameter.index)
    const number = value ?? numberSet(row)
    const among = value === undefined ? outside : [...inside, ...outside]
    const other = number === undefined ? undefined : among.find((a) => a.number === number)
    return other
      ? [
          `${title}: ${row.title} is ${number}, the same as ${other.title}; the game will change them together.`
        ]
      : []
  })
}
