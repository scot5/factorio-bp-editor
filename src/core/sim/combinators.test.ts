import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import {
  ANYTHING,
  CircuitBuilder,
  combinatorOutput,
  EACH,
  EVERYTHING,
  item,
  outputAt,
  sig,
  simulate
} from './test-circuits'

/**
 * Golden tests: one per rule of docs/spec/09-circuit-debugger.md
 * § Combinators, as `(inputs, settings) → output`. Inputs come from a
 * constant combinator on red and one on green. `(verify)` marks rules not
 * yet checked in game.
 */

const A = sig('A')
const B = sig('B')
const C = sig('C')
const X = sig('X')
type Build = (b: CircuitBuilder) => number

const RED = { red: true, green: false }
const GREEN = { red: false, green: true }

describe('constant combinator', () => {
  const output = (fields: Record<string, unknown>): Record<string, number> => {
    const b = new CircuitBuilder()
    const k = b.add('constant-combinator', { control_behavior: fields })
    return outputAt(simulate(b.blueprint(), 1), k, 1)
  }
  const section = (index: number, filters: [string, number][], extra = {}): unknown => ({
    index,
    filters: filters.map(([name, count], i) => ({ index: i + 1, ...sig(name), count })),
    ...extra
  })

  it('sums its enabled sections', () => {
    const sections = [
      section(1, [
        ['A', 2],
        ['B', 3]
      ]),
      section(2, [['A', 5]]),
      section(3, [['C', 7]], { active: false })
    ]
    expect(output({ sections: { sections } })).toEqual({ 'signal-A': 7, 'signal-B': 3 })
  })

  it('outputs nothing while switched off', () => {
    expect(output({ is_on: false, sections: { sections: [section(1, [['A', 2]])] } })).toEqual({})
  })

  it('applies a section multiplier (verify)', () => {
    const sections = [section(1, [['A', 3]], { multiplier: 2.5 })]
    expect(output({ sections: { sections } })).toEqual({ 'signal-A': 7 })
  })

  it('keeps qualities apart', () => {
    const b = new CircuitBuilder()
    const k = b.constant([
      [item('iron-plate'), 1],
      [item('iron-plate', 'rare'), 2],
      [item('iron-plate', 'normal'), 3]
    ])
    expect(outputAt(simulate(b.blueprint(), 1), k, 1)).toEqual({
      'iron-plate': 4,
      'iron-plate@rare': 2
    })
  })
})

describe('arithmetic combinator', () => {
  const arith =
    (params: Record<string, unknown>): Build =>
    (b) =>
      b.arithmetic(params)
  const aOpB = (operation: string): Build =>
    arith({ first_signal: A, second_signal: B, operation, output_signal: C })

  it('computes signal op signal', () => {
    expect(
      combinatorOutput(aOpB('-'), [
        [A, 10],
        [B, 3]
      ])
    ).toEqual({ 'signal-C': 7 })
    expect(
      combinatorOutput(aOpB('/'), [
        [A, -7],
        [B, 2]
      ])
    ).toEqual({ 'signal-C': -3 })
  })

  it('defaults to * and reads a missing signal as 0', () => {
    expect(
      combinatorOutput(arith({ first_signal: A, second_constant: 3, output_signal: C }), [[A, 4]])
    ).toEqual({ 'signal-C': 12 })
    expect(combinatorOutput(aOpB('+'), [[A, 4]])).toEqual({ 'signal-C': 4 })
  })

  it('takes constants', () => {
    const params = { first_constant: 6, second_constant: 7, operation: '*', output_signal: C }
    expect(combinatorOutput(arith(params), [])).toEqual({ 'signal-C': 42 })
  })

  it('wraps', () => {
    expect(
      combinatorOutput(aOpB('*'), [
        [A, 2147483647],
        [B, 2]
      ])
    ).toEqual({ 'signal-C': -2 })
  })

  it('reads each operand from its selected networks', () => {
    const params = {
      first_signal: A,
      first_signal_networks: RED,
      second_signal: A,
      second_signal_networks: GREEN,
      operation: '-',
      output_signal: C
    }
    expect(combinatorOutput(arith(params), [[A, 3]], [[A, 4]])).toEqual({ 'signal-C': -1 })
    const both = { first_signal: A, second_constant: 1, operation: '*', output_signal: C }
    expect(combinatorOutput(arith(both), [[A, 3]], [[A, 4]])).toEqual({ 'signal-C': 7 })
  })

  it('runs Each once per input signal, summed into a specific output', () => {
    const params = { first_signal: EACH, second_constant: 2, operation: '*', output_signal: C }
    expect(
      combinatorOutput(arith(params), [
        [A, 2],
        [B, 3]
      ])
    ).toEqual({ 'signal-C': 10 })
  })

  it('outputs each result on its own signal with Each as the output', () => {
    const params = { first_signal: EACH, second_constant: 2, operation: '%', output_signal: EACH }
    expect(
      combinatorOutput(
        arith(params),
        [
          [A, 4],
          [B, 7]
        ],
        [[C, 1]]
      )
    ).toEqual({
      'signal-B': 1,
      'signal-C': 1
    })
  })

  it('takes Each as the second operand, from its networks', () => {
    const params = {
      first_constant: 100,
      second_signal: EACH,
      second_signal_networks: GREEN,
      operation: '/',
      output_signal: EACH
    }
    expect(combinatorOutput(arith(params), [[A, 10]], [[B, 20]])).toEqual({ 'signal-B': 5 })
  })

  it('wraps the Each sum', () => {
    const params = { first_signal: EACH, second_constant: 0, operation: '+', output_signal: C }
    expect(
      combinatorOutput(arith(params), [
        [A, 2147483647],
        [B, 1]
      ])
    ).toEqual({
      'signal-C': -2147483648
    })
  })

  it('outputs nothing for Each as output without Each as input, or without an output', () => {
    expect(
      combinatorOutput(arith({ first_signal: A, second_constant: 1, output_signal: EACH }), [
        [A, 1]
      ])
    ).toEqual({})
    expect(combinatorOutput(arith({ first_signal: A, second_constant: 1 }), [[A, 1]])).toEqual({})
  })

  it('does not simulate Everything or unknown operations', () => {
    for (const params of [
      { first_signal: EVERYTHING, second_constant: 1, output_signal: C },
      { first_signal: A, operation: '**', output_signal: C }
    ]) {
      const b = new CircuitBuilder()
      b.arithmetic(params)
      expect(simulate(b.blueprint(), 0).graph.notSimulated).toEqual([
        { entity: 1, name: 'arithmetic-combinator', reason: 'unsupported-mode' }
      ])
    }
  })
})

