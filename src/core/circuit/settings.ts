/**
 * Reading circuit settings from blueprint JSON, shared by the circuit report
 * (docs/spec/06-analysis.md § 5) and the circuit simulator
 * (docs/spec/09-circuit-debugger.md). Blueprint data is untrusted: every
 * reader checks types and falls back to the game's defaults.
 */

/** A signal as blueprints write it (`type` absent = item). */
export interface CircuitSignal {
  type: string
  name: string
  quality?: string
}

export type CircuitColor = 'red' | 'green'

export type Settings = Readonly<Record<string, unknown>>

export const record = (v: unknown): Settings | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Settings) : undefined

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export const flag = (o: Settings, key: string, fallback = false): boolean =>
  typeof o[key] === 'boolean' ? o[key] : fallback

export const integer = (v: unknown, fallback: number): number =>
  typeof v === 'number' ? v : fallback

/** A `SignalID`, or undefined when absent or nameless. */
export function circuitSignal(v: unknown): CircuitSignal | undefined {
  const o = record(v)
  if (!o || typeof o['name'] !== 'string' || o['name'] === '') return undefined
  const type = typeof o['type'] === 'string' ? o['type'] : 'item'
  const quality = typeof o['quality'] === 'string' ? o['quality'] : undefined
  return { type, name: o['name'], ...(quality ? { quality } : {}) }
}

export const COMBINATOR_TYPES: ReadonlySet<string> = new Set([
  'decider-combinator',
  'arithmetic-combinator',
  'selector-combinator'
])

/** Combinators with input and output connectors, or the constant combinator. */
export const anyCombinator = (type: string | undefined): boolean =>
  type !== undefined && (COMBINATOR_TYPES.has(type) || type === 'constant-combinator')

/** Types whose contents are read by default (`read_contents` defaults to true). */
export const CONTENT_READERS: ReadonlySet<string> = new Set([
  'container',
  'logistic-container',
  'infinity-container',
  'proxy-container',
  'linked-container',
  'cargo-landing-pad',
  'space-platform-hub'
])

export type Wildcard = 'each' | 'everything' | 'anything'

const WILDCARD_NAMES: Readonly<Record<string, Wildcard>> = {
  'signal-each': 'each',
  'signal-everything': 'everything',
  'signal-anything': 'anything'
}

/** The wildcard a signal stands for, if it is one. */
export function wildcardOf(s: CircuitSignal | undefined): Wildcard | undefined {
  return s?.type === 'virtual' ? WILDCARD_NAMES[s.name] : undefined
}

/** A `CircuitNetworkSelection`: which wire colours are read (both by default). */
export interface NetworkSelection {
  red: boolean
  green: boolean
}

export function networkSelection(v: unknown): NetworkSelection {
  const o = record(v)
  return o
    ? { red: flag(o, 'red', true), green: flag(o, 'green', true) }
    : { red: true, green: true }
}

/**
 * Decider conditions grouped for evaluation: OR of AND groups. `compare_type`
 * joins a condition to the one before it and defaults to `or`, so AND binds
 * tighter than OR.
 */
export function conditionGroups<T>(conditions: readonly unknown[], map: (c: unknown) => T): T[][] {
  const groups: T[][] = []
  for (const [i, c] of conditions.entries()) {
    if (i === 0 || record(c)?.['compare_type'] !== 'and') groups.push([])
    groups.at(-1)!.push(map(c))
  }
  return groups
}

/** A condition that is active when one of its flags is set. */
export interface ConditionRule {
  flags: readonly string[]
  field: string
  text: string
}

export const LOGISTIC_CONDITION = 'enabled when the logistic network has'

export const CONDITIONS: readonly ConditionRule[] = [
  {
    flags: ['circuit_enabled', 'circuit_enable_disable', 'circuit_condition_enabled'],
    field: 'circuit_condition',
    text: 'enabled when'
  },
  { flags: ['circuit_close_signal'], field: 'circuit_condition', text: 'closes when' },
  { flags: ['circuit_open_gate'], field: 'circuit_condition', text: 'opens when' },
  {
    flags: ['connect_to_logistic_network'],
    field: 'logistic_condition',
    text: LOGISTIC_CONDITION
  },
  { flags: ['enable_harvesting_condition'], field: 'harvesting_condition', text: 'harvests when' },
  { flags: ['enable_planting_condition'], field: 'planting_condition', text: 'plants when' },
  {
    flags: ['set_ignore_unlisted_targets'],
    field: 'ignore_unlisted_targets_condition',
    text: 'ignores unlisted targets when'
  }
]

