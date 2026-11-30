import {
  circuitSignal,
  CONDITIONS,
  flag,
  integer,
  list,
  record,
  wildcardOf,
  type Settings
} from '../circuit/settings'
import type { PrototypeDb } from '../prototypes'
import { conditionHolds, type CombinatorInput, type DeciderCondition } from './combinators'
import { comparatorOf, toInt32 } from './int32'
import { VecBuilder, type SignalTable } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * The circuit side of entities other than combinators
 * (docs/spec/09-circuit-debugger.md § Entities with conditions and
 * settings): conditions and set-from-signal settings evaluated each tick
 * into a state. The state never changes the world: an enabled inserter
 * moves nothing. Readings (what entities output) come with step 2b.
 */

/** A lamp colour from its components, 0–255 each. */
export interface Rgb {
  r: number
  g: number
  b: number
}

export type SplitterSide = 'left' | 'right' | 'none'

/** What an entity's circuit settings decide this tick. A field is present only when a setting controls it. */
export interface EntityState {
  /** The circuit condition (enable/disable). */
  enabled?: boolean
  /** The logistic network condition. Scenarios supply the network's contents (step 2b); until then it is empty. */
  logistic?: boolean
  /** Lamp: lit. */
  on?: boolean
  /** Lamp colour from a colour signal (colour mapping mode): the signal id. */
  colorSignal?: number
  /** Lamp colour from components or packed RGB. */
  color?: Rgb
  /** Power switch: connected; rail signal: closed by the circuit. */
  closed?: boolean
  /** Wall: opens the adjacent gate. */
  gateOpen?: boolean
  /** Filters set from signals (inserters, loaders, asteroid collectors), signal ids. */
  filters?: number[]
  /** A single filter set from signals (pump, splitter), a signal id. */
  filter?: number
  /** Inserter hand size from a signal. */
  stackSize?: number
  /** Assembler recipe set from signals, a signal id. */
  recipe?: number
  /** Display panel: the index of the message shown. */
  message?: number
  /** Programmable speaker: playing its alert or note. */
  playing?: boolean
  /** Programmable speaker: the pitch from the signal value. */
  pitch?: number
  inputPriority?: SplitterSide
  outputPriority?: SplitterSide
  /** Agricultural tower conditions. */
  harvest?: boolean
  plant?: boolean
  /** Turret: ignores targets not in its priority list. */
  ignoreUnlisted?: boolean
  /** Turret target priorities from signals, signal ids. */
  priorities?: number[]
}

export type EntityStateKind = keyof EntityState

type LampMode = 'mapping' | 'components' | 'packed'

export interface EntityLogic {
  kind: 'entity'
  type: string
  enable?: DeciderCondition
  logistic?: DeciderCondition
  lamp?: {
    colors: boolean
    mode: LampMode
    red?: number
    green?: number
    blue?: number
    rgb?: number
    /** Colour signal ids in priority order (mapping mode). */
    palette: readonly number[]
  }
  /** Power switch: its saved `switch_state` when no condition controls it. */
  switchState?: boolean
  close?: DeciderCondition
  openGate?: DeciderCondition
  setFilters?: 'item' | 'fluid'
  setFilter?: 'item' | 'fluid'
  stackSize?: number
  setRecipe?: (id: number) => boolean
  messages?: DeciderCondition[]
  speaker?: { condition: DeciderCondition; pitch: boolean }
  splitterInput?: [DeciderCondition, DeciderCondition]
  splitterOutput?: [DeciderCondition, DeciderCondition]
  harvest?: DeciderCondition
  plant?: DeciderCondition
  ignoreUnlisted?: DeciderCondition
  priorityList?: boolean
}

const BOTH = { red: true, green: true }

/**
 * A `CircuitCondition`: comparator `<` and constant 0 by default. The
 * networks are the entity's (`input_networks`, applied by the graph), so the
 * condition reads both of the connectors it is given. Each is not allowed
 * here and is false. Without a first signal the condition is false (verify).
 */