describe('decider combinator', () => {
  type Cond = Record<string, unknown>
  type Out = Record<string, unknown>
  const decider =
    (conditions: Cond[], outputs: Out[], else_outputs: Out[] = []) =>
    (b: CircuitBuilder) =>
      b.decider({ conditions, outputs, else_outputs })
  const one = (signal: unknown): Out => ({ signal, copy_count_from_input: false })
  const copy = (signal: unknown, networks?: unknown): Out => ({
    signal,
    ...(networks ? { networks } : {})
  })

  it('compares a signal with a constant', () => {
    const d = decider([{ first_signal: A, comparator: '>', constant: 5 }], [one(B)])
    expect(combinatorOutput(d, [[A, 6]])).toEqual({ 'signal-B': 1 })
    expect(combinatorOutput(d, [[A, 5]])).toEqual({})
  })

  it('defaults to < 0', () => {
    const d = decider([{ first_signal: A }], [one(B)])
    expect(combinatorOutput(d, [[A, -1]])).toEqual({ 'signal-B': 1 })
    expect(combinatorOutput(d, [])).toEqual({})
  })

  it('is false with a blank first signal', () => {
    expect(combinatorOutput(decider([{ comparator: '=' }], [one(B)]), [])).toEqual({})
  })

  it('compares two signals, each on its networks', () => {
    const d = decider([{ first_signal: A, comparator: '>', second_signal: B }], [one(X)])
    expect(
      combinatorOutput(d, [
        [A, 3],
        [B, 2]
      ])
    ).toEqual({ 'signal-X': 1 })
    const red = decider(
      [{ first_signal: A, first_signal_networks: RED, comparator: '>', constant: 0 }],
      [one(X)]
    )
    expect(combinatorOutput(red, [[A, -1]], [[A, 5]])).toEqual({})
  })

  it('outputs a constant or the input count', () => {
    const d = decider(
      [{ first_signal: A, comparator: '>', constant: 0 }],
      [{ signal: B, copy_count_from_input: false, constant: 7 }, copy(A)]
    )
    expect(combinatorOutput(d, [[A, 3]], [[A, 2]])).toEqual({ 'signal-A': 5, 'signal-B': 7 })
  })

  it('copies the input count from the selected networks (checked in game)', () => {
    const d = decider([{ first_signal: A, comparator: '>', constant: 0 }], [copy(A, RED)])
    expect(combinatorOutput(d, [[A, 5]], [[A, 7]])).toEqual({ 'signal-A': 5 })
  })

  it('binds AND tighter than OR', () => {
    // A > 0 OR (B > 0 AND C > 0): left to right it would be (A OR B) AND C.
    const d = decider(
      [
        { first_signal: A, comparator: '>', constant: 0 },
        { first_signal: B, comparator: '>', constant: 0, compare_type: 'or' },
        { first_signal: C, comparator: '>', constant: 0, compare_type: 'and' }
      ],
      [one(X)]
    )
    expect(combinatorOutput(d, [[A, 1]])).toEqual({ 'signal-X': 1 })
    expect(combinatorOutput(d, [[B, 1]])).toEqual({})
    expect(
      combinatorOutput(d, [
        [B, 1],
        [C, 1]
      ])
    ).toEqual({ 'signal-X': 1 })
  })

  it('treats Everything as true without inputs and Anything as false (checked in game)', () => {
    const everything = decider(
      [{ first_signal: EVERYTHING, comparator: '=', constant: 0 }],
      [one(X)]
    )
    const anything = decider([{ first_signal: ANYTHING, comparator: '=', constant: 0 }], [one(X)])
    expect(combinatorOutput(everything, [])).toEqual({ 'signal-X': 1 })
    expect(combinatorOutput(anything, [])).toEqual({})
  })

  it('needs every signal to pass for Everything and one for Anything', () => {
    const cond = (s: unknown): Cond[] => [{ first_signal: s, comparator: '>', constant: 0 }]
    expect(
      combinatorOutput(decider(cond(EVERYTHING), [one(X)]), [
        [A, 1],
        [B, 2]
      ])
    ).toEqual({
      'signal-X': 1
    })
    expect(
      combinatorOutput(decider(cond(EVERYTHING), [one(X)]), [
        [A, 1],
        [B, -2]
      ])
    ).toEqual({})
    expect(
      combinatorOutput(decider(cond(ANYTHING), [one(X)]), [
        [A, 1],
        [B, -2]
      ])
    ).toEqual({
      'signal-X': 1
    })
  })

  it('filters with Each', () => {
    const d = decider([{ first_signal: EACH, comparator: '>', constant: 0 }], [copy(EACH)])
    expect(
      combinatorOutput(
        d,
        [
          [A, 5],
          [B, -1]
        ],
        [[C, 2]]
      )
    ).toEqual({
      'signal-A': 5,
      'signal-C': 2
    })
  })

  it('copies Each from the selected networks only (checked in game)', () => {
    const d = decider([{ first_signal: EACH, comparator: '>', constant: 0 }], [copy(EACH, RED)])
    expect(combinatorOutput(d, [[A, 5]], [[A, 7]])).toEqual({ 'signal-A': 5 })
  })

  it('outputs a constant per passing signal with Each', () => {
    const d = decider(
      [{ first_signal: EACH, comparator: '>', constant: 0 }],
      [{ signal: EACH, copy_count_from_input: false, constant: 3 }]
    )
    expect(
      combinatorOutput(d, [
        [A, 5],
        [B, 1]
      ])
    ).toEqual({ 'signal-A': 3, 'signal-B': 3 })
  })

  it('counts or sums the passing signals on a specific output (verify)', () => {
    const cond = [{ first_signal: EACH, comparator: '>', constant: 0 }]
    const inputs: [typeof A, number][] = [
      [A, 1],
      [B, 2],
      [C, -1]
    ]
    expect(combinatorOutput(decider(cond, [one(X)]), inputs)).toEqual({ 'signal-X': 2 })
    expect(combinatorOutput(decider(cond, [copy(X)]), inputs)).toEqual({ 'signal-X': 3 })
  })

  it('uses the else outputs when the conditions fail', () => {
    const d = decider(
      [{ first_signal: A, comparator: '>', constant: 0 }],
      [one(B)],
      [{ signal: C, copy_count_from_input: false, constant: 2 }]
    )
    expect(combinatorOutput(d, [])).toEqual({ 'signal-C': 2 })
    expect(combinatorOutput(d, [[A, 1]])).toEqual({ 'signal-B': 1 })
  })

  it('outputs every input with Everything', () => {
    const d = decider([{ first_signal: A, comparator: '>', constant: 0 }], [copy(EVERYTHING)])
    expect(
      combinatorOutput(
        d,
        [
          [A, 1],
          [B, 2]
        ],
        [[B, 3]]
      )
    ).toEqual({
      'signal-A': 1,
      'signal-B': 5
    })
  })

  it('outputs one signal with Anything (verify)', () => {
    const d = decider([{ first_signal: A, comparator: '>', constant: 0 }], [copy(ANYTHING)])
    expect(
      Object.keys(
        combinatorOutput(d, [
          [A, 1],
          [B, 2]
        ])
      )
    ).toHaveLength(1)
  })

  it('sums several outputs of one signal, with wrap', () => {
    const d = decider([{ first_signal: A, comparator: '>', constant: 0 }], [copy(A), copy(A)])
    expect(combinatorOutput(d, [[A, 1073741824]])).toEqual({ 'signal-A': -2147483648 })
  })

  it('keeps qualities apart', () => {
    const d = decider([{ first_signal: EACH, comparator: '>', constant: 0 }], [copy(EACH)])
    expect(
      combinatorOutput(d, [
        [item('iron-plate'), 1],
        [item('iron-plate', 'rare'), 2]
      ])
    ).toEqual({ 'iron-plate': 1, 'iron-plate@rare': 2 })
  })
})

