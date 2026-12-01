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
import {
  addReading,
  parseReadings,
  type ReadingDef,
  type ReadingKind,
  type SourceValue
} from './readings'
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
  /** Train stop: the train limit set from a signal. */
  trainLimit?: number
  /** Train stop: the priority set from a signal, 0–255. */
  stopPriority?: number
}

export type EntityStateKind = keyof EntityState

type LampMode = 'mapping' | 'components' | 'packed'

export interface EntityLogic {
  kind: 'entity'
  type: string
  /** What the entity outputs (§ Readings). */
  readings: ReadingDef[]
  /** The recipe saved on the entity (`recipe`), for computed ingredient readings. */
  recipe?: string
  /** A recipe's ingredients as signal values, with game data. */
  ingredients?: (recipe: string) => SignalVec | undefined
  /** Rail signal: the signals its state is read on. */
  signalState?: { red?: number; green?: number }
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
  /** Signal order in the game's menus (filters, recipe). */
  menu?: (a: number, b: number) => number
  messages?: DeciderCondition[]
  speaker?: { condition: DeciderCondition; pitch: boolean }
  splitterInput?: [DeciderCondition, DeciderCondition]
  splitterOutput?: [DeciderCondition, DeciderCondition]
  harvest?: DeciderCondition
  plant?: DeciderCondition
  ignoreUnlisted?: DeciderCondition
  priorityList?: boolean
  /** Train stop: the signal its train limit is set from. */
  trainLimit?: number
  /** Train stop: the signal its priority is set from. */
  stopPriority?: number
  /** Train stop: passes its input signals to the stopped train (§ Trains). */
  sendToTrain?: boolean
}

const BOTH = { red: true, green: true }

/**
 * A `CircuitCondition`: comparator `<` and constant 0 by default. The
 * networks are the entity's (`input_networks`, applied by the graph), so the
 * condition reads both of the connectors it is given. Each is not allowed
 * here and is false. Without a first signal the condition is false (checked in game).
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

/** The lamp's colour signals, in the order the colour mapping mode prefers them (red before blue checked in game). */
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

const compareText = (a: string, b: string): number => {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/** Sorts last among known signals. */
const UNKNOWN_RANK = ['\uffff']

/**
 * A comparator for signal ids in the game's menu order: item group, then
 * subgroup, then the prototype's `order`, then its name (as the game sorts,
 * 03 § palette). Recipe signals use the item of the same name (verify for
 * recipes whose menu place differs). Without game data, or for signals the
 * data does not know, signal-id order.
 */
function menuOrder(ctx: EntityParseContext): (a: number, b: number) => number {
  const db = ctx.db
  if (!db) return (a, b) => a - b
  const ranks = new Map<number, readonly string[]>()
  const rank = (id: number): readonly string[] => {
    const known = ranks.get(id)
    if (known) return known
    const s = ctx.signals.signal(id)
    const proto =
      s.type === 'fluid' || s.type === 'virtual' ? db.signals?.[s.type][s.name] : db.items[s.name]
    const subgroup = proto?.subgroup === undefined ? undefined : db.itemSubgroups[proto.subgroup]
    const group = subgroup === undefined ? undefined : db.itemGroups[subgroup.group]
    const key =
      proto && subgroup && group
        ? [group.order, subgroup.group, subgroup.order, proto.subgroup!, proto.order ?? '', s.name]
        : UNKNOWN_RANK
    ranks.set(id, key)
    return key
  }
  return (a, b) => {
    const ka = rank(a)
    const kb = rank(b)
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const c = compareText(ka[i] ?? '', kb[i] ?? '')
      if (c !== 0) return c
    }
    return a - b
  }
}

