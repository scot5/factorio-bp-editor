import { describe, expect, it } from 'vitest'
import type { Blueprint } from '../model'
import type { SignalAt } from './conditions'
import { HeadlessTimeout, MAX_HEADLESS_LIST, runHeadless } from './headless'
import { CircuitBuilder, sig } from './test-circuits'

/** `sim_run`'s headless runs (docs/spec/09-circuit-debugger.md § Agent access). */

const C = sig('C')

/** A clock: the decider (2) outputs C = (t − 1) mod 60 after tick t; its input network holds C = t. */
function clock(): Blueprint {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in')
  return b.blueprint()
}

const out: SignalAt = { signal: C, at: { entity: { entity: 2 }, side: 'output', wires: 'both' } }
const never = { now: () => 0, deadline: 1 }

describe('runHeadless', () => {
  it('returns a watch as change points, and the final tick', () => {
    const result = runHeadless(
      clock(),
      null,
      { ticks: 125, watches: [{ id: 'w', label: 'Clock', target: out, color: 0 }] },
      never
    )
    expect(result.finalTick).toBe(125)
    const [w] = result.watches
    expect(w).toMatchObject({ id: 'w', label: 'Clock' })
    // Only changes are points: 0 until tick 2, then one up per tick, wrapping after 59.
    expect(w!.points.slice(0, 3)).toEqual([
      [0, 0],
      [2, 1],
      [3, 2]
    ])
    expect(w!.points.find(([t]) => t === 61)).toEqual([61, 0])
    expect(result.truncated).toBe(false)
  })

  it('records pausing breakpoints and tracepoints without stopping', () => {
    const result = runHeadless(
      clock(),
      null,
      {
        ticks: 130,
        breakpoints: [
          {
            id: 'up',
            enabled: true,
            when: { kind: 'crosses', value: out, direction: 'up', threshold: 30 }
          },
          {
            id: 'log',
            enabled: true,
            when: { kind: 'crosses', value: out, direction: 'down', threshold: 10 },
            log: 'wrapped'
          }
        ]
      },
      never
    )
    expect(result.finalTick).toBe(130)
    expect(result.hits.filter((h) => h.id === 'up').map((h) => h.tick)).toEqual([31, 91])
    const logs = result.hits.filter((h) => h.id === 'log')
    expect(logs.map((h) => h.tick)).toEqual([61, 121])
    expect(logs[0]!.log).toBe('wrapped')
  })

  it('caps the lists at 2,000 and says so', () => {
    const result = runHeadless(
      clock(),
      null,
      { ticks: 3000, watches: [{ id: 'w', target: out, color: 0 }] },
      never
    )
    expect(result.watches[0]!.points).toHaveLength(MAX_HEADLESS_LIST)
    expect(result.truncated).toBe(true)
  })

  it('applies overrides without a scenario', () => {
    // Inject C = 100 on the decider's input: C < 60 fails, so its output goes.
    const result = runHeadless(
      clock(),
      null,
      {
        ticks: 10,
        watches: [{ id: 'w', target: out, color: 0 }],
        overrides: [
          {
            tick: 5,
            target: { network: { entity: { entity: 2 }, connector: 1 } },
            signals: [{ signal: C, count: 100 }]
          }
        ]
      },
      never
    )
    expect(result.unbound).toHaveLength(0)
    expect(result.watches[0]!.points.at(-1)).toEqual([6, 0])
  })

  it('stops with a timeout at its deadline', () => {
    let now = 0
    const clockTime = { now: () => (now += 1000), deadline: 1500 }
    expect(() => runHeadless(clock(), null, { ticks: 10_000 }, clockTime)).toThrow(HeadlessTimeout)
  })

  it('never runs past 36,000 ticks', () => {
    const result = runHeadless(clock(), null, { ticks: 1e9 }, never)
    expect(result.finalTick).toBe(36_000)
  })
})