describe('selector combinator', () => {
  const selector = (params: Record<string, unknown>) => (b: CircuitBuilder) => b.selector(params)
  const inputs: [typeof A, number][] = [
    [A, 1],
    [B, 5],
    [C, 3]
  ]

  it('selects by index, largest first by default', () => {
    expect(combinatorOutput(selector({}), inputs)).toEqual({ 'signal-B': 5 })
    expect(combinatorOutput(selector({ index_constant: 1 }), inputs)).toEqual({ 'signal-C': 3 })
    expect(combinatorOutput(selector({ select_max: false }), inputs)).toEqual({ 'signal-A': 1 })
    expect(combinatorOutput(selector({ index_constant: 3 }), inputs)).toEqual({})
    expect(combinatorOutput(selector({ index_constant: -1 }), inputs)).toEqual({})
  })

  it('takes the index from a signal', () => {
    const I = sig('I')
    expect(
      combinatorOutput(selector({ index_signal: I }), [
        [A, 10],
        [B, 20],
        [I, 1]
      ])
    ).toEqual({ 'signal-A': 10 })
  })

  it('sums red and green before selecting', () => {
    expect(
      combinatorOutput(
        selector({}),
        [
          [A, 4],
          [B, 5]
        ],
        [[A, 2]]
      )
    ).toEqual({ 'signal-A': 6 })
  })

  it('counts input signals', () => {
    expect(combinatorOutput(selector({ operation: 'count', count_signal: X }), inputs)).toEqual({
      'signal-X': 3
    })
    expect(combinatorOutput(selector({ operation: 'count', count_signal: X }), [])).toEqual({})
  })

  it('outputs stack sizes with game data', () => {
    const db = buildPrototypeDb(
      { item: { 'iron-plate': { name: 'iron-plate', type: 'item', stack_size: 100 } } },
      { gameVersion: '2.1.25', mods: [] }
    )
    const build = selector({ operation: 'stack-size' })
    expect(
      combinatorOutput(
        build,
        [
          [item('iron-plate'), 7],
          [item('iron-plate', 'rare'), 1],
          [A, 1]
        ],
        [],
        {
          db
        }
      )
    ).toEqual({ 'iron-plate': 100, 'iron-plate@rare': 100 })
  })

  it('outputs the game tick in time mode', () => {
    const b = new CircuitBuilder()
    const s = b.selector({ operation: 'time', game_tick_signal: sig('T') })
    const sim = simulate(b.blueprint(), 5)
    expect(outputAt(sim, s, 1)).toEqual({ 'signal-T': 1 })
    expect(outputAt(sim, s, 5)).toEqual({ 'signal-T': 5 })
  })

  it('picks a random input, again every interval, the same for the same seed', () => {
    const picks = (seed: number, interval: number): string[] => {
      const b = new CircuitBuilder()
      const k = b.constant([
        [A, 1],
        [B, 2],
        [C, 3],
        [X, 4]
      ])
      const s = b.selector({ operation: 'random', random_update_interval: interval })
      b.wire('red', k, 'in', s, 'in')
      const sim = simulate(b.blueprint(), 41, { seed })
      return sim.states.slice(2).map((_, t) => Object.keys(outputAt(sim, s, t + 2)).join())
    }
    expect(picks(1, 0)).toEqual(picks(1, 0))
    expect(new Set(picks(1, 0)).size).toBeGreaterThan(1)
    expect(picks(1, 0)).not.toEqual(picks(2, 0))
    const held = picks(3, 10)
    for (const p of held) expect(p).toMatch(/^signal-[ABCX]$/)
    // One pick at tick 2 (the first tick with inputs), then every 10 ticks.
    expect(new Set(held.slice(0, 10)).size).toBe(1)
  })

  it('does not simulate rocket capacity, the quality modes, or stack size without game data', () => {
    const reasons = [
      'rocket-capacity',
      'quality-filter',
      'quality-select',
      'quality-transfer',
      'nope',
      'stack-size'
    ].map((operation) => {
      const b = new CircuitBuilder()
      b.selector({ operation })
      return simulate(b.blueprint(), 0).graph.notSimulated[0]?.reason
    })
    expect(reasons).toEqual([
      'unsupported-mode',
      'unsupported-mode',
      'unsupported-mode',
      'unsupported-mode',
      'unsupported-mode',
      'needs-game-data'
    ])
  })
})