export function entityCondition(v: unknown, signals: SignalTable): DeciderCondition {
  const c = record(v) ?? {}
  const comparator = comparatorOf(c['comparator']) ?? '<'
  const first = circuitSignal(c['first_signal'])
  const second = circuitSignal(c['second_signal'])
  const right =
    second && !wildcardOf(second)
      ? { kind: 'signal' as const, id: signals.intern(second), nets: BOTH }
      : { kind: 'constant' as const, value: toInt32(integer(c['constant'], 0)) }
  if (!first) return { left: { kind: 'none' }, comparator, right }
  const wildcard = wildcardOf(first)
  const left = wildcard
    ? { kind: wildcard, nets: BOTH }
    : { kind: 'signal' as const, id: signals.intern(first), nets: BOTH }
  return { left, comparator, right }
}

/** The lamp's colour signals, in the order the colour mapping mode prefers them (verify). */
const LAMP_COLORS = [
  'signal-red',
  'signal-green',
  'signal-blue',
  'signal-yellow',
  'signal-pink',
  'signal-cyan',
  'signal-white',
  'signal-grey',
  'signal-black'
]

const LAMP_MODES: readonly LampMode[] = ['mapping', 'components', 'packed']

const TURRET_TYPES: ReadonlySet<string> = new Set([
  'turret',
  'ammo-turret',
  'electric-turret',
  'fluid-turret',
  'artillery-turret'
])

export interface EntityParseContext {
  signals: SignalTable
  db: PrototypeDb | null
}

type Builder = (logic: EntityLogic, cb: Settings, ctx: EntityParseContext, entity: Settings) => void

const signalId = (cb: Settings, key: string, ctx: EntityParseContext): number | undefined => {
  const s = circuitSignal(cb[key])
  return s && !wildcardOf(s) ? ctx.signals.intern(s) : undefined
}

const condition = (cb: Settings, key: string, ctx: EntityParseContext): DeciderCondition =>
  entityCondition(cb[key], ctx.signals)

function lamp(logic: EntityLogic, cb: Settings, ctx: EntityParseContext): void {
  const mode = LAMP_MODES[integer(cb['color_mode'], 0)] ?? 'mapping'
  logic.lamp = {
    colors: flag(cb, 'use_colors'),
    mode,
    red: signalId(cb, 'red_signal', ctx),
    green: signalId(cb, 'green_signal', ctx),
    blue: signalId(cb, 'blue_signal', ctx),
    rgb: signalId(cb, 'rgb_signal', ctx),
    palette: LAMP_COLORS.map((name) => ctx.signals.intern({ type: 'virtual', name }))
  }
}

/** Per prototype type: the settings beyond the shared conditions. */
const BUILDERS: Readonly<Record<string, Builder>> = {
  lamp,
  'power-switch': (logic, _cb, _ctx, entity) => {
    logic.switchState = entity['switch_state'] === true
  },
  inserter: (logic, cb, ctx) => {
    if (flag(cb, 'circuit_set_filters')) logic.setFilters = 'item'
    if (flag(cb, 'circuit_set_stack_size'))
      logic.stackSize = signalId(cb, 'stack_control_input_signal', ctx)
  },
  loader: (logic, cb) => {
    if (flag(cb, 'circuit_set_filters')) logic.setFilters = 'item'
  },
  'loader-1x1': (logic, cb) => {
    if (flag(cb, 'circuit_set_filters')) logic.setFilters = 'item'
  },
  'asteroid-collector': (logic, cb) => {
    if (flag(cb, 'circuit_set_filters')) logic.setFilters = 'item'
  },
  pump: (logic, cb) => {
    if (flag(cb, 'set_filter')) logic.setFilter = 'fluid'
  },
  splitter: (logic, cb, ctx) => {
    if (flag(cb, 'set_filter')) logic.setFilter = 'item'
    if (flag(cb, 'set_input_side'))
      logic.splitterInput = [
        condition(cb, 'input_left_condition', ctx),
        condition(cb, 'input_right_condition', ctx)
      ]
    if (flag(cb, 'set_output_side'))
      logic.splitterOutput = [
        condition(cb, 'output_left_condition', ctx),
        condition(cb, 'output_right_condition', ctx)
      ]
  },
  'assembling-machine': (logic, cb, ctx) => {
    if (!flag(cb, 'set_recipe')) return
    const db = ctx.db
    logic.setRecipe = (id) => {
      const s = ctx.signals.signal(id)
      if (db) return db.recipes[s.name] !== undefined
      return s.type === 'item' || s.type === 'fluid' || s.type === 'recipe'
    }
  },
  'rail-signal': (logic, cb, ctx) => {
    if (flag(cb, 'circuit_close_signal')) logic.close = condition(cb, 'circuit_condition', ctx)
  },
  'rail-chain-signal': (logic, cb, ctx) => {
    if (flag(cb, 'circuit_close_signal')) logic.close = condition(cb, 'circuit_condition', ctx)
  },
  wall: (logic, cb, ctx) => {
    if (flag(cb, 'circuit_open_gate')) logic.openGate = condition(cb, 'circuit_condition', ctx)
  },
  'display-panel': (logic, cb, ctx) => {
    logic.messages = list(cb['parameters']).map((p) =>
      entityCondition(record(p)?.['condition'], ctx.signals)
    )
  },
  'programmable-speaker': (logic, cb, ctx) => {
    const params = record(cb['circuit_parameters']) ?? {}
    logic.speaker = {
      condition: condition(cb, 'circuit_condition', ctx),
      pitch: flag(params, 'signal_value_is_pitch')
    }
  },
  'agricultural-tower': (logic, cb, ctx) => {
    if (flag(cb, 'enable_harvesting_condition'))
      logic.harvest = condition(cb, 'harvesting_condition', ctx)
    if (flag(cb, 'enable_planting_condition'))
      logic.plant = condition(cb, 'planting_condition', ctx)
  }
}

