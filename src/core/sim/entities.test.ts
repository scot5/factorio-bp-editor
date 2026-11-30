import { describe, expect, it } from 'vitest'
import { buildPrototypeDb, type PrototypeDb } from '../prototypes'
import { parseEntity, evaluateEntity, type SplitterSide } from './entities'
import { SignalTable } from './signals'
import {
  ANYTHING,
  CircuitBuilder,
  EACH,
  entityState,
  EVERYTHING,
  item,
  sig,
  simulate,
  stateAt
} from './test-circuits'

/**
 * Entity conditions and set-from-signal settings
 * (docs/spec/09-circuit-debugger.md § Entities with conditions and
 * settings), as `(inputs, settings) → state`. `(verify)` marks rules not yet
 * checked in game.
 */

const A = sig('A')
const B = sig('B')
const gt0 = (signal: unknown): Record<string, unknown> => ({
  first_signal: signal,
  comparator: '>',
  constant: 0
})
const with_ =
  (name: string, cb: Record<string, unknown>, fields: Record<string, unknown> = {}) =>
  (b: CircuitBuilder): number =>
    b.add(name, { control_behavior: cb, ...fields })
const enabledBy = (name: string): ((b: CircuitBuilder) => number) =>
  with_(name, { circuit_enabled: true, circuit_condition: gt0(A) })

/** Items in one menu row: copper-plate, iron-plate, pipe, iron-gear-wheel; recipes for the last two. */
const menuDb: PrototypeDb = buildPrototypeDb(
  {
    'item-group': { intermediates: { name: 'intermediates', order: 'c' } },
    'item-subgroup': {
      plates: { name: 'plates', group: 'intermediates', order: 'a' },
      parts: { name: 'parts', group: 'intermediates', order: 'b' }
    },
    item: {
      'iron-plate': { name: 'iron-plate', type: 'item', subgroup: 'plates', order: 'b' },
      'copper-plate': { name: 'copper-plate', type: 'item', subgroup: 'plates', order: 'a' },
      pipe: { name: 'pipe', type: 'item', subgroup: 'parts', order: 'a' },
      'iron-gear-wheel': { name: 'iron-gear-wheel', type: 'item', subgroup: 'parts', order: 'b' }
    },
    recipe: {
      pipe: { name: 'pipe', ingredients: [], results: [] },
      'iron-gear-wheel': { name: 'iron-gear-wheel', ingredients: [], results: [] }
    }
  },
  { gameVersion: '2.1.25', mods: [] }
)

describe('enable conditions', () => {
  it.each([
    'inserter',
    'transport-belt',
    'electric-mining-drill',
    'pump',
    'assembling-machine-1',
    'gun-turret'
  ])('%s is enabled while its condition holds', (name) => {
    expect(entityState(enabledBy(name), [[A, 1]])).toEqual({ enabled: true })
    expect(entityState(enabledBy(name), [])).toEqual({ enabled: false })
  })

  it('reads only the colours in input_networks', () => {
    const red = with_('inserter', {
      circuit_enabled: true,
      circuit_condition: gt0(A),
      input_networks: { red: true, green: false }
    })
    expect(entityState(red, [], [[A, 1]])).toEqual({ enabled: false })
    expect(entityState(red, [[A, 1]], [[A, -5]])).toEqual({ enabled: true })
    expect(entityState(enabledBy('inserter'), [[A, 1]], [[A, -5]])).toEqual({ enabled: false })
  })

  it('takes Everything and Anything; Each is false', () => {
    const cond = (s: unknown): ((b: CircuitBuilder) => number) =>
      with_('inserter', {
        circuit_enabled: true,
        circuit_condition: { first_signal: s, comparator: '=', constant: 0 }
      })
    expect(entityState(cond(EVERYTHING), [])).toEqual({ enabled: true })
    expect(entityState(cond(ANYTHING), [])).toEqual({ enabled: false })
    expect(entityState(cond(EACH), [])).toEqual({ enabled: false })
  })

  it('is false without a first signal (checked in game)', () => {
    const blank = with_('inserter', {
      circuit_enabled: true,
      circuit_condition: { comparator: '=' }
    })
    expect(entityState(blank, [])).toEqual({ enabled: false })
  })

  it('evaluates the logistic condition on an empty network, even unwired', () => {
    const b = new CircuitBuilder()
    const e = b.add('inserter', {
      control_behavior: {
        connect_to_logistic_network: true,
        logistic_condition: { first_signal: item('iron-plate'), comparator: '<', constant: 100 }
      }
    })
    expect(stateAt(simulate(b.blueprint(), 1), e, 1)).toEqual({ logistic: true })
  })
})