/** Per prototype type: the settings beyond the shared conditions. */
const BUILDERS: Readonly<Record<string, Builder>> = {
  lamp,
  'power-switch': (logic, _cb, _ctx, entity) => {
    logic.switchState = entity['switch_state'] === true
  },
  inserter: (logic, cb, ctx) => {
    if (flag(cb, 'circuit_set_filters')) {
      logic.setFilters = 'item'
      logic.menu = menuOrder(ctx)
    }
    if (flag(cb, 'circuit_set_stack_size'))
      logic.stackSize = signalId(cb, 'stack_control_input_signal', ctx)
  },
  loader: (logic, cb, ctx) => {
    if (!flag(cb, 'circuit_set_filters')) return
    logic.setFilters = 'item'
    logic.menu = menuOrder(ctx)
  },
  'loader-1x1': (logic, cb, ctx) => {
    if (!flag(cb, 'circuit_set_filters')) return
    logic.setFilters = 'item'
    logic.menu = menuOrder(ctx)
  },
  'asteroid-collector': (logic, cb, ctx) => {
    if (!flag(cb, 'circuit_set_filters')) return
    logic.setFilters = 'item'
    logic.menu = menuOrder(ctx)
  },
  pump: (logic, cb, ctx) => {
    if (!flag(cb, 'set_filter')) return
    logic.setFilter = 'fluid'
    logic.menu = menuOrder(ctx)
  },
  splitter: (logic, cb, ctx) => {
    if (flag(cb, 'set_filter')) {
      logic.setFilter = 'item'
      logic.menu = menuOrder(ctx)
    }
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
    logic.menu = menuOrder(ctx)
  },
  'rail-signal': railSignal,
  'rail-chain-signal': railSignal,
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
  'train-stop': (logic, cb, ctx) => {
    // The game's signals when the blueprint leaves them out.
    const pick = (key: string, fallback: string): number =>
      signalId(cb, key, ctx) ?? ctx.signals.intern({ type: 'virtual', name: fallback })
    if (flag(cb, 'set_trains_limit')) logic.trainLimit = pick('trains_limit_signal', 'signal-L')
    if (flag(cb, 'set_priority')) logic.stopPriority = pick('priority_signal', 'signal-P')
    if (flag(cb, 'send_to_train')) logic.sendToTrain = true
  },
  'agricultural-tower': (logic, cb, ctx) => {
    if (flag(cb, 'enable_harvesting_condition'))
      logic.harvest = condition(cb, 'harvesting_condition', ctx)
    if (flag(cb, 'enable_planting_condition'))
      logic.plant = condition(cb, 'planting_condition', ctx)
  }
}

function railSignal(logic: EntityLogic, cb: Settings, ctx: EntityParseContext): void {
  if (flag(cb, 'circuit_close_signal')) logic.close = condition(cb, 'circuit_condition', ctx)
  if (!flag(cb, 'circuit_read_signal')) return
  // (verify) The game's signals when the blueprint leaves them out.
  const pick = (key: string, fallback: string): number =>
    signalId(cb, key, ctx) ?? ctx.signals.intern({ type: 'virtual', name: fallback })
  logic.signalState = {
    red: pick('red_output_signal', 'signal-red'),
    green: pick('green_output_signal', 'signal-green')
  }
}

