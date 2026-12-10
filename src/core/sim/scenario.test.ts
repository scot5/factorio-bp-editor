import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import type { EntityState, EntityStateKind } from './entities'
import { networkAt } from './graph'
import { parseScenario, STATE_KINDS } from './scenario'
import {
  CircuitBuilder,
  item,
  outputAt,
  scenario,
  sig,
  simulate,
  stateAt,
  values,
  type Simulation
} from './test-circuits'

/** Scenarios, tracks, readings and injections (docs/spec/09-circuit-debugger.md § Scenarios, § Readings). */

const A = sig('A')
const IRON = item('iron-plate')

const v = (signal: unknown, count: number): Record<string, unknown> => ({ signal, count })

function netAfter(
  sim: Simulation,
  entity: number,
  connector: number,
  t: number
): Record<string, number> {
  const n = networkAt(sim.graph, { entity, connector })
  if (n === undefined) throw new Error('not on a network')
  return values(sim.graph, sim.states[t]!.nets[n]!)
}

/** A chest wired (red) to a pole, with one source on its contents; returns the outputs per tick. */
function chestOutputs(track: Record<string, unknown>, ticks: number): Record<string, number>[] {
  const b = new CircuitBuilder()
  const chest = b.add('iron-chest')
  const pole = b.add('small-electric-pole')
  b.wire('red', chest, 'in', pole, 'in')
  const sim = simulate(b.blueprint(), ticks, {
    scenario: scenario({ sources: [{ target: { entity: chest }, reading: 'contents', track }] })
  })
  return sim.states.map((_, t) => outputAt(sim, chest, t))
}

describe('scenario schema', () => {
  it('fills defaults and validates', () => {
    const s = scenario()
    expect(s).toMatchObject({ sources: [], injections: [], trains: [], arrivals: [] })
    expect(parseScenario({ version: 1, id: 'x', name: ' ', seed: 0 }).ok).toBe(false)
    expect(parseScenario({ version: 2, id: 'x', name: 'n', seed: 0 }).ok).toBe(false)
    const bad = parseScenario({
      version: 1,
      id: 'x',
      name: 'n',
      seed: 0,
      sources: [
        {
          target: { entity: 1 },
          reading: 'contents',
          track: { kind: 'constant', signals: [v(A, 2 ** 31)] }
        }
      ]
    })
    expect(bad).toEqual({
      ok: false,
      message: expect.stringContaining('sources.0.track.signals.0.count')
    })
    expect(
      parseScenario({
        version: 1,
        id: 'x',
        name: 'n',
        seed: 0,
        sources: [
          { target: { entity: 1 }, reading: 'mood', track: { kind: 'constant', signals: [] } }
        ]
      }).ok
    ).toBe(false)
  })

  it('accepts nested conditions and train timelines', () => {
    const s = scenario({
      sources: [
        {
          target: { entity: 1 },
          reading: 'contents',
          track: {
            kind: 'rate',
            start: [],
            perTick: [v(IRON, 1)],
            while: {
              kind: 'all',
              of: [
                { kind: 'state', entity: { entity: 2 }, state: 'enabled' },
                {
                  kind: 'compare',
                  left: {
                    signal: 'anything',
                    at: { network: { entity: { slot: 'chest' }, connector: 1 } }
                  },
                  op: '≥',
                  right: 5
                }
              ]
            }
          }
        }
      ],
      trains: [{ id: 7, cargo: [v(IRON, 4000)] }],
      arrivals: [
        {
          train: 7,
          station: 'Iron Unload',
          tick: 60,
          leave: [
            { kind: 'time', ticks: 600 },
            { kind: 'empty', compare_type: 'or' }
          ]
        }
      ]
    })
    expect(s.arrivals[0]!.travel).toBe(0)
  })

  it('names every entity state field', () => {
    const all: Record<EntityStateKind, true> = {
      enabled: true,
      logistic: true,
      on: true,
      colorSignal: true,
      color: true,
      closed: true,
      gateOpen: true,
      filters: true,
      filter: true,
      stackSize: true,
      recipe: true,
      message: true,
      playing: true,
      pitch: true,
      inputPriority: true,
      outputPriority: true,
      harvest: true,
      plant: true,
      ignoreUnlisted: true,
      priorities: true,
      trainLimit: true,
      stopPriority: true
    } satisfies Record<keyof EntityState, true>
    expect([...STATE_KINDS].sort()).toEqual(Object.keys(all).sort())
  })
})

