import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { defineCommand } from './command'
import type { EntitiesArgs } from './entities'
import { copy, indexKey, selected, setKey } from './properties'

/**
 * Circuit settings: the `control_behavior` command and pure helpers that
 * build its values (docs/spec/05-editing.md § Inspector editing). Shapes
 * follow `runtime-api.json`'s `*BlueprintControlBehavior` concepts; new keys
 * go where the game writes them (checked against the corpus), existing keys
 * keep their place.
 */

export interface SetControlBehaviorArgs extends EntitiesArgs {
  /** `control_behavior` keys to set; `undefined` removes one. */
  values: Readonly<Record<string, JsonValue | undefined>>
  /**
   * Keys set only on entities that lack them, after `values`: the default
   * signals a switch or mode fills in, which must not replace an entity's own.
   */
  fill?: Readonly<Record<string, JsonValue>>
  /** Undo menu text. */
  label: string
}

/**
 * Sets keys of each selected entity's `control_behavior`, creating it when
 * needed and removing it when it ends up empty (the game omits it then).
 */
export const setControlBehavior = defineCommand<SetControlBehaviorArgs>({
  name: 'setControlBehavior',
  label: (args) => args.label,
  mergeKey: (args) =>
    `setControlBehavior:${indexKey(args)}:${[
      ...Object.keys(args.values),
      ...Object.keys(args.fill ?? {})
    ]
      .sort((a, b) => a.localeCompare(b))
      .join(',')}`,
  run(draft, args) {
    const fill = Object.entries(args.fill ?? {})
    const none = fill.length === 0 && Object.values(args.values).every((v) => v === undefined)
    for (const entity of selected(draft, args)) {
      const raw = entity as JsonObject
      const existing = raw['control_behavior']
      let cb: JsonObject
      if (isJsonObject(existing)) cb = existing
      else if (none) continue
      else cb = raw['control_behavior'] = {}
      for (const [key, value] of Object.entries(args.values)) setKey(cb, key, value)
      for (const [key, value] of fill) if (cb[key] === undefined) setKey(cb, key, value)
      if (Object.keys(cb).length === 0) delete raw['control_behavior']
    }
  }
})

/** A signal as the inspector edits it (`type` absent = item). */
export interface SignalValue {
  type?: string
  name: string
  quality?: string
}

/** A `SignalID` as the game writes it: no `type` for items, no `quality` for normal. */
export function signalId(signal: SignalValue): JsonObject {
  return {
    ...(signal.type && signal.type !== 'item' ? { type: signal.type } : {}),
    name: signal.name,
    ...(signal.quality && signal.quality !== 'normal' ? { quality: signal.quality } : {})
  }
}

/** The signal of a `SignalID` value, or undefined when absent or nameless. */
export function signalValue(v: JsonValue | undefined): SignalValue | undefined {
  if (!isJsonObject(v) || typeof v['name'] !== 'string' || v['name'] === '') return undefined
  return {
    ...(typeof v['type'] === 'string' ? { type: v['type'] } : {}),
    name: v['name'],
    ...(typeof v['quality'] === 'string' ? { quality: v['quality'] } : {})
  }
}

/**
 * A copy of `obj` with `key` set (or removed for `undefined`). An existing key
 * keeps its place; a new one goes before the first later key of `order`.
 */
export function withKey(
  obj: JsonObject | undefined,
  key: string,
  value: JsonValue | undefined,
  order: readonly string[]
): JsonObject {
  const source = obj ?? {}
  if (value === undefined) {
    const out = { ...source }
    delete out[key]
    return out
  }
  if (key in source) return { ...source, [key]: copy(value) }
  const rank = order.indexOf(key)
  const out: JsonObject = {}
  let placed = false
  for (const [k, v] of Object.entries(source)) {
    const r = order.indexOf(k)
    if (!placed && rank >= 0 && r > rank) {
      out[key] = copy(value)
      placed = true
    }
    out[k] = v
  }
  if (!placed) out[key] = copy(value)
  return out
}

/** Comparators as the game writes them (2.x exports the Unicode signs). */
export const COMPARATORS = ['<', '>', '=', '≥', '≤', '≠'] as const

const ASCII_COMPARATORS: Readonly<Record<string, string>> = { '>=': '≥', '<=': '≤', '!=': '≠' }

/** The comparator of a condition, in the game's Unicode form (default `<`). */
export function comparatorOf(cond: JsonValue | undefined): string {
  const c = isJsonObject(cond) ? cond['comparator'] : undefined
  if (typeof c !== 'string') return '<'
  return ASCII_COMPARATORS[c] ?? c
}

