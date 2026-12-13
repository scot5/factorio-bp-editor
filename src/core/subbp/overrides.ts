import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import type { PrototypeDb } from '../prototypes'
import {
  isPlaceholder,
  matchValues,
  numberSlotValues,
  parametersOf,
  parameterTitle,
  renameFormulaVariables,
  resolveVariant,
  variantRows,
  wholeNumber,
  type ParameterChanges,
  type ParameterRow,
  type ParameterValue,
  type VariantVariable
} from '../variants'
import { evaluateFormula, parseFormula, variablesOf } from './formula'
import { materialiseResolved, type Materialised } from './materialise'
import { entryKey, gameNumber, gameVariable, instanceEntryKeys } from './parameters'
import type { Instance, OwnEntry } from './types'

/**
 * An instance's own parameters (docs/spec/11-sub-blueprints.md § Own
 * parameters): its values, names, variables and formulas applied to the
 * resolved source, as a variant's are to its base. On top of that:
 *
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
    (changes.formulas?.length ?? 0) >
    0

// ---------------------------------------------------------------------------
// Names in use

/** An asked number entry of the parent: the game replaces its value everywhere. */
interface AskedNumber {
  key: string | undefined
  title: string
  number: number
}

/** The names, formula variables and numbers in use, to pick free ones. */
export class TakenNames {
  /** The parent's asked number entries. */
  readonly asked: readonly AskedNumber[]
  private readonly names = new Set<string>()
  private readonly variables = new Set<string>()
  private readonly numbers = new Set<number>()
  private readonly seen = new Set<JsonObject>()

  constructor(parent: JsonObject) {
    this.add(parent)
    this.asked = askedNumbers(parent)
  }

  /** Adds what a blueprint uses (once). */
  add(blueprint: JsonObject): void {
    if (this.seen.has(blueprint)) return
    this.seen.add(blueprint)
    for (const p of parametersOf(blueprint)) {
      if (p.name) this.names.add(p.name)
      if (p.variable) this.variables.add(p.variable)
      const n = wholeNumber(p.number)
      if (n !== undefined) this.numbers.add(n)
    }
    for (const n of numberSlotValues(blueprint)) this.numbers.add(n)
  }

  /** Adds what one instance's own parameters set, so that nothing picked equals it. */
  addChanges(changes: ParameterChanges): void {
    for (const v of changes.values) if (v.type === 'number') this.numbers.add(v.value)
    for (const n of changes.names ?? []) this.names.add(n.name)
    for (const v of changes.variables ?? []) this.variables.add(v.variable)
  }

  freeName = (name: string): string => numbered(this.names, (n) => `${name} ${n}`)
  freeVariable = (name: string): string => numbered(this.variables, (n) => `${name}_${n}`)

  /** The first free number after `from`, so it is about as large as the one it stands for. */
  freeNumber(from: number): number {
    let n = from
    do n = n >= INT32_MAX ? INT32_MIN : n + 1
    while (this.numbers.has(n))
    this.numbers.add(n)
    return n
  }
}

/** The first of `make(2)`, `make(3)`, … not in `used`, which it joins. */
function numbered(used: Set<string>, make: (n: number) => string): string {
  let n = 2
  while (used.has(make(n))) n++
  used.add(make(n))
  return make(n)
}

function askedNumbers(blueprint: JsonObject): AskedNumber[] {
  const list = blueprint['parameters'] as JsonValue[] | undefined
  return parametersOf(blueprint).flatMap((p) => {
    const number = wholeNumber(p.number)
    // The game computes a dependent itself, but it finds its slots by value too.
    if (p.type !== 'number' || number === undefined || !(p.asked || p.dependent)) return []
    return [{ key: entryKey(list![p.index]!), title: parameterTitle(p), number }]
  })
}

// ---------------------------------------------------------------------------
// Formulas that read a filled-in placeholder

export interface WorkedOut {
  /** Dependent entries that became a plain number, by index in the source's list. */
  values: Map<number, number>
  /** Formulas with the numbers that are known filled in, by index. */
  formulas: Map<number, string>
}

/** The formula an entry has before anything is worked out: the instance's own, or the source's. */
const formulaOf = (row: ParameterRow): string | undefined =>
  row.parameter.dependent ? (row.formula ?? row.parameter.formula) : undefined