describe('tracks', () => {
  it('holds a constant', () => {
    const out = chestOutputs({ kind: 'constant', signals: [v(IRON, 5)] }, 3)
    expect(out.slice(1)).toEqual([{ 'iron-plate': 5 }, { 'iron-plate': 5 }, { 'iron-plate': 5 }])
  })

  it('holds keyframes, nothing before the first', () => {
    const frames = [
      { tick: 4, signals: [v(IRON, 30)] },
      { tick: 2, signals: [v(IRON, 10)] }
    ]
    const out = chestOutputs({ kind: 'keyframes', frames, interpolate: 'hold' }, 6)
    expect(out.map((o) => o['iron-plate'] ?? 0)).toEqual([0, 0, 10, 10, 30, 30, 30])
  })

  it('interpolates linearly, rounding toward zero', () => {
    const frames = [
      { tick: 1, signals: [v(IRON, 0), v(A, 0)] },
      { tick: 4, signals: [v(IRON, 10), v(A, -10)] }
    ]
    const out = chestOutputs({ kind: 'keyframes', frames, interpolate: 'linear' }, 5)
    expect(out.map((o) => o['iron-plate'] ?? 0)).toEqual([0, 0, 3, 6, 10, 10])
    expect(out.map((o) => o['signal-A'] ?? 0)).toEqual([0, 0, -3, -6, -10, -10])
  })

  it('repeats a period, wrapping to its last frame', () => {
    const frames = [
      { tick: 1, signals: [v(IRON, 1)] },
      { tick: 3, signals: [v(IRON, 3)] }
    ]
    const out = chestOutputs({ kind: 'periodic', period: 4, frames }, 9)
    // t % 4: 1→1, 2→1, 3→3, 0→3 (wraps), …
    expect(out.slice(1).map((o) => o['iron-plate'])).toEqual([1, 1, 3, 3, 1, 1, 3, 3, 1])
  })

  it('pulses on the given ticks', () => {
    const out = chestOutputs({ kind: 'pulse', ticks: [2, 5], signals: [v(IRON, 7)] }, 6)
    expect(out.map((o) => o['iron-plate'] ?? 0)).toEqual([0, 0, 7, 0, 0, 7, 0])
  })

  it('changes by a rate, clamped', () => {
    const out = chestOutputs(
      { kind: 'rate', start: [v(IRON, 5)], perTick: [v(IRON, 10)], max: 30 },
      5
    )
    expect(out.slice(1).map((o) => o['iron-plate'])).toEqual([5, 15, 25, 30, 30])
  })

  it('fills a buffer while an inserter is enabled, one tick behind the circuit', () => {
    // The inserter is enabled while the chest holds less than 50; the chest fills by 10 per tick while it is.
    const b = new CircuitBuilder()
    const chest = b.add('iron-chest')
    const inserter = b.add('inserter', {
      control_behavior: {
        circuit_enabled: true,
        circuit_condition: { first_signal: IRON, comparator: '<', constant: 50 }
      }
    })
    b.wire('red', chest, 'in', inserter, 'in')
    const fill = {
      kind: 'rate',
      start: [],
      perTick: [v(IRON, 10)],
      while: { kind: 'state', entity: { entity: inserter }, state: 'enabled' }
    }
    const sim = simulate(b.blueprint(), 20, {
      scenario: scenario({
        sources: [{ target: { entity: chest }, reading: 'contents', track: fill }]
      })
    })
    expect(stateAt(sim, inserter, 6)).toEqual({ enabled: true })
    expect(stateAt(sim, inserter, 7)).toEqual({ enabled: false })
    // The rate reads the inserter one tick late, so the chest overshoots to 60 and stays there.
    expect(outputAt(sim, chest, 20)).toEqual({ 'iron-plate': 60 })
  })
})