describe('lamp', () => {
  it('is lit without a condition, and follows one', () => {
    expect(entityState(with_('small-lamp', {}), [])).toEqual({ on: true })
    expect(entityState(enabledBy('small-lamp'), [[A, 1]])).toEqual({ enabled: true, on: true })
    expect(entityState(enabledBy('small-lamp'), [])).toEqual({ enabled: false, on: false })
  })

  it('lights one tick after the decider that drives it (checked in game)', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const d = b.decider({
      conditions: [gt0(A)],
      outputs: [{ signal: B, copy_count_from_input: false }]
    })
    const lamp = b.add('small-lamp', {
      control_behavior: { circuit_enabled: true, circuit_condition: gt0(B) }
    })
    b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', lamp, 'in')
    const sim = simulate(b.blueprint(), 4)
    expect(stateAt(sim, lamp, 2)).toEqual({ enabled: false, on: false })
    expect(stateAt(sim, lamp, 3)).toEqual({ enabled: true, on: true })
  })

  it('takes its colour from the first colour signal present (red before blue checked in game)', () => {
    const lamp = with_('small-lamp', { use_colors: true })
    expect(
      entityState(lamp, [
        [sig('signal-blue'), 5],
        [sig('signal-red'), 1]
      ])
    ).toEqual({
      on: true,
      colorSignal: 'signal-red'
    })
    expect(entityState(lamp, [[sig('signal-red'), -1]])).toEqual({ on: true })
  })

  it('takes its colour from components, clamped to 0–255 (verify)', () => {
    const lamp = with_('small-lamp', {
      use_colors: true,
      color_mode: 1,
      red_signal: sig('R'),
      green_signal: sig('G'),
      blue_signal: sig('B')
    })
    expect(
      entityState(lamp, [
        [sig('R'), 300],
        [sig('G'), -5],
        [sig('B'), 128]
      ])
    ).toEqual({
      on: true,
      color: { r: 255, g: 0, b: 128 }
    })
  })

  it('takes its colour from a packed RGB value', () => {
    const lamp = with_('small-lamp', { use_colors: true, color_mode: 2, rgb_signal: sig('C') })
    expect(entityState(lamp, [[sig('C'), 0x123456]])).toEqual({
      on: true,
      color: { r: 0x12, g: 0x34, b: 0x56 }
    })
  })
})

describe('power switch, rail signals, gates', () => {
  it('connects a power switch while its condition holds, else keeps its saved state', () => {
    expect(entityState(enabledBy('power-switch'), [[A, 1]])).toEqual({
      enabled: true,
      closed: true
    })
    expect(entityState(enabledBy('power-switch'), [])).toEqual({ enabled: false, closed: false })
    expect(entityState(with_('power-switch', {}, { switch_state: true }), [])).toEqual({
      closed: true
    })
  })

  it.each(['rail-signal', 'rail-chain-signal'])('closes a %s', (name) => {
    const signal = with_(name, { circuit_close_signal: true, circuit_condition: gt0(A) })
    expect(entityState(signal, [[A, 1]])).toEqual({ closed: true })
    expect(entityState(signal, [])).toEqual({ closed: false })
  })

  it('opens the gate from a wall', () => {
    const wall = with_('stone-wall', { circuit_open_gate: true, circuit_condition: gt0(A) })
    expect(entityState(wall, [[A, 1]])).toEqual({ gateOpen: true })
  })
})