/** Key order of circuit and decider conditions (`first_signal`, then `constant`, `comparator`). */
const CONDITION_ORDER = [
  'first_signal',
  'first_signal_networks',
  'second_signal',
  'second_signal_networks',
  'constant',
  'comparator',
  'compare_type'
]

export interface ConditionPatch {
  /** `null` clears the signal. */
  first?: SignalValue | null
  /** A signal to compare with, or `null` to compare with the constant. */
  second?: SignalValue | null
  /** The constant (`undefined` removes it: 0). */
  constant?: number
  comparator?: string
  /** Decider conditions after the first: how they join the ones before. */
  compareType?: 'and' | 'or'
}

/**
 * A `CircuitCondition` (or decider condition) with `patch` applied. Setting a
 * second signal drops the constant (it has no effect then); going back to a
 * constant writes 0, as the game does.
 */
export function withCondition(cond: JsonValue | undefined, patch: ConditionPatch): JsonObject {
  let out: JsonObject = isJsonObject(cond) ? { ...cond } : {}
  const set = (key: string, value: JsonValue | undefined): void => {
    out = withKey(out, key, value, CONDITION_ORDER)
  }
  if (patch.first !== undefined)
    set('first_signal', patch.first ? signalId(patch.first) : undefined)
  if (patch.second) {
    set('second_signal', signalId(patch.second))
    set('constant', undefined)
  } else if (patch.second === null) {
    set('second_signal', undefined)
    set('second_signal_networks', undefined)
    if (!('constant' in out)) set('constant', 0)
  }
  if ('constant' in patch) set('constant', patch.constant)
  if (patch.comparator !== undefined) set('comparator', patch.comparator)
  if (patch.compareType !== undefined) set('compare_type', patch.compareType)
  return out
}

/** A list with item `i` replaced (or removed with `null`; `i` = length appends). */
export function withItem<T>(list: readonly T[], i: number, item: T | null): T[] {
  const out = list.slice()
  if (item === null) out.splice(i, 1)
  else out[i] = item
  return out
}

const objects = (v: JsonValue | undefined): JsonObject[] =>
  Array.isArray(v) ? v.filter(isJsonObject) : []

/** A decider combinator's `decider_conditions` value, with its three lists always present. */
export function deciderParameters(value: JsonValue | undefined): JsonObject & {
  conditions: JsonObject[]
  outputs: JsonObject[]
  else_outputs: JsonObject[]
} {
  const p = isJsonObject(value) ? value : {}
  return {
    ...p,
    conditions: objects(p['conditions']),
    outputs: objects(p['outputs']),
    else_outputs: objects(p['else_outputs'])
  }
}

/** A new decider condition: `< 0`; later ones are joined with `and`. */
export function newDeciderCondition(first: boolean): JsonObject {
  return first
    ? { constant: 0, comparator: '<' }
    : { constant: 0, comparator: '<', compare_type: 'and' }
}

const OUTPUT_ORDER = ['signal', 'copy_count_from_input', 'constant', 'networks']

export interface OutputPatch {
  signal?: SignalValue
  /** Output the input count (the default), or `constant`. */
  copyCount?: boolean
  /** The value when not copying (`undefined`: 1). */
  constant?: number
}

/** A `DeciderCombinatorOutput` with `patch` applied. */
export function withOutput(output: JsonValue | undefined, patch: OutputPatch): JsonObject {
  let out: JsonObject = isJsonObject(output) ? { ...output } : {}
  const set = (key: string, value: JsonValue | undefined): void => {
    out = withKey(out, key, value, OUTPUT_ORDER)
  }
  if (patch.signal) set('signal', signalId(patch.signal))
  if (patch.copyCount === true) {
    set('copy_count_from_input', undefined)
    set('constant', undefined)
  } else if (patch.copyCount === false) {
    set('copy_count_from_input', false)
  }
  if ('constant' in patch) set('constant', patch.constant)
  return out
}

/** Arithmetic operations as the game writes them. */
export const OPERATIONS = ['*', '/', '+', '-', '%', '^', '<<', '>>', 'AND', 'OR', 'XOR'] as const

const ARITHMETIC_ORDER = [
  'first_signal',
  'first_signal_networks',
  'first_constant',
  'second_signal',
  'second_signal_networks',
  'second_constant',
  'operation',
  'output_signal'
]

export interface OperandPatch {
  /** A signal, or `null` to use the constant. */
  signal?: SignalValue | null
  constant?: number
}

