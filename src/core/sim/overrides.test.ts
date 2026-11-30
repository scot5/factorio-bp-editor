import { describe, expect, it } from 'vitest'
import { DebugSession } from './debugger'
import { parseScenario, type Override } from './scenario'
import { CircuitBuilder, item, scenario, sig } from './test-circuits'

const IRON = item('iron-plate')
const A = sig('A')

/** A chest (1) that reads its contents onto a green network with a lamp (2) that lights while iron > 10. */
function chestAndLamp(): {
  blueprint: ReturnType<CircuitBuilder['blueprint']>
  chest: number
  lamp: number
} {
  const b = new CircuitBuilder()
  const chest = b.add('iron-chest')
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: IRON, comparator: '>', constant: 10 }
    }
  })
  b.wire('green', chest, 'in', lamp, 'in')
  return { blueprint: b.blueprint(), chest, lamp }
}

/** The chest's output (its contents reading) after the current tick. */
function chestOut(s: DebugSession, chest: number): number {
  const m = s.graph.modelOf.get(chest)!
  const id = s.graph.signals.find(IRON)
  return id === undefined ? 0 : (s.state.out[m]!.get(id) ?? 0)
}

const contents = (entity: number): Override['target'] => ({
  entity: { entity },
  reading: 'contents'
})

describe('overrides', () => {
  it('replace a reading from the next tick, and clearing goes back to its source', () => {
    const { blueprint, chest, lamp } = chestAndLamp()
    const s = new DebugSession(blueprint, {
      scenario: scenario({
        sources: [
          {
            target: { entity: chest },
            reading: 'contents',
            track: { kind: 'constant', signals: [{ signal: IRON, count: 5 }] }
          }
        ]
      })
    })
    s.forward(5)
    expect(chestOut(s, chest)).toBe(5)
    s.override(contents(chest), [{ signal: IRON, count: 20 }])
    expect(s.manual).toEqual([
      { tick: 6, target: contents(chest), signals: [{ signal: IRON, count: 20 }] }
    ])
    expect(chestOut(s, chest)).toBe(5)
    s.forward(1)
    expect(chestOut(s, chest)).toBe(20)
    s.forward(1)
    expect(s.state.states[s.graph.modelOf.get(lamp)!]).toMatchObject({ enabled: true })
    s.override(contents(chest), null)
    s.forward(1)
    expect(chestOut(s, chest)).toBe(5)
  })

  it('inject signals on a network until cleared', () => {
    const { blueprint, chest } = chestAndLamp()
    const s = new DebugSession(blueprint)
    const network = { network: { entity: { entity: chest }, connector: 2 } }
    s.override(network, [{ signal: A, count: 7 }])
    s.forward(1)
    const net = s.graph.netAt.get(`${chest}:2`)!
    expect(s.state.nets[net]!.get(s.graph.signals.find(A)!)).toBe(7)
    s.override(network, null)
    s.forward(1)
    expect(s.state.nets[net]!.size).toBe(0)
  })

  it('stay for replays within the history, and are dropped by a new branch before them', () => {
    const { blueprint, chest } = chestAndLamp()
    const s = new DebugSession(blueprint)
    s.forward(10)
    s.override(contents(chest), [{ signal: IRON, count: 3 }])
    s.forward(10)
    s.back(15)
    expect(chestOut(s, chest)).toBe(0)
    // Seeking forward within the history replays it with the override (a redo).
    s.seek(18)
    expect(chestOut(s, chest)).toBe(3)
    expect(s.manual).toHaveLength(1)
    // A new tick from before it discards it.
    s.seek(5)
    s.forward(1)
    expect(s.manual).toEqual([])
    s.forward(10)
    expect(chestOut(s, chest)).toBe(0)
  })

  it('are cleared by a reset', () => {
    const { blueprint, chest } = chestAndLamp()
    const s = new DebugSession(blueprint)
    s.forward(3)
    s.override(contents(chest), [{ signal: IRON, count: 3 }])
    s.reset()
    expect(s.manual).toEqual([])
    s.forward(10)
    expect(chestOut(s, chest)).toBe(0)
  })

  it('saved in a scenario run the same as set by hand', () => {
    const { blueprint, chest } = chestAndLamp()
    const byHand = new DebugSession(blueprint)
    byHand.forward(4)
    byHand.override(contents(chest), [{ signal: IRON, count: 12 }])
    byHand.forward(6)
    byHand.override(contents(chest), null)
    byHand.forward(10)
    const saved = new DebugSession(blueprint, {
      scenario: scenario({ overrides: [...byHand.manual] })
    })
    saved.forward(20)
    expect(saved.state.out).toEqual(byHand.state.out)
    expect(saved.state.states).toEqual(byHand.state.states)
  })

  it('report targets that do not exist, and are validated', () => {
    const { blueprint } = chestAndLamp()
    const s = new DebugSession(blueprint)
    s.override(contents(99), [{ signal: IRON, count: 1 }])
    expect(s.bound.unbound).toEqual([{ part: 'override', index: 0, reason: 'no-entity' }])
    const parse = (overrides: unknown): boolean =>
      parseScenario({ version: 1, id: 'x', name: 'X', seed: 0, overrides }).ok
    expect(parse([{ tick: 1, target: contents(1), signals: null }])).toBe(true)
    expect(parse([{ tick: -1, target: contents(1), signals: null }])).toBe(false)
    expect(
      parse([{ tick: 1, target: { entity: { entity: 1 }, reading: 'nope' }, signals: [] }])
    ).toBe(false)
  })

  it('set at a past tick start a new branch, so no stale keyframe comes back', () => {
    const { blueprint, chest } = chestAndLamp()
    const s = new DebugSession(blueprint, { history: { interval: 1 } })
    s.forward(20)
    s.seek(5)
    s.override(contents(chest), [{ signal: IRON, count: 20 }])
    expect(s.head).toBe(5)
    s.seek(18)
    expect(chestOut(s, chest)).toBe(20)
    expect(s.head).toBe(18)
  })

  it('remove only the events Save to scenario stored', () => {
    const { blueprint, chest } = chestAndLamp()
    const s = new DebugSession(blueprint)
    s.override(contents(chest), [{ signal: IRON, count: 1 }])
    const saved = [...s.manual]
    s.forward(1)
    s.override(contents(chest), null)
    s.removeManual(saved)
    expect(s.manual).toEqual([{ tick: 2, target: contents(chest), signals: null }])
  })
})