describe('settings from signals', () => {
  it('sets inserter filters and hand size', () => {
    const inserter = with_('inserter', {
      circuit_set_filters: true,
      circuit_set_stack_size: true,
      stack_control_input_signal: sig('S')
    })
    const inputs = [
      [item('iron-plate'), 1],
      [item('copper-plate'), 2],
      [item('coal'), -1],
      [sig('S'), 3]
    ] as const
    // Without game data in signal-id order; with it in the game's menu order (the order has no effect in game).
    expect(entityState(inserter, inputs)).toEqual({
      filters: ['iron-plate', 'copper-plate'],
      stackSize: 3
    })
    expect(entityState(inserter, inputs, [], { db: menuDb })).toEqual({
      filters: ['copper-plate', 'iron-plate'],
      stackSize: 3
    })
  })

  it('sets a pump filter from a fluid signal', () => {
    const pump = with_('pump', { set_filter: true })
    expect(
      entityState(pump, [
        [item('iron-plate'), 1],
        [{ type: 'fluid', name: 'water' }, 1]
      ])
    ).toEqual({
      filter: 'water'
    })
  })

  it('sets the splitter filter', () => {
    const splitter = with_('splitter', { set_filter: true })
    expect(
      entityState(splitter, [
        [item('coal'), 1],
        [A, 1]
      ])
    ).toEqual({ filter: 'coal' })
  })

  it('gives splitter priority to the side whose condition held first (checked in game)', () => {
    const signals = new SignalTable()
    const logic = parseEntity(
      'splitter',
      {
        control_behavior: {
          set_input_side: true,
          input_left_condition: gt0(A),
          input_right_condition: gt0(B)
        }
      },
      { signals, db: null }
    )!
    const a = signals.intern(A)
    const b = signals.intern(B)
    const priority = (values: [number, number][], prev?: SplitterSide): SplitterSide | undefined =>
      evaluateEntity(
        logic,
        { red: new Map(values), green: new Map() },
        signals,
        prev ? { inputPriority: prev } : undefined
      ).inputPriority
    expect(priority([])).toBe('none')
    expect(priority([[a, 1]])).toBe('left')
    expect(priority([[b, 1]], 'left')).toBe('right')
    // Both true: the side that had it keeps it; both at once: neither.
    expect(
      priority(
        [
          [a, 1],
          [b, 1]
        ],
        'left'
      )
    ).toBe('left')
    expect(
      priority(
        [
          [a, 1],
          [b, 1]
        ],
        'right'
      )
    ).toBe('right')
    expect(
      priority(
        [
          [a, 1],
          [b, 1]
        ],
        'none'
      )
    ).toBe('none')
    expect(
      priority([
        [a, 1],
        [b, 1]
      ])
    ).toBe('none')
  })

  it('sets an assembler recipe from the first recipe signal in menu order (checked in game)', () => {
    const assembler = with_('assembling-machine-1', { set_recipe: true })
    const inputs = [
      [item('iron-plate'), 7],
      [item('iron-gear-wheel'), 5],
      [item('pipe'), 1],
      [A, 9]
    ] as const
    // With game data: only signals that name a recipe, in menu order, whatever their values.
    expect(entityState(assembler, inputs, [], { db: menuDb })).toEqual({ recipe: 'pipe' })
    // Without: item, fluid and recipe signals, in signal-id order.
    expect(entityState(assembler, inputs)).toEqual({ recipe: 'iron-plate' })
  })

  it('sets turret priorities by value, and ignoring unlisted targets (verify)', () => {
    const turret = with_('gun-turret', {
      set_priority_list: true,
      set_ignore_unlisted_targets: true,
      ignore_unlisted_targets_condition: gt0(A)
    })
    const small = { type: 'entity', name: 'small-biter' }
    const medium = { type: 'entity', name: 'medium-biter' }
    expect(
      entityState(turret, [
        [small, 1],
        [medium, 5],
        [A, 1]
      ])
    ).toEqual({
      ignoreUnlisted: true,
      priorities: ['medium-biter', 'small-biter']
    })
  })
})

describe('display panels, speakers, agricultural towers', () => {
  it('shows the first message whose condition holds (checked in game)', () => {
    const panel = with_('display-panel', {
      parameters: [
        { text: 'full', condition: { first_signal: A, comparator: '>', constant: 5 } },
        { text: 'some', condition: gt0(A) }
      ]
    })
    expect(entityState(panel, [[A, 6]])).toEqual({ message: 0 })
    expect(entityState(panel, [[A, 3]])).toEqual({ message: 1 })
    expect(entityState(panel, [])).toEqual({})
  })

  it('plays a speaker while its condition holds, with the pitch from the signal (verify)', () => {
    const speaker = with_('programmable-speaker', {
      circuit_condition: gt0(A),
      circuit_parameters: {
        signal_value_is_pitch: true,
        instrument_id: 0,
        note_id: 0,
        stop_playing_sounds: false
      }
    })
    expect(entityState(speaker, [[A, 3]])).toEqual({ playing: true, pitch: 3 })
    expect(entityState(speaker, [])).toEqual({ playing: false, pitch: 0 })
  })

  it('harvests and plants by condition', () => {
    const tower = with_('agricultural-tower', {
      enable_harvesting_condition: true,
      harvesting_condition: gt0(A),
      enable_planting_condition: true,
      planting_condition: gt0(B)
    })
    expect(entityState(tower, [[A, 1]])).toEqual({ harvest: true, plant: false })
  })
})

describe('in the step', () => {
  it('keeps an entity state object while its inputs do not change', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const lamp = b.add('small-lamp', {
      control_behavior: { circuit_enabled: true, circuit_condition: gt0(A) }
    })
    b.wire('red', k, 'in', lamp, 'in')
    const sim = simulate(b.blueprint(), 5)
    expect(sim.states[2]!.states).not.toBe(sim.states[1]!.states)
    expect(sim.states[5]!.states).toBe(sim.states[2]!.states)
  })
})
