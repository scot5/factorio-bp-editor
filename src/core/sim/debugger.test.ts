import { describe, expect, it } from 'vitest'
import type { Blueprint } from '../model'
import { DebugSession } from './debugger'
import type { SimState } from './session'
import { CircuitBuilder, item, scenario, sig, values } from './test-circuits'

const A = sig('A')
const C = sig('C')
const IRON = item('iron-plate')

/** A decider clock (C counts 1…60), a random selector it feeds, and a chest filled by a rate while an inserter is enabled. */
function busy(): { b: CircuitBuilder; clock: number; chest: number; inserter: number } {
  const b = new CircuitBuilder()
  const k = b.constant([
    [C, 1],
    [A, 3]
  ])
  const clock = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  const random = b.selector({ operation: 'random', random_update_interval: 7 })
  b.wire('red', k, 'in', clock, 'in').wire('red', clock, 'out', clock, 'in')
  b.wire('red', clock, 'out', random, 'in')
  const chest = b.add('iron-chest')
  const inserter = b.add('inserter', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: IRON, comparator: '<', constant: 500 }
    }
  })
  b.wire('green', chest, 'in', inserter, 'in')
  return { b, clock, chest, inserter }
}

const fill = (inserter: number, chest: number, perTick = 3): ReturnType<typeof scenario> =>
  scenario({
    seed: 42,
    sources: [
      {
        target: { entity: chest },
        reading: 'contents',
        track: {
          kind: 'rate',
          start: [],
          perTick: [{ signal: IRON, count: perTick }],
          while: { kind: 'state', entity: { entity: inserter }, state: 'enabled' }
        }
      }
    ]
  })

/** A seeded sequence of ticks in [0, max]. */
function ticks(count: number, max: number): number[] {
  let x = 12345
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    x = (Math.imul(x, 1103515245) + 12345) % 2147483648
    out.push(Math.abs(x) % (max + 1))
  }
  return out
}

function output(session: DebugSession, entity: number): Record<string, number> {
  const m = session.graph.modelOf.get(entity)
  if (m === undefined) throw new Error(`Entity ${entity} is not simulated`)
  return values(session.graph, session.state.out[m]!)
}

function withoutEntity(bp: Blueprint, entity: number): Blueprint {
  return {
    ...bp,
    entities: bp.entities!.filter((e) => e.entity_number !== entity),
    wires: bp.wires!.filter((w) => w[0] !== entity && w[2] !== entity)
  }
}

describe('DebugSession', () => {
  it('steps back to any kept tick and replays the same states', () => {
    const { b, chest, inserter } = busy()
    const session = new DebugSession(b.blueprint(), { scenario: fill(inserter, chest) })
    const states: SimState[] = [session.state]
    for (let t = 0; t < 600; t++) {
      session.forward(1)
      states.push(session.state)
    }
    for (const t of ticks(40, 600)) {
      session.seek(t)
      expect(session.tick).toBe(t)
      expect(session.state, `tick ${t}`).toEqual(states[t])
    }
    session.seek(600)
    for (let t = 599; t >= 590; t--) {
      session.back(1)
      expect(session.state).toEqual(states[t])
    }
    expect(session.head).toBe(600)
    expect(session.replayed).toBe(false)
  })

  it('runs on past the latest tick when seeking forward', () => {
    const { b } = busy()
    const session = new DebugSession(b.blueprint())
    session.seek(150)
    expect(session.tick).toBe(150)
    expect(session.head).toBe(150)
  })

  it('starts a new branch when running on from a past tick', () => {
    const { b, clock } = busy()
    const session = new DebugSession(b.blueprint())
    session.forward(300)
    session.back(200)
    expect(session.head).toBe(300)
    session.forward(1)
    expect(session.head).toBe(101)
    expect(session.history.keyframes.at(-1)!.state.tick).toBe(60)
    session.seek(250)
    expect(session.head).toBe(250)
    expect(output(session, clock)).toEqual({ 'signal-C': ((250 - 2) % 60) + 1 })
  })

  it('clamps stepping back to the start', () => {
    const { b } = busy()
    const session = new DebugSession(b.blueprint())
    session.forward(10)
    session.back(50)
    expect(session.tick).toBe(0)
  })

  it('resets to tick 0 with the scenario seed', () => {
    const { b, chest, inserter } = busy()
    const session = new DebugSession(b.blueprint(), { scenario: fill(inserter, chest) })
    const start = session.state
    session.forward(90)
    session.reset()
    expect(session.state).toEqual(start)
    expect(session.state.rng).toBe(42)
    expect(session.head).toBe(0)
    expect(session.history.keyframes).toHaveLength(1)
  })
})