/** An arithmetic combinator's `arithmetic_conditions` with one operand changed. */
export function withOperand(
  params: JsonValue | undefined,
  side: 'first' | 'second',
  patch: OperandPatch
): JsonObject {
  let out: JsonObject = isJsonObject(params) ? { ...params } : {}
  const set = (key: string, value: JsonValue | undefined): void => {
    out = withKey(out, key, value, ARITHMETIC_ORDER)
  }
  if (patch.signal) {
    set(`${side}_signal`, signalId(patch.signal))
    set(`${side}_constant`, undefined)
  } else if (patch.signal === null) {
    set(`${side}_signal`, undefined)
    set(`${side}_signal_networks`, undefined)
    if (!(`${side}_constant` in out)) set(`${side}_constant`, 0)
  }
  if ('constant' in patch) set(`${side}_constant`, patch.constant)
  return out
}

/** An arithmetic combinator's `arithmetic_conditions` with `key` set. */
export function withArithmetic(
  params: JsonValue | undefined,
  key: 'operation' | 'output_signal',
  value: JsonValue | undefined
): JsonObject {
  return withKey(isJsonObject(params) ? params : {}, key, value, ARITHMETIC_ORDER)
}

/** The sections of a `LogisticSections` value (constant combinators, requester chests). */
export function sectionsOf(v: JsonValue | undefined): JsonObject[] {
  return isJsonObject(v) ? objects(v['sections']) : []
}

/** `LogisticSections` with its section list replaced; an empty list is omitted. */
export function withSections(
  v: JsonValue | undefined,
  sections: readonly JsonObject[]
): JsonObject {
  const base = isJsonObject(v) ? v : {}
  return withKey(base, 'sections', sections.length ? [...sections] : undefined, ['sections'])
}

const nextIndex = (list: readonly JsonObject[]): number =>
  Math.max(0, ...list.map((o) => (typeof o['index'] === 'number' ? o['index'] : 0))) + 1

/** A new, empty section after the last one. */
export function newSection(sections: readonly JsonObject[]): JsonObject {
  return { index: nextIndex(sections) }
}

const SECTION_ORDER = ['index', 'filters', 'group', 'multiplier', 'active']

/** A section switched on (the default, so the key is removed) or off. */
export function withSectionActive(section: JsonObject, active: boolean): JsonObject {
  return withKey(section, 'active', active ? undefined : false, SECTION_ORDER)
}

/**
 * A section with its `group` (logistic group name; empty removes it) or
 * `multiplier` (1 removes it) set.
 */
export function withSectionKey(
  section: JsonObject,
  key: 'group' | 'multiplier',
  value: string | number | undefined
): JsonObject {
  const none = value === '' || (key === 'multiplier' && value === 1)
  return withKey(section, key, none ? undefined : value, SECTION_ORDER)
}

export interface SectionFilterPatch {
  signal?: SignalValue
  count?: number
  /** Request maximum (`undefined` with the key present removes it: no maximum). */
  maxCount?: number
  /** Request source planet (space platform hubs). */
  importFrom?: string
}

/** What a new section filter gets besides its signal. */
export interface NewFilterDefaults {
  /** Default 1. */
  count?: number
  importFrom?: string
}

const FILTER_ORDER = [
  'index',
  'type',
  'name',
  'quality',
  'comparator',
  'count',
  'max_count',
  'minimum_delivery_count',
  'import_from',
  'request_from'
]

/**
 * A section with one filter changed (`i` = the filter's position; the list's
 * length adds one), or removed with `null`. New filters get the next free
 * `index` and are written as the game does:
 * `{ index, type, name, quality: 'normal', comparator: '=', count }`, plus
 * `import_from` when `defaults` names one (request filters).
 */
export function withSectionFilter(
  section: JsonObject,
  i: number,
  patch: SectionFilterPatch | null,
  defaults: NewFilterDefaults = {}
): JsonObject {
  const filters = objects(section['filters'])
  if (patch === null) {
    const rest = withItem(filters, i, null)
    return withKey(section, 'filters', rest.length ? rest : undefined, SECTION_ORDER)
  }
  let f: JsonObject = filters[i] ?? { index: nextIndex(filters) }
  const set = (key: string, value: JsonValue | undefined): void => {
    f = withKey(f, key, value, FILTER_ORDER)
  }
  if (patch.signal) {
    const id = signalId(patch.signal)
    set('type', id['type'])
    set('name', id['name'])
    set('quality', patch.signal.quality ?? 'normal')
    if (!('comparator' in f)) set('comparator', '=')
    if (!('count' in f)) set('count', defaults.count ?? 1)
    if (defaults.importFrom && !('import_from' in f)) set('import_from', defaults.importFrom)
  }
  if (patch.count !== undefined) set('count', patch.count)
  if ('maxCount' in patch) set('max_count', patch.maxCount)
  if (patch.importFrom !== undefined) set('import_from', patch.importFrom || undefined)
  return withKey(section, 'filters', withItem(filters, i, f), SECTION_ORDER)
}