/** Settings that take values from the network. */
export interface SetRule {
  flag: string
  text: string
  signal?: string
}

export const SETS: readonly SetRule[] = [
  { flag: 'set_recipe', text: 'sets its recipe from signals' },
  { flag: 'set_requests', text: 'sets requests from signals' },
  { flag: 'circuit_set_filters', text: 'sets filters from signals' },
  { flag: 'set_filter', text: 'sets its filter from signals' },
  { flag: 'set_research', text: 'sets research from signals' },
  { flag: 'set_priority_list', text: 'sets target priorities from signals' },
  {
    flag: 'circuit_set_stack_size',
    text: 'sets hand size from',
    signal: 'stack_control_input_signal'
  },
  { flag: 'set_trains_limit', text: 'sets the train limit from', signal: 'trains_limit_signal' },
  { flag: 'set_priority', text: 'sets priority from', signal: 'priority_signal' },
  { flag: 'use_colors', text: 'sets its colour from signals' }
]

/** Readings an entity sends: a label, or named signal fields. */
export interface ReadRule {
  flag: string
  label: string
  signals?: readonly string[]
}

export const READS: readonly ReadRule[] = [
  { flag: 'read_contents', label: 'contents' },
  { flag: 'circuit_read_contents', label: 'contents' },
  { flag: 'circuit_read_resources', label: 'resources' },
  { flag: 'read_fuel', label: 'fuel' },
  { flag: 'read_ingredients', label: 'ingredients' },
  { flag: 'read_ammo', label: 'ammo' },
  { flag: 'read_from_train', label: 'train contents' },
  { flag: 'circuit_read_transfers', label: 'transfers' },
  { flag: 'read_research_cost', label: 'research cost' },
  { flag: 'read_items_mode', label: 'logistic network contents' },
  { flag: 'read_recipe_finished', label: 'recipe finished', signals: ['recipe_finished_signal'] },
  { flag: 'read_working', label: 'working', signals: ['working_signal'] },
  { flag: 'read_temperature', label: 'temperature', signals: ['temperature_signal'] },
  { flag: 'read_charge', label: 'charge', signals: ['output_signal'] },
  { flag: 'circuit_read_sensor', label: 'nearby units', signals: ['output_signal'] },
  { flag: 'read_stopped_train', label: 'stopped train', signals: ['train_stopped_signal'] },
  { flag: 'read_trains_count', label: 'trains on the way', signals: ['trains_count_signal'] },
  { flag: 'read_empty_slots', label: 'empty slots', signals: ['empty_slots_signal'] },
  { flag: 'read_launched', label: 'launched rockets', signals: ['launched_signal'] },
  { flag: 'read_damage_taken', label: 'damage taken', signals: ['damage_taken_signal'] },
  { flag: 'read_speed', label: 'speed', signals: ['speed_signal'] },
  {
    flag: 'read_technology_level',
    label: 'technology level',
    signals: ['technology_level_signal']
  },
  {
    flag: 'circuit_read_signal',
    label: 'signal state',
    signals: [
      'red_output_signal',
      'orange_output_signal',
      'green_output_signal',
      'blue_output_signal'
    ]
  },
  {
    flag: 'read_robot_stats',
    label: 'robot counts',
    signals: [
      'available_logistic_output_signal',
      'total_logistic_output_signal',
      'available_construction_output_signal',
      'total_construction_output_signal',
      'roboport_count_output_signal'
    ]
  }
]

/** Whether a read flag is on; contents default to on for containers, charge for accumulators. */
export function readOn(cb: Settings, rule: ReadRule, type: string | undefined): boolean {
  const v = cb[rule.flag]
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 // roboport read_items_mode
  if (rule.flag === 'read_contents') return type !== undefined && CONTENT_READERS.has(type)
  return rule.flag === 'read_charge' && type === 'accumulator'
}

/** A constant combinator section filter that sends a signal. */
export interface SectionFilter {
  signal: CircuitSignal
  count: number
  /** The section's `multiplier` (default 1). */
  multiplier: number
}

/** Filters of the active sections (a section's `active` defaults to true); none while switched off. */
export function constantFilters(cb: Settings): SectionFilter[] {
  if (!flag(cb, 'is_on', true)) return []
  const out: SectionFilter[] = []
  for (const s of list(record(cb['sections'])?.['sections'])) {
    const section = record(s)
    if (!section || !flag(section, 'active', true)) continue
    const multiplier = integer(section['multiplier'], 1)
    for (const f of list(section['filters'])) {
      const signal = circuitSignal(f)
      if (signal) out.push({ signal, count: integer(record(f)?.['count'], 0), multiplier })
    }
  }
  return out
}