describe('hot reload', () => {
  it('keeps the state of entities that stay, and new entities start empty', () => {
    const { b, clock, chest, inserter } = busy()
    const before = b.blueprint()
    const session = new DebugSession(before, { scenario: fill(inserter, chest) })
    session.forward(25)
    // The clock outputs what it read: C after tick 24.
    expect(output(session, clock)).toEqual({ 'signal-C': 24 })
    expect(output(session, chest)).toEqual({ 'iron-plate': 72 })

    const k2 = b.constant([[A, 9]])
    b.wire('red', k2, 'in', clock, 'in')
    session.edit(b.blueprint())
    expect(session.tick).toBe(25)
    expect(output(session, clock)).toEqual({ 'signal-C': 24 })
    expect(output(session, k2)).toEqual({})
    // The network is summed again from the kept outputs.
    const n = session.graph.models[session.graph.modelOf.get(clock)!]!.output.red!
    expect(values(session.graph, session.state.nets[n]!)).toEqual({ 'signal-C': 25, 'signal-A': 3 })

    session.forward(1)
    expect(output(session, clock)).toEqual({ 'signal-C': 25 })
    expect(output(session, k2)).toEqual({ 'signal-A': 9 })
    // The rate track goes on from its value instead of starting again.
    expect(output(session, chest)).toEqual({ 'iron-plate': 75 })
    expect(session.history.editTicks).toEqual([25])
  })

  it('drops deleted entities, and a reused number with another name starts empty', () => {
    const b = new CircuitBuilder()
    const k = b.constant([[A, 2]])
    const times = b.arithmetic({
      first_signal: A,
      second_constant: 5,
      operation: '*',
      output_signal: A
    })
    b.wire('red', k, 'in', times, 'in')
    const session = new DebugSession(b.blueprint())
    session.forward(5)
    expect(output(session, times)).toEqual({ 'signal-A': 10 })

    session.edit(withoutEntity(b.blueprint(), times))
    expect(session.graph.modelOf.has(times)).toBe(false)
    expect(session.state.out).toHaveLength(1)

    const replaced = new CircuitBuilder()
    replaced.constant([[A, 2]])
    const d = replaced.decider({
      conditions: [{ first_signal: A, comparator: '>', constant: 0 }],
      outputs: [{ signal: C, copy_count_from_input: false }]
    })
    replaced.wire('red', k, 'in', d, 'in')
    expect(d).toBe(times)
    session.edit(replaced.blueprint())
    expect(output(session, d)).toEqual({})
    session.forward(1)
    expect(output(session, d)).toEqual({ 'signal-C': 1 })
  })

  it('replays across an edit with the current blueprint and says so', () => {
    const { b, clock } = busy()
    const session = new DebugSession(b.blueprint())
    session.forward(130)
    const k2 = b.constant([[A, 9]])
    b.wire('red', k2, 'in', clock, 'in')
    session.edit(b.blueprint())
    session.forward(170)
    session.seek(200)
    expect(session.replayed).toBe(false)
    session.seek(100)
    expect(session.replayed).toBe(true)
    // The state is replayed with the edited blueprint: the new constant is there before its edit.
    expect(output(session, k2)).toEqual({ 'signal-A': 9 })
    expect(session.history.editTicks).toEqual([130])
    session.forward(1)
    expect(session.history.editTicks).toEqual([])
  })

  it('restarts rate tracks when the scenario changes', () => {
    const { b, chest, inserter } = busy()
    const session = new DebugSession(b.blueprint(), { scenario: fill(inserter, chest) })
    session.forward(10)
    expect(output(session, chest)).toEqual({ 'iron-plate': 27 })
    session.setScenario(fill(inserter, chest, 5))
    session.forward(2)
    expect(output(session, chest)).toEqual({ 'iron-plate': 5 })
    session.setScenario(undefined)
    expect(session.bound.inputs.sources).toEqual([])
    session.forward(1)
    expect(output(session, chest)).toEqual({})
  })
})