describe('readings', () => {
  it('puts a source value for tick t on the network after tick t', () => {
    const b = new CircuitBuilder()
    const chest = b.add('iron-chest')
    const pole = b.add('small-electric-pole')
    b.wire('red', chest, 'in', pole, 'in')
    const frames = [{ tick: 3, signals: [v(IRON, 1)] }]
    const sim = simulate(b.blueprint(), 4, {
      scenario: scenario({
        sources: [
          {
            target: { entity: chest },
            reading: 'contents',
            track: { kind: 'keyframes', frames, interpolate: 'hold' }
          }
        ]
      })
    })
    expect(netAfter(sim, pole, 1, 2)).toEqual({})
    expect(netAfter(sim, pole, 1, 3)).toEqual({ 'iron-plate': 1 })
  })

  it('outputs on the colours in output_networks', () => {
    const b = new CircuitBuilder()
    const chest = b.add('iron-chest', {
      control_behavior: { output_networks: { red: false, green: true } }
    })
    const pole = b.add('small-electric-pole')
    b.wire('red', chest, 'in', pole, 'in').wire('green', chest, 'in', pole, 'in')
    const sim = simulate(b.blueprint(), 1, {
      scenario: scenario({
        sources: [
          {
            target: { entity: chest },
            reading: 'contents',
            track: { kind: 'constant', signals: [v(IRON, 4)] }
          }
        ]
      })
    })
    expect(netAfter(sim, pole, 1, 1)).toEqual({})
    expect(netAfter(sim, pole, 2, 1)).toEqual({ 'iron-plate': 4 })
  })

  it('sums the source onto a chosen signal, with the accumulator default A (verify)', () => {
    const run = (cb: Record<string, unknown>): Record<string, number> => {
      const b = new CircuitBuilder()
      const acc = b.add('accumulator', { control_behavior: cb })
      const pole = b.add('small-electric-pole')
      b.wire('red', acc, 'in', pole, 'in')
      const track = { kind: 'constant', signals: [v(sig('X'), 40), v(sig('Y'), 2)] }
      const sim = simulate(b.blueprint(), 1, {
        scenario: scenario({ sources: [{ target: { entity: acc }, reading: 'charge', track }] })
      })
      return outputAt(sim, acc, 1)
    }
    expect(run({})).toEqual({ 'signal-A': 42 })
    expect(run({ output_signal: sig('C') })).toEqual({ 'signal-C': 42 })
  })

  it('pulses hand contents for one tick, or holds them', () => {
    const run = (mode: number | undefined): number[] => {
      const b = new CircuitBuilder()
      const inserter = b.add('inserter', {
        control_behavior: {
          circuit_read_hand_contents: true,
          ...(mode === undefined ? {} : { circuit_hand_read_mode: mode })
        }
      })
      const pole = b.add('small-electric-pole')
      b.wire('red', inserter, 'in', pole, 'in')
      const frames = [{ tick: 2, signals: [v(IRON, 1)] }]
      const sim = simulate(b.blueprint(), 4, {
        scenario: scenario({
          sources: [
            {
              target: { entity: inserter },
              reading: 'hand-contents',
              track: { kind: 'keyframes', frames, interpolate: 'hold' }
            }
          ]
        })
      })
      return sim.states.map((_, t) => outputAt(sim, inserter, t)['iron-plate'] ?? 0)
    }
    expect(run(undefined)).toEqual([0, 0, 1, 0, 0]) // pulse is the default
    expect(run(0)).toEqual([0, 0, 1, 1, 1])
  })

  it('reads a storage tank unless its mode is none', () => {
    const run = (mode: number | undefined): Record<string, number> => {
      const b = new CircuitBuilder()
      const tank = b.add(
        'storage-tank',
        mode === undefined ? {} : { control_behavior: { circuit_mode_of_operation: mode } }
      )
      const pole = b.add('small-electric-pole')
      b.wire('red', tank, 'in', pole, 'in')
      const water = { type: 'fluid', name: 'water' }
      const sim = simulate(b.blueprint(), 1, {
        scenario: scenario({
          sources: [
            {
              target: { entity: tank },
              reading: 'contents',
              track: { kind: 'constant', signals: [v(water, 2500)] }
            }
          ]
        })
      })
      // Without a reading the tank is not simulated at all.
      return sim.graph.modelOf.has(tank) ? outputAt(sim, tank, 1) : {}
    }
    expect(run(undefined)).toEqual({ water: 2500 }) // send contents is the default
    expect(run(2)).toEqual({ water: 2500 }) // the whole fluid segment
    expect(run(0)).toEqual({}) // none
  })

  it('adds up several sources for one reading', () => {
    const out = (() => {
      const b = new CircuitBuilder()
      const chest = b.add('iron-chest')
      const pole = b.add('small-electric-pole')
      b.wire('red', chest, 'in', pole, 'in')
      const track = { kind: 'constant', signals: [v(IRON, 2)] }
      const target = { entity: chest }
      const sim = simulate(b.blueprint(), 1, {
        scenario: scenario({
          sources: [
            { target, reading: 'contents', track },
            { target, reading: 'contents', track }
          ]
        })
      })
      return outputAt(sim, chest, 1)
    })()
    expect(out).toEqual({ 'iron-plate': 4 })
  })

  it('feeds the logistic condition from a source', () => {
    const b = new CircuitBuilder()
    const inserter = b.add('inserter', {
      control_behavior: {
        connect_to_logistic_network: true,
        logistic_condition: { first_signal: IRON, comparator: '>', constant: 100 }
      }
    })
    const track = {
      kind: 'keyframes',
      frames: [{ tick: 2, signals: [v(IRON, 500)] }],
      interpolate: 'hold'
    }
    const sim = simulate(b.blueprint(), 2, {
      scenario: scenario({
        sources: [{ target: { entity: inserter }, reading: 'logistic-condition', track }]
      })
    })
    expect(stateAt(sim, inserter, 1)).toEqual({ logistic: false })
    expect(stateAt(sim, inserter, 2)).toEqual({ logistic: true })
  })

  it('computes a rail signal state from its close condition (verify)', () => {
    const run = (a: number): Record<string, number> => {
      const b = new CircuitBuilder()
      const k = b.constant([[A, a]])
      const signal = b.add('rail-signal', {
        control_behavior: {
          circuit_close_signal: true,
          circuit_read_signal: true,
          circuit_condition: { first_signal: A, comparator: '>', constant: 0 }
        }
      })
      b.wire('red', k, 'in', signal, 'in')
      return outputAt(simulate(b.blueprint(), 2), signal, 2)
    }
    expect(run(1)).toEqual({ 'signal-red': 1 })
    expect(run(0)).toEqual({ 'signal-green': 1 })
  })

  it('computes an assembler’s ingredients from its recipe, with game data', () => {
    const db = buildPrototypeDb(
      {
        recipe: {
          'iron-gear-wheel': {
            name: 'iron-gear-wheel',
            ingredients: [{ type: 'item', name: 'iron-plate', amount: 2 }],
            results: []
          }
        }
      },
      { gameVersion: '2.1.25', mods: [] }
    )
    const b = new CircuitBuilder()
    const assembler = b.add('assembling-machine-1', {
      recipe: 'iron-gear-wheel',
      control_behavior: { read_ingredients: true }
    })
    const pole = b.add('small-electric-pole')
    b.wire('red', assembler, 'in', pole, 'in')
    expect(outputAt(simulate(b.blueprint(), 1, { db }), assembler, 1)).toEqual({ 'iron-plate': 2 })
    expect(outputAt(simulate(b.blueprint(), 1), assembler, 1)).toEqual({})
  })
})

