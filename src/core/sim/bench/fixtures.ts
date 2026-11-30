import type { Blueprint } from '../../model'
import { nextRandom } from '../rng'
import { CircuitBuilder, sig } from '../test-circuits'

/**
 * Seeded benchmark circuits (docs/spec/09-circuit-debugger.md § History and
 * step back): no corpus blueprint comes near the performance target's sizes,
 * so these tile small busy circuits up to a given entity count. Each unit is
 * a clock driving a gate, a multiplier, an Each filter, a counting memory
 * cell, a lamp and an inserter, so most entities change on most ticks.
 */

const A = sig('A')
const B = sig('B')
const C = sig('C')
const D = sig('D')
const EACH = sig('signal-each')

/** Entities per unit. */
export const UNIT_SIZE = 9

function addUnit(b: CircuitBuilder, random: () => number, busy: boolean): void {
  const period = 20 + Math.floor(random() * 100)
  // A quiet unit's clock never counts (C < 0 is never true), so it settles after a few ticks.
  const k = b.constant([
    [C, 1],
    [A, 1 + Math.floor(random() * 50)]
  ])
  const clock = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: busy ? period : 0 }],
    outputs: [{ signal: C }]
  })
  const gate = b.decider({
    conditions: [{ first_signal: C, comparator: '>', constant: Math.floor(period / 2) }],
    outputs: [{ signal: B, copy_count_from_input: false }]
  })
  const times = b.arithmetic({
    first_signal: C,
    second_constant: 1 + Math.floor(random() * 9),
    operation: '*',
    output_signal: D
  })
  const filter = b.decider({
    conditions: [{ first_signal: EACH, comparator: '>', constant: 0 }],
    outputs: [{ signal: EACH }]
  })
  const memory = b.arithmetic({
    first_signal: EACH,
    second_constant: 0,
    operation: '+',
    output_signal: EACH
  })
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: D, comparator: '>', constant: period * 2 }
    }
  })
  const inserter = b.add('inserter', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: B, comparator: '>', constant: 0 }
    }
  })
  const chest = b.add('iron-chest')
  b.wire('red', k, 'in', clock, 'in').wire('red', clock, 'out', clock, 'in')
  b.wire('red', clock, 'out', gate, 'in').wire('red', clock, 'out', times, 'in')
  b.wire('red', clock, 'out', filter, 'in')
  b.wire('green', gate, 'out', memory, 'in').wire('green', memory, 'out', memory, 'in')
  b.wire('green', times, 'out', lamp, 'in').wire('green', gate, 'out', inserter, 'in')
  b.wire('green', filter, 'out', chest, 'in')
}

/**
 * About `entities` simulated entities (a whole number of units), the same
 * for the same seed. `busy` is the share of units whose clock runs; the
 * others settle and then cost nothing per tick.
 */
export function benchBlueprint(entities: number, seed = 1, busy = 1): Blueprint {
  let state = seed
  const random = (): number => {
    const r = nextRandom(state)
    state = r.state
    return r.value
  }
  const b = new CircuitBuilder()
  const units = Math.max(1, Math.round(entities / UNIT_SIZE))
  const every = busy > 0 ? Math.max(1, Math.round(1 / busy)) : Infinity
  for (let i = 0; i < units; i++) addUnit(b, random, busy > 0 && i % every === 0)
  return b.blueprint()
}