/** With game data: a recipe's ingredients as signal values. */
function ingredientsLookup(ctx: EntityParseContext): EntityLogic['ingredients'] {
  const db = ctx.db
  if (!db) return undefined
  return (name) => {
    const recipe = db.recipes[name]
    if (!recipe) return undefined
    const out = new VecBuilder()
    for (const i of recipe.ingredients)
      out.add(ctx.signals.intern({ type: i.type, name: i.name }), Math.round(i.amount))
    return out.build()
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
  'priorityList',
  'trainLimit',
  'stopPriority',
  'sendToTrain'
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
  const logic: EntityLogic = {
    kind: 'entity',
    type,
    readings: parseReadings(type, cb, ctx.signals)
  }
  if (typeof entity['recipe'] === 'string') logic.recipe = entity['recipe']
  if (logic.readings.some((r) => r.kind === 'ingredients'))
    logic.ingredients = ingredientsLookup(ctx)
  if (ENABLE.flags.some((f) => flag(cb, f))) logic.enable = condition(cb, ENABLE.field, ctx)
  if (flag(cb, 'connect_to_logistic_network'))
    logic.logistic = condition(cb, 'logistic_condition', ctx)
  BUILDERS[type]?.(logic, cb, ctx, entity)
  if (TURRET_TYPES.has(type)) turret(logic, cb, ctx)
  const controls = CONTROLS.some((k) => logic[k] !== undefined)
  return controls || logic.readings.length > 0 ? logic : undefined
}

/** Whether an entity uses the networks on its input connectors (an entity that only outputs readings does not). */
export function readsCircuit(logic: EntityLogic): boolean {
  return CONTROLS.some((k) => k !== 'logistic' && logic[k] !== undefined)
}

const holds = (c: DeciderCondition, input: CombinatorInput): boolean =>
  conditionHolds(c, input, undefined)

const EMPTY_INPUT: CombinatorInput = { red: EMPTY_VEC, green: EMPTY_VEC }

/** Both networks summed. */
const total = (input: CombinatorInput): SignalVec =>
  new VecBuilder().addVec(input.red).addVec(input.green).build()

/** Signal ids with a positive value that pass `accept`, in the given order. */
function positive(
  vec: SignalVec,
  accept: (id: number) => boolean,
  order: (a: number, b: number) => number
): number[] {
  return [...vec.keys()].filter((id) => vec.get(id)! > 0 && accept(id)).sort(order)
}

const ofType =
  (type: string, signals: SignalTable) =>
  (id: number): boolean =>
    signals.signal(id).type === type

const idOrder = (a: number, b: number): number => a - b

/**
 * A splitter side (checked in game): the side whose condition became true
 * first keeps priority while its condition holds; when both become true in
 * the same tick, neither side has it.
 */
function side(
  pair: [DeciderCondition, DeciderCondition],
  input: CombinatorInput,
  prev: SplitterSide | undefined
): SplitterSide {
  const left = holds(pair[0], input)
  const right = holds(pair[1], input)
  if (prev === 'left' && left) return 'left'
  if (prev === 'right' && right) return 'right'
  if (left === right) return 'none'
  return left ? 'left' : 'right'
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
  const menu = logic.menu ?? idOrder
  if (logic.setFilters) state.filters = positive(sum, ofType(logic.setFilters, signals), menu)
  if (logic.setFilter) {
    const first = positive(sum, ofType(logic.setFilter, signals), menu)[0]
    if (first !== undefined) state.filter = first
  }
  if (logic.stackSize !== undefined) state.stackSize = sum.get(logic.stackSize) ?? 0
  if (logic.setRecipe) {
    const recipe = positive(sum, logic.setRecipe, menu)[0]
    if (recipe !== undefined) state.recipe = recipe
  }
  if (logic.trainLimit !== undefined) state.trainLimit = Math.max(0, sum.get(logic.trainLimit) ?? 0)
  if (logic.stopPriority !== undefined)
    state.stopPriority = Math.min(255, Math.max(0, sum.get(logic.stopPriority) ?? 0))
  if (logic.priorityList) {
    state.priorities = positive(sum, ofType('entity', signals), idOrder).sort(
      (a, b) => sum.get(b)! - sum.get(a)! || a - b
    )
  }
}

/** What the scenario's sources say for an entity this tick, by reading. */
export type EntitySources = ReadonlyMap<ReadingKind, SourceValue>

const NO_SOURCES: EntitySources = new Map()

function conditionState(
  logic: EntityLogic,
  input: CombinatorInput,
  state: EntityState,
  prev: EntityState | undefined,
  sources: EntitySources
): void {
  if (logic.enable) state.enabled = holds(logic.enable, input)
  if (logic.logistic) {
    const network = sources.get('logistic-condition')?.now
    state.logistic = holds(
      logic.logistic,
      network ? { red: network, green: EMPTY_VEC } : EMPTY_INPUT
    )
  }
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
  if (logic.splitterInput)
    state.inputPriority = side(logic.splitterInput, input, prev?.inputPriority)
  if (logic.splitterOutput)
    state.outputPriority = side(logic.splitterOutput, input, prev?.outputPriority)
}

/** Display panels show the first message whose condition holds (checked in game); speakers play while theirs holds. */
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

/**
 * An entity's state from the networks on its input connectors, its state of
 * the last tick, and the logistic network's contents when a source gives them.
 */
export function evaluateEntity(
  logic: EntityLogic,
  input: CombinatorInput,
  signals: SignalTable,
  prev?: EntityState,
  sources: EntitySources = NO_SOURCES
): EntityState {
  const state: EntityState = {}
  const sum = total(input)
  conditionState(logic, input, state, prev, sources)
  if (logic.lamp) lampState(logic, state, sum)
  setState(logic, state, sum, signals)
  displayState(logic, input, state, sum)
  return state
}

/** A reading computed from settings and state, when no source gives it. */
function computed(
  def: ReadingDef,
  logic: EntityLogic,
  state: EntityState,
  signals: SignalTable
): SignalVec | undefined {
  if (def.kind === 'signal-state' && logic.signalState) {
    // (verify) A rail signal the circuit closes reads red; otherwise green (no trains are simulated).
    const id = state.closed ? logic.signalState.red : logic.signalState.green
    return id === undefined ? undefined : new Map([[id, 1]])
  }
  if (def.kind === 'ingredients' && logic.ingredients) {
    const recipe = state.recipe === undefined ? logic.recipe : signals.signal(state.recipe).name
    return recipe === undefined ? undefined : logic.ingredients(recipe)
  }
  return undefined
}

/** What an entity outputs this tick: its readings, from sources or computed. */
export function entityOutput(
  logic: EntityLogic,
  state: EntityState,
  signals: SignalTable,
  sources: EntitySources = NO_SOURCES
): SignalVec {
  if (logic.readings.length === 0) return EMPTY_VEC
  const out = new VecBuilder()
  for (const def of logic.readings) {
    const source = sources.get(def.kind)
    if (source) addReading(def, source, out)
    else {
      const value = computed(def, logic, state, signals)
      if (value) out.addVec(value)
    }
  }
  return out.build()
}

function fieldEqual(x: unknown, y: unknown): boolean {
  if (x === y) return true
  if (Array.isArray(x) && Array.isArray(y))
    return x.length === y.length && x.every((v, i) => v === y[i])
  if (typeof x === 'object' && typeof y === 'object' && x && y) {
    const a = x as Rgb
    const b = y as Rgb
    return a.r === b.r && a.g === b.g && a.b === b.b
  }
  return false
}

/** Whether two states are the same (small, flat objects: arrays and colours one level deep). */
export function stateEqual(a: EntityState | undefined, b: EntityState | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a) as (keyof EntityState)[]
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => k in b && fieldEqual(a[k], b[k]))
}