function turret(logic: EntityLogic, cb: Settings, ctx: EntityParseContext): void {
  if (flag(cb, 'set_ignore_unlisted_targets'))
    logic.ignoreUnlisted = condition(cb, 'ignore_unlisted_targets_condition', ctx)
  if (flag(cb, 'set_priority_list')) logic.priorityList = true
}

/** The circuit enable condition (`circuit_enabled` and its older names). */
const ENABLE = CONDITIONS.find(
  (r) => r.field === 'circuit_condition' && r.flags.includes('circuit_enabled')
)!

/** Settings the simulator models; an entity with none of them has no circuit state. */
const CONTROLS: readonly (keyof EntityLogic)[] = [
  'enable',
  'logistic',
  'lamp',
  'switchState',
  'close',
  'openGate',
  'setFilters',
  'setFilter',
  'stackSize',
  'setRecipe',
  'messages',
  'speaker',
  'splitterInput',
  'splitterOutput',
  'harvest',
  'plant',
  'ignoreUnlisted',
  'priorityList'
]

/**
 * The circuit logic of an entity that is not a combinator, or undefined when
 * none of its settings use the circuit network. The circuit and logistic
 * enable conditions come from the shared table (06 § 5).
 */
export function parseEntity(
  type: string,
  entity: Settings,
  ctx: EntityParseContext
): EntityLogic | undefined {
  const cb = record(entity['control_behavior']) ?? {}
  const logic: EntityLogic = { kind: 'entity', type }
  if (ENABLE.flags.some((f) => flag(cb, f))) logic.enable = condition(cb, ENABLE.field, ctx)
  if (flag(cb, 'connect_to_logistic_network'))
    logic.logistic = condition(cb, 'logistic_condition', ctx)
  BUILDERS[type]?.(logic, cb, ctx, entity)
  if (TURRET_TYPES.has(type)) turret(logic, cb, ctx)
  return CONTROLS.some((k) => logic[k] !== undefined) ? logic : undefined
}

const holds = (c: DeciderCondition, input: CombinatorInput): boolean =>
  conditionHolds(c, input, undefined)

const EMPTY_INPUT: CombinatorInput = { red: EMPTY_VEC, green: EMPTY_VEC }

/** Both networks summed. */
const total = (input: CombinatorInput): SignalVec =>
  new VecBuilder().addVec(input.red).addVec(input.green).build()

/** Signal ids of one type with a non-zero value, in id order (verify the game's order). */
function signalsOfType(vec: SignalVec, type: string, signals: SignalTable): number[] {
  return [...vec.keys()].filter((id) => signals.signal(id).type === type).sort((a, b) => a - b)
}

/** The highest positive value among the accepted signals, ties by id (verify). */
function highest(vec: SignalVec, accept: (id: number) => boolean): number | undefined {
  let best: number | undefined
  for (const [id, value] of vec) {
    if (value <= 0 || !accept(id)) continue
    const known = best === undefined ? undefined : vec.get(best)!
    if (known === undefined || value > known || (value === known && id < best!)) best = id
  }
  return best
}