/** A formula's names, also when the parser cannot read it (`min(ts,100)`). */
const namesIn = (formula: string): string[] => formula.match(/[A-Za-z_]\w*/g) ?? []

/** A number as it can stand in a formula. */
const asTerm = (n: number): string => (n < 0 ? `(${n})` : String(n))

/**
 * Works out the formulas that read a placeholder the instance (or the
 * source's variant) filled in: what is known becomes a number, and a formula
 * with nothing left to read becomes its value, which the formulas that read
 * its variable then use. A formula that also reads what the game asks for
 * stays a formula. Nothing is worked out without game data.
 */
export function workOut(
  source: JsonObject,
  overrides: ParameterChanges,
  db?: PrototypeDb
): WorkedOut {
  return solve(variantRows(source, overrides).rows, db)
}

function solve(rows: readonly ParameterRow[], db?: PrototypeDb): WorkedOut {
  const out: WorkedOut = { values: new Map(), formulas: new Map() }
  const dependents = rows.filter((r) => formulaOf(r) !== undefined)
  const known = filledReads(rows, dependents, db)
  // A value can make another formula's variable known: repeat until nothing changes.
  let grew = known.size > 0
  while (grew) {
    grew = false
    for (const row of dependents)
      if (!out.values.has(row.parameter.index) && workOutRow(row, known, out)) grew = true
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
function workOutRow(row: ParameterRow, known: Map<string, string>, out: WorkedOut): boolean {
  const { index, variable } = row.parameter
  const formula = formulaOf(row)!
  const text = renameFormulaVariables(formula, known)
  if (text === formula) return false
  const value = constantOf(row, text)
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
  // Filled in by the source's variant: the entry at that place (`computeDependents`).
  const row = asked ?? ids.find((r) => r.parameter.index === read.n)
  if (!row || (!asked && isPlaceholder(row.parameter.id))) return undefined
  const set = row.value?.type === 'id' ? row.value.value.name : undefined
  const id = set ?? row.parameter.id
  if (id === undefined) return undefined
  if (isPlaceholder(id))
    // Renaming a placeholder renames its variables when the source is resolved.
    return asked ? undefined : `p${id.slice('parameter-'.length)}_${read.reads}`
  const value = gameNumber(name, id, db)
  return value === undefined ? undefined : asTerm(value)
}

/** The value of a formula that reads nothing any more; a value the instance set itself wins. */
function constantOf(row: ParameterRow, text: string): number | undefined {
  if (wholeNumber(row.parameter.number) === undefined) return undefined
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
}

/** What an instance gets of its source: the source itself, or with its own parameters applied. */
export function applyOverrides(
  source: { title: string; materialised: Materialised },
  instance: Pick<Instance, 'overrides' | 'own' | 'entries' | 'parameters'>,
  taken: () => TakenNames,
  db?: PrototypeDb
): Overridden {
  const { overrides } = instance
  const { title, materialised } = source
  if (!hasOverrides(overrides)) return { materialised }
  const blueprint = materialised.source
  const found = variantRows(blueprint, overrides)
  const { rows } = found
  const worked = solve(rows, db)
  const used = taken()
  used.add(blueprint)
  used.addChanges(overrides)
  const own = ownEntries(blueprint, rows, worked, instance.own ?? [], used)

  const resolved = resolveVariant(blueprint, changesOf(rows, worked, own)).blueprint
  const result = materialiseResolved(
    title,
    resolved,
    materialised.hash,
    new Set(worked.values.keys())
  )
  const held = new Set(instanceEntryKeys(instance))
  const orphans = [
    ...found.orphans,
    ...found.nameOrphans,
    ...found.variableOrphans,
    ...found.formulaOrphans
  ]
  const warnings = [
    ...(db || !result.warnings.length
      ? result.warnings
      : [...result.warnings, `${title}: load game data and update it to work its formulas out.`]),
    ...orphans.map((o) => `${title}: ${o.title} (${o.detail}) is no longer in the source.`),
    ...mixedUp(title, rows, worked, resolved, [
      ...askedNumbers({ parameters: result.parameters }),
      ...used.asked.filter((a) => a.key === undefined || !held.has(a.key))
    ])
  ]
  return {
    materialised: { ...result, warnings },
    overrides: rekeyed(overrides, rows),
    own
  }
}

/** Picks a name, variable and literal for each number entry that differs from the source's. */
function ownEntries(
  blueprint: JsonObject,
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  before: readonly OwnEntry[],
  taken: TakenNames
): OwnEntry[] {
  const kept = new Map(
    matchValues(parametersOf(blueprint), before).matches.map((m) => [
      m.parameter.index,
      before[m.value]!
    ])
  )
  // Literals by the source's: entries that share one keep sharing it, as the game matches by value.
  const literals = new Map<number, number>()
  for (const row of rows) {
    const from = wholeNumber(row.parameter.number)
    const to = worked.values.get(row.parameter.index) ?? numberSet(row)
    if (from !== undefined && to !== undefined) literals.set(from, to)
  }
  return changedEntries(rows, worked).flatMap((row): OwnEntry[] => {
    const { name, variable, index } = row.parameter
    const old = kept.get(index)
    const entry: OwnEntry = { key: row.key, type: 'number' }
    if (name && row.name === undefined)
      entry.name = old?.name?.startsWith(`${name} `) ? old.name : taken.freeName(name)
    if (variable && row.variable === undefined)
      entry.variable = old?.variable?.startsWith(`${variable}_`)
        ? old.variable
        : taken.freeVariable(variable)
    const from = wholeNumber(row.parameter.number)
    if (formulaOf(row) !== undefined && from !== undefined) {
      const shared = literals.get(from)
      if (shared === undefined) {
        entry.number = old?.number ?? taken.freeNumber(from)
        literals.set(from, entry.number)
      }
    }
    const { name: n, variable: v, number } = entry
    return n === undefined && v === undefined && number === undefined ? [] : [entry]
  })
}

/** The number value set on a row, when it is another than the source's. */
const numberSet = (row: ParameterRow): number | undefined =>
  row.value?.type === 'number' && String(row.value.value) !== row.parameter.number
    ? row.value.value
    : undefined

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
  const literals = new Set<string | undefined>()
  for (const row of rows)
    if (worked.values.has(row.parameter.index) || numberSet(row) !== undefined)
      literals.add(row.parameter.number)
  const renamed = new Set(rows.flatMap(renamedPlaceholder))
  const changed = new Set<ParameterRow>()
  const differs = (row: ParameterRow): boolean => {
    const { index, number, formula } = row.parameter
    if (row.nameAt !== undefined || row.variableAt !== undefined) return true
    if (number !== undefined && literals.has(number)) return true
    const text = worked.formulas.get(index) ?? formulaOf(row)
    if (text === undefined) return false
    return text !== formula || namesIn(text).some((name) => renamed.has(gamePart(name)))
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
      if (formulaOf(row) !== undefined) literals.add(row.parameter.number)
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
  }
  return { values, names, variables, formulas }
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
  const { values, names, variables, formulas } = changes
  return {
    values: refresh(values, (r) => r.at),
    ...(names?.length ? { names: refresh(names, (r) => r.nameAt) } : {}),
    ...(variables?.length ? { variables: refresh(variables, (r) => r.variableAt) } : {}),
    ...(formulas?.length ? { formulas: refresh(formulas, (r) => r.formulaAt) } : {})
  }
}

/**
 * Numbers the instance set or worked out that equal another parameter's
 * value: the game replaces a parameter's value wherever it stands.
 */
function mixedUp(
  title: string,
  rows: readonly ParameterRow[],
  worked: WorkedOut,
  resolved: JsonObject,
  asked: readonly AskedNumber[]
): string[] {
  const list = resolved['parameters']
  return rows.flatMap((row) => {
    const { index } = row.parameter
    const number = worked.values.get(index) ?? numberSet(row)
    if (number === undefined) return []
    const entry = Array.isArray(list) ? list[index] : undefined
    const key = isJsonObject(entry) && !worked.values.has(index) ? entryKey(entry) : undefined
    const other = asked.find((a) => a.number === number && (key === undefined || a.key !== key))
    return other
      ? [
          `${title}: ${row.title} is ${number}, the same as ${other.title}; the game will change them together.`
        ]
      : []
  })
}