describe('binding', () => {
  it('lists unbound parts and readings without a source', () => {
    const b = new CircuitBuilder()
    const chest = b.add('iron-chest')
    const other = b.add('iron-chest')
    const pole = b.add('small-electric-pole')
    b.wire('red', chest, 'in', pole, 'in').wire('red', other, 'in', pole, 'in')
    const track = { kind: 'constant', signals: [v(IRON, 1)] }
    const sim = simulate(b.blueprint(), 0, {
      scenario: scenario({
        sources: [
          { target: { entity: chest }, reading: 'contents', track },
          { target: { slot: 'buffer' }, reading: 'contents', track },
          { target: { entity: 99 }, reading: 'contents', track },
          { target: { entity: chest }, reading: 'charge', track }
        ],
        injections: [
          { network: { entity: { entity: pole }, connector: 1 }, track },
          { network: { entity: { entity: pole }, connector: 2 }, track }
        ]
      })
    })
    expect(sim.bound!.unbound).toEqual([
      { part: 'source', index: 1, reason: 'slot' },
      { part: 'source', index: 2, reason: 'no-entity' },
      { part: 'source', index: 3, reason: 'no-reading' },
      { part: 'injection', index: 1, reason: 'no-network' }
    ])
    expect(sim.bound!.noSource).toEqual([{ entity: other, reading: 'contents' }])
  })

  it('injects signals on a network as an extra writer', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 2]])
    const pole = b.add('small-electric-pole')
    b.wire('red', k, 'in', pole, 'in')
    const sim = simulate(b.blueprint(), 3, {
      scenario: scenario({
        injections: [
          {
            network: { entity: { entity: pole }, connector: 1 },
            track: { kind: 'pulse', ticks: [2], signals: [v(A, 5), v(IRON, 1)] }
          }
        ]
      })
    })
    expect(netAfter(sim, pole, 1, 1)).toEqual({ 'signal-A': 2 })
    expect(netAfter(sim, pole, 1, 2)).toEqual({ 'signal-A': 7, 'iron-plate': 1 })
    expect(netAfter(sim, pole, 1, 3)).toEqual({ 'signal-A': 2 })
  })

  it('gives the time selector its day from the scenario surface', () => {
    const b = new CircuitBuilder()
    const s = b.selector({
      operation: 'time',
      game_tick_signal: sig('T'),
      day_tick_signal: sig('D'),
      day_length_signal: sig('L')
    })
    const sim = simulate(b.blueprint(), 3, {
      scenario: scenario({ surface: { dayLength: 3, dayTick: 1 } })
    })
    expect(outputAt(sim, s, 1)).toEqual({ 'signal-T': 1, 'signal-D': 2, 'signal-L': 3 })
    expect(outputAt(sim, s, 2)).toEqual({ 'signal-T': 2, 'signal-L': 3 })
    expect(outputAt(simulate(b.blueprint(), 1), s, 1)).toEqual({ 'signal-T': 1 })
  })
})