/** Left when its condition holds, else right when its condition holds, else none (verify). */
function side(pair: [DeciderCondition, DeciderCondition], input: CombinatorInput): SplitterSide {
  if (holds(pair[0], input)) return 'left'
  return holds(pair[1], input) ? 'right' : 'none'
}

const byte = (v: number): number => Math.min(255, Math.max(0, v))

function lampState(logic: EntityLogic, state: EntityState, sum: SignalVec): void {
  const l = logic.lamp!
  // A lamp is lit unless a condition switches it off.
  state.on = (state.enabled ?? true) && (state.logistic ?? true)
  if (!l.colors) return
  const value = (id: number | undefined): number => (id === undefined ? 0 : (sum.get(id) ?? 0))
  if (l.mode === 'components')
    state.color = { r: byte(value(l.red)), g: byte(value(l.green)), b: byte(value(l.blue)) }
  else if (l.mode === 'packed') {
    const v = value(l.rgb)
    state.color = { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 }
  } else {
    const id = l.palette.find((c) => (sum.get(c) ?? 0) > 0)
    if (id !== undefined) state.colorSignal = id
  }
}

/** Signal-driven settings: filters, hand size, recipe, priorities. */
function setState(
  logic: EntityLogic,
  state: EntityState,
  sum: SignalVec,
  signals: SignalTable
): void {
  if (logic.setFilters)
    state.filters = signalsOfType(sum, logic.setFilters, signals).filter((id) => sum.get(id)! > 0)
  if (logic.setFilter) {
    const first = signalsOfType(sum, logic.setFilter, signals).find((id) => sum.get(id)! > 0)
    if (first !== undefined) state.filter = first
  }
  if (logic.stackSize !== undefined) state.stackSize = sum.get(logic.stackSize) ?? 0
  if (logic.setRecipe) {
    const recipe = highest(sum, logic.setRecipe)
    if (recipe !== undefined) state.recipe = recipe
  }
  if (logic.priorityList) {
    state.priorities = signalsOfType(sum, 'entity', signals)
      .filter((id) => sum.get(id)! > 0)
      .sort((a, b) => sum.get(b)! - sum.get(a)! || a - b)
  }
}

function conditionState(logic: EntityLogic, input: CombinatorInput, state: EntityState): void {
  if (logic.enable) state.enabled = holds(logic.enable, input)
  if (logic.logistic) state.logistic = holds(logic.logistic, EMPTY_INPUT)
  if (logic.switchState !== undefined)
    state.closed =
      logic.enable || logic.logistic
        ? (state.enabled ?? true) && (state.logistic ?? true)
        : logic.switchState
  if (logic.close) state.closed = holds(logic.close, input)
  if (logic.openGate) state.gateOpen = holds(logic.openGate, input)
  if (logic.harvest) state.harvest = holds(logic.harvest, input)
  if (logic.plant) state.plant = holds(logic.plant, input)
  if (logic.ignoreUnlisted) state.ignoreUnlisted = holds(logic.ignoreUnlisted, input)
  if (logic.splitterInput) state.inputPriority = side(logic.splitterInput, input)
  if (logic.splitterOutput) state.outputPriority = side(logic.splitterOutput, input)
}

/** Display panels show the first message whose condition holds (verify); speakers play while theirs holds. */
function displayState(
  logic: EntityLogic,
  input: CombinatorInput,
  state: EntityState,
  sum: SignalVec
): void {
  if (logic.messages) {
    const index = logic.messages.findIndex((c) => holds(c, input))
    if (index >= 0) state.message = index
  }
  if (logic.speaker) {
    state.playing = holds(logic.speaker.condition, input)
    const left = logic.speaker.condition.left
    // (verify) With "signal value is pitch", the pitch is the condition's first signal value.
    if (logic.speaker.pitch && left.kind === 'signal') state.pitch = sum.get(left.id) ?? 0
  }
}

/** An entity's state from the networks on its input connectors. */
export function evaluateEntity(
  logic: EntityLogic,
  input: CombinatorInput,
  signals: SignalTable
): EntityState {
  const state: EntityState = {}
  const sum = total(input)
  conditionState(logic, input, state)
  if (logic.lamp) lampState(logic, state, sum)
  setState(logic, state, sum, signals)
  displayState(logic, input, state, sum)
  return state
}

/** Whether two states are the same (states are small, flat objects). */
export function stateEqual(a: EntityState | undefined, b: EntityState | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return JSON.stringify(a) === JSON.stringify(b)
}
