import { describe, expect, it } from 'vitest'
import {
  breakpointBound,
  conditionText,
  fires,
  MAX_LOG_LINES,
  parseBreakpoints,
  type BreakCondition,
  type Breakpoint
} from './breakpoints'
import type { SignalAt } from './conditions'
import { DebugSession } from './debugger'
import { CircuitBuilder, sig } from './test-circuits'

const C = sig('C')

/**
 * A clock: the decider (entity 2) outputs C = t − 1 after tick t (1…59, then
 * 0 and again), and its input network holds C = t. A lamp (3) is enabled
 * while C > 30.
 */
function clock(): { session: (bps?: Breakpoint[]) => DebugSession; d: number; lamp: number } {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  const lamp = b.add('small-lamp', {
    control_behavior: {
      circuit_enabled: true,
      circuit_condition: { first_signal: C, comparator: '>', constant: 30 }
    }
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in').wire('red', d, 'out', lamp, 'in')
  const blueprint = b.blueprint()
  return {
    session: (bps = []) => new DebugSession(blueprint, { breakpoints: bps }),
    d,
    lamp
  }
}

const out = (entity: number, signal: SignalAt['signal'] = C): SignalAt => ({
  signal,
  at: { entity: { entity }, side: 'output', wires: 'both' }
})

const bp = (when: BreakCondition, extra: Partial<Breakpoint> = {}): Breakpoint => ({
  id: 'b',
  enabled: true,
  when,
  ...extra
})

/** The ticks a breakpoint pauses on in the first `ticks` ticks. */
function pauses(b: Breakpoint, ticks = 130): number[] {
  const { session } = clock()
  const s = session([b])
  const at: number[] = []
  while (s.tick < ticks) {
    const hits = s.forward(ticks - s.tick, true)
    if (hits.length) at.push(s.tick)
  }
  return at
}

describe('breakpoint conditions', () => {
  const { d, lamp } = clock()

  it('compare hits on every tick it holds', () => {
    expect(pauses(bp({ kind: 'compare', left: out(d), op: '=', right: 5 }))).toEqual([6, 66, 126])
  })

  it('crosses hits on the tick the value reaches the threshold, in its direction', () => {
    const crosses = (direction: 'up' | 'down' | 'either'): number[] =>
      pauses(bp({ kind: 'crosses', value: out(d), direction, threshold: 30 }))
    expect(crosses('up')).toEqual([31, 91])
    // 59 → 0 after tick 61 (the output is 0 for a tick when C reaches 60).
    expect(crosses('down')).toEqual([61, 121])
    expect(crosses('either')).toEqual([31, 61, 91, 121])
  })

  it('changed hits whenever the value changes; Anything on any signal change', () => {
    expect(pauses(bp({ kind: 'changed', value: out(d) }), 5)).toEqual([2, 3, 4, 5])
    expect(pauses(bp({ kind: 'changed', value: out(d, 'anything') }), 5)).toEqual([2, 3, 4, 5])
  })

  it('state hits while an entity state holds', () => {
    const on = pauses(bp({ kind: 'state', entity: { entity: lamp }, state: 'enabled' }), 40)
    expect(on[0]).toBe(32)
    expect(on).toHaveLength(9)
  })

  it('all and any combine; train events never hit before trains exist', () => {
    const above = { kind: 'compare', left: out(d), op: '>', right: 10 } as const
    const below = { kind: 'compare', left: out(d), op: '<', right: 13 } as const
    expect(pauses(bp({ kind: 'all', of: [above, below] }), 20)).toEqual([12, 13])
    expect(
      pauses(bp({ kind: 'any', of: [{ kind: 'train', event: 'arrives' }, below] }), 4)
    ).toEqual([1, 2, 3, 4])
    expect(pauses(bp({ kind: 'train', event: 'arrives' }))).toEqual([])
  })

  it('unbound references never hit', () => {
    expect(pauses(bp({ kind: 'changed', value: out(99) }))).toEqual([])
    const { session } = clock()
    const s = session()
    expect(breakpointBound(bp({ kind: 'changed', value: out(99) }), s.graph)).toBe(false)
    expect(breakpointBound(bp({ kind: 'changed', value: out(d) }), s.graph)).toBe(true)
  })
})

describe('hit counts', () => {
  it('fires per mode', () => {
    expect(fires(undefined, 3)).toBe(true)
    expect([1, 2, 3, 4].map((n) => fires({ mode: 'nth', n: 3 }, n))).toEqual([
      false,
      false,
      true,
      false
    ])
    expect([1, 2, 3, 4].map((n) => fires({ mode: 'from', n: 3 }, n))).toEqual([
      false,
      false,
      true,
      true
    ])
    expect([1, 2, 3, 4].map((n) => fires({ mode: 'multiple', n: 2 }, n))).toEqual([
      false,
      true,
      false,
      true
    ])
  })

  it('counts hits that do not fire, and stepping back rewinds the counts', () => {
    const { session, d } = clock()
    const b = bp({ kind: 'changed', value: out(d) }, { hit: { mode: 'nth', n: 3 } })
    const s = session([b])
    expect(s.forward(100, true)).toHaveLength(1)
    expect(s.tick).toBe(4)
    expect(s.state.bp?.get('b')).toBe(3)
    s.forward(10)
    expect(s.state.bp?.get('b')).toBe(13)
    s.back(10)
    expect(s.state.bp?.get('b')).toBe(3)
    // Far back: replayed from a keyframe, the counts are recomputed.
    s.forward(200)
    s.seek(70)
    expect(s.state.bp?.get('b')).toBe(pausesCount(70))
    s.reset()
    expect(s.state.bp).toBeUndefined()
  })
})

/** Changes of the clock's output in ticks 1…t: every tick from 2 except the ticks after it wraps. */
function pausesCount(t: number): number {
  return pauses(bp({ kind: 'changed', value: out(2) }), t).length
}

describe('the pause and its reason', () => {
  it('reports every breakpoint that hit on the tick, with a reason', () => {
    const { session, d } = clock()
    const s = session([
      bp({ kind: 'crosses', value: out(d), direction: 'up', threshold: 30 }, { id: 'x' }),
      bp({ kind: 'compare', left: out(d), op: '≥', right: 30 }, { id: 'y', label: 'High' }),
      bp({ kind: 'compare', left: out(d), op: '>', right: 1000 }, { id: 'z' })
    ])
    const hits = s.forward(1000, true)
    expect(s.tick).toBe(31)
    expect(hits.map((h) => h.id)).toEqual(['x', 'y'])
    expect(hits[0]!.reason).toBe(
      '[virtual-signal=signal-C] on decider-combinator #2 output crossed 30 upwards: 29 → 30'
    )
    expect(hits[1]!.reason).toBe(
      'High: [virtual-signal=signal-C] on decider-combinator #2 output ≥ 30: 30'
    )
    expect(hits[0]!.entities).toEqual([d])
    // Disabled breakpoints do not pause, but keep counting (so replays agree).
    s.setBreakpoints(s.breakpoints.map((b) => ({ ...b, enabled: false })))
    expect(s.forward(100, true)).toEqual([])
    expect(s.tick).toBe(131)
    expect(s.state.bp?.get('x')).toBe(2)
    s.seek(40)
    expect(s.state.bp?.get('x')).toBe(1)
  })

  it('names networks by colour and display number, and input sides with their nets', () => {
    const { session, d } = clock()
    const s = session([
      bp({
        kind: 'compare',
        left: { signal: C, at: { network: { entity: { entity: d }, connector: 1 } } },
        op: '=',
        right: 3
      })
    ])
    const [hit] = s.forward(10, true)
    expect(hit!.reason).toBe('[virtual-signal=signal-C] on red network #1 = 3: 3')
    expect(hit!.nets).toEqual([0])
    expect(
      conditionText({
        kind: 'crosses',
        value: { signal: 'anything', at: { entity: { entity: d }, side: 'input', wires: 'red' } },
        direction: 'down',
        threshold: 5
      })
    ).toBe('Anything on #2 red input crosses 5 downwards')
  })
})

describe('tracepoints and the log', () => {
  it('log a line with placeholders filled in and do not pause', () => {
    const { session, d } = clock()
    const s = session([
      bp(
        { kind: 'compare', left: out(d), op: '>', right: 57 },
        { log: 'C is {[virtual-signal=signal-C]}, {[item=nope]} {[bad]}' }
      )
    ])
    expect(s.forward(70, true)).toEqual([])
    expect(s.tick).toBe(70)
    expect(s.log).toEqual([
      { tick: 59, id: 'b', text: 'C is 58, 0 {[bad]}' },
      { tick: 60, id: 'b', text: 'C is 59, 0 {[bad]}' }
    ])
  })

  it('drops lines of a discarded branch and keeps at most the cap', () => {
    const { session, d } = clock()
    const s = session([bp({ kind: 'changed', value: out(d) }, { log: 'x' })])
    s.forward(10)
    const epoch = s.logEpoch
    s.back(5)
    s.forward(1)
    expect(s.log.map((l) => l.tick)).toEqual([2, 3, 4, 5, 6])
    expect(s.logEpoch).toBe(epoch + 1)
    s.forward(MAX_LOG_LINES + 500)
    expect(s.log).toHaveLength(MAX_LOG_LINES)
    expect(s.logTotal).toBeGreaterThan(MAX_LOG_LINES)
    s.reset()
    expect(s.log).toEqual([])
  })
})

describe('parseBreakpoints', () => {
  it('accepts every condition kind and rejects bad input', () => {
    const at = out(2)
    const ok = parseBreakpoints([
      bp(
        {
          kind: 'any',
          of: [
            { kind: 'compare', left: at, op: '≠', right: at },
            { kind: 'changed', value: at },
            { kind: 'crosses', value: at, direction: 'either', threshold: -5 },
            { kind: 'state', entity: { entity: 3 }, state: 'on', to: false },
            { kind: 'train', event: 'held', station: 'Iron' }
          ]
        },
        { hit: { mode: 'multiple', n: 4 }, log: 'hi', label: 'L' }
      )
    ])
    expect(ok.ok).toBe(true)
    expect(parseBreakpoints([{ id: 'a', enabled: true, when: { kind: 'nope' } }]).ok).toBe(false)
    expect(
      parseBreakpoints([bp({ kind: 'changed', value: at }, { hit: { mode: 'nth', n: 0 } })])
    ).toMatchObject({
      ok: false
    })
    expect(parseBreakpoints('x')).toMatchObject({ ok: false })
  })
})
