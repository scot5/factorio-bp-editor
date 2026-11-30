import { describe, expect, it } from 'vitest'
import { layoutBlueprint } from '../model'
import { compile, networkAt, type CircuitGraph } from './graph'
import { initialState, run, step, type SimState } from './session'
import {
  CircuitBuilder,
  outputAt,
  sig,
  simulate,
  testLookup,
  values,
  type Simulation
} from './test-circuits'

const A = sig('A')
const B = sig('B')
const C = sig('C')
const L = sig('L')

/** The value of a signal on the network through an entity's connector after tick `t`. */
function netValue(
  sim: Simulation,
  entity: number,
  connector: number,
  t: number
): Record<string, number> {
  const n = networkAt(sim.graph, { entity, connector })
  if (n === undefined) throw new Error('not on a network')
  return values(sim.graph, sim.states[t]!.nets[n]!)
}

const gt0 = (signal: unknown): Record<string, unknown> => ({
  first_signal: signal,
  comparator: '>',
  constant: 0
})
const one = (signal: unknown): Record<string, unknown> => ({ signal, copy_count_from_input: false })

describe('tick model', () => {
  it('adds one tick per hop (checked in game)', () => {
    // As in game: constant A → decider (A > 0 → B = 1) → decider standing in for the lamp.
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const d = b.decider({ conditions: [gt0(A)], outputs: [one(B)] })
    const lamp = b.decider({ conditions: [gt0(B)], outputs: [one(L)] })
    b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', lamp, 'in')
    const sim = simulate(b.blueprint(), 4)
    // Set before tick 1: on the network after tick 1, decider output after tick 2, lamp after tick 3.
    expect(netValue(sim, d, 1, 0)).toEqual({})
    expect(netValue(sim, d, 1, 1)).toEqual({ 'signal-A': 1 })
    expect(outputAt(sim, d, 1)).toEqual({})
    expect(outputAt(sim, d, 2)).toEqual({ 'signal-B': 1 })
    expect(outputAt(sim, lamp, 2)).toEqual({})
    expect(outputAt(sim, lamp, 3)).toEqual({ 'signal-L': 1 })
  })

  it('delays a chain of three combinators by three ticks', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const double = { first_signal: A, second_constant: 2, operation: '*', output_signal: A }
    const c1 = b.arithmetic(double)
    const c2 = b.arithmetic(double)
    const c3 = b.arithmetic(double)
    b.wire('red', k, 'in', c1, 'in')
      .wire('red', c1, 'out', c2, 'in')
      .wire('red', c2, 'out', c3, 'in')
    const sim = simulate(b.blueprint(), 5)
    expect(outputAt(sim, c3, 3)).toEqual({})
    expect(outputAt(sim, c3, 4)).toEqual({ 'signal-A': 8 })
  })

  it('keeps red and green apart, and sums several writers on one network', () => {
    const b = new CircuitBuilder()
    const k1 = b.constant([[A, 1]])
    const k2 = b.constant([[A, 2]])
    const k3 = b.constant([[A, 4]])
    const d = b.decider({
      conditions: [gt0(A)],
      outputs: [{ signal: A, networks: { red: true, green: false } }]
    })
    b.wire('red', k1, 'in', d, 'in').wire('red', k2, 'in', d, 'in').wire('green', k3, 'in', d, 'in')
    const sim = simulate(b.blueprint(), 2)
    expect(netValue(sim, d, 1, 1)).toEqual({ 'signal-A': 3 })
    expect(netValue(sim, d, 2, 1)).toEqual({ 'signal-A': 4 })
    expect(outputAt(sim, d, 2)).toEqual({ 'signal-A': 3 })
  })
})

describe('circuits', () => {
  /** A decider clock: C counts 1…60 on the network and wraps. */
  function clock(b: CircuitBuilder): { k: number; clock: number } {
    const k = b.constant([[C, 1]])
    const d = b.decider({
      conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
      outputs: [{ signal: C }]
    })
    b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in')
    return { k, clock: d }
  }

  it('runs a clock', () => {
    const b = new CircuitBuilder()
    const { clock: d } = clock(b)
    const sim = simulate(b.blueprint(), 200)
    for (let t = 1; t <= 200; t++)
      expect(netValue(sim, d, 1, t)).toEqual({ 'signal-C': ((t - 1) % 60) + 1 })
  })

  it('holds an SR latch between set and reset pulses', () => {
    const b = new CircuitBuilder()
    const { clock: d } = clock(b)
    const S = sig('S')
    const R = sig('R')
    const Q = sig('Q')
    const pulse = (at: number, signal: unknown): number =>
      b.decider({
        conditions: [{ first_signal: C, comparator: '=', constant: at }],
        outputs: [one(signal)]
      })
    const set = pulse(10, S)
    const reset = pulse(40, R)
    // Q = 1 when S > 0, or when Q > 0 and R = 0; its output is fed back to its input.
    const latch = b.decider({
      conditions: [
        gt0(S),
        { ...gt0(Q), compare_type: 'or' },
        { first_signal: R, comparator: '=', constant: 0, compare_type: 'and' }
      ],
      outputs: [one(Q)]
    })
    b.wire('red', d, 'out', set, 'in').wire('red', d, 'out', reset, 'in')
    b.wire('green', set, 'out', latch, 'in').wire('green', reset, 'out', latch, 'in')
    b.wire('green', latch, 'out', latch, 'in')
    const sim = simulate(b.blueprint(), 240)
    // S is written in tick 11 (the clock read 10), so Q turns on in tick 12; R in 41, Q off in 42.
    for (let t = 1; t <= 240; t++) {
      const on = t >= 12 && (t - 12) % 60 < 30
      expect(outputAt(sim, latch, t), `tick ${t}`).toEqual(on ? { 'signal-Q': 1 } : {})
    }
  })
})

describe('step', () => {
  function graphOf(b: CircuitBuilder): CircuitGraph {
    return compile(layoutBlueprint(b.blueprint(), testLookup), testLookup)
  }

  function busy(): CircuitBuilder {
    const b = new CircuitBuilder()
    const k = b.constant([
      [C, 1],
      [A, 3]
    ])
    const d = b.decider({
      conditions: [{ first_signal: C, comparator: '<', constant: 7 }],
      outputs: [{ signal: C }]
    })
    const s = b.selector({ operation: 'random' })
    b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in').wire('red', d, 'out', s, 'in')
    return b
  }

  it('does not change the state it is given', () => {
    const graph = graphOf(busy())
    let state = initialState(graph, 5)
    for (let t = 0; t < 30; t++) {
      const before = structuredClone(state)
      const next = step(state, graph)
      expect(state).toEqual(before)
      state = next
    }
  })

  it('is deterministic', () => {
    const graph = graphOf(busy())
    const a = run(initialState(graph, 9), graph, 100)
    const b = run(initialState(graph, 9), graph, 100)
    expect(a).toEqual(b)
  })

  it('shares what did not change once a circuit settles', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 1]])
    const d = b.arithmetic({ first_signal: A, second_constant: 2, output_signal: B })
    b.wire('red', k, 'in', d, 'in')
    const graph = graphOf(b)
    const settled: SimState = run(initialState(graph), graph, 3)
    const next = step(settled, graph)
    expect(next.tick).toBe(4)
    expect(next.nets).toBe(settled.nets)
    expect(next.out).toBe(settled.out)
    expect(next.changed).toEqual([])
  })
})
