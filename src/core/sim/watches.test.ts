import { describe, expect, it } from 'vitest'
import type { SignalAt } from './conditions'
import { DebugSession } from './debugger'
import { CircuitBuilder, sig } from './test-circuits'
import { freeColor, parseWatches, Series, type Watch } from './watches'

const C = sig('C')

/** The clock: the decider (2) outputs C = (t − 1) mod 60 after tick t. */
function clock(watches: Watch[] = [], history = {}): DebugSession {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in')
  return new DebugSession(b.blueprint(), { watches, history })
}

const out = (signal: SignalAt['signal'] = C, entity = 2): SignalAt => ({
  signal,
  at: { entity: { entity }, side: 'output', wires: 'both' }
})

const watch = (id: string, target: SignalAt, color = 0): Watch => ({ id, target, color })

const points = (s: DebugSession, id: string): [number, number | null][] => {
  const series = s.series(id)!
  return series.ticks.map((t, i) => [t, series.values[i]!])
}

describe('Series', () => {
  it('keeps change points only and answers values at any tick', () => {
    const s = new Series()
    for (const [t, v] of [
      [0, 0],
      [1, 0],
      [2, 5],
      [3, 5],
      [4, null]
    ] as const)
      s.add(t, v)
    expect(s.ticks).toEqual([0, 2, 4])
    expect([s.at(-1), s.at(0), s.at(3), s.at(9)]).toEqual([undefined, 0, 5, null])
  })

  it('replaces the value at the last tick, and drops it when it matches the one before', () => {
    const s = new Series()
    s.add(0, 1)
    s.add(5, 2)
    s.add(5, 3)
    expect(s.values).toEqual([1, 3])
    s.add(5, 1)
    expect(s.ticks).toEqual([0])
  })

  it('truncates after a tick and trims before one, counting what it dropped', () => {
    const s = new Series()
    for (let t = 0; t < 10; t++) s.add(t, t)
    s.truncateAfter(6)
    expect(s.ticks.at(-1)).toBe(6)
    s.trimBefore(3.5)
    expect(s.ticks[0]).toBe(3)
    expect(s.dropped).toBe(3)
    expect(s.total).toBe(7)
  })
})

describe('watches in a session', () => {
  it('records a signal as change points while running', () => {
    const s = clock([watch('w', out())])
    s.forward(63)
    expect(points(s, 'w').slice(0, 3)).toEqual([
      [0, 0],
      [2, 1],
      [3, 2]
    ])
    expect(s.series('w')!.at(60)).toBe(59)
    expect(s.series('w')!.at(61)).toBe(0)
  })

  it('counts the signals of a whole place, and is null when unbound', () => {
    const s = clock([watch('all', out('everything')), watch('gone', out(C, 99), 1)])
    s.forward(5)
    expect(points(s, 'all')).toEqual([
      [0, 0],
      [2, 1]
    ])
    expect(points(s, 'gone')).toEqual([[0, null]])
  })

  it('keeps the recorded run when stepping back, and drops it on a new branch', () => {
    const s = clock([watch('w', out())])
    s.forward(30)
    const epoch = s.seriesEpoch
    s.back(10)
    expect(s.series('w')!.at(30)).toBe(29)
    expect(s.seriesEpoch).toBe(epoch)
    s.forward(1)
    expect(s.series('w')!.ticks.at(-1)).toBe(21)
    expect(s.seriesEpoch).toBe(epoch + 1)
  })

  it('fills in a new watch from the kept history', () => {
    const s = clock()
    s.forward(100)
    s.setWatches([watch('late', out())])
    expect(s.series('late')!.at(50)).toBe(49)
    expect(s.series('late')!.at(100)).toBe(39)
    s.setWatches([])
    expect(s.series('late')).toBeUndefined()
  })

  it('records breakpoint hits per tick, and trims series with the history', () => {
    const s = clock([watch('w', out())], { interval: 10, window: 50 })
    s.setBreakpoints([
      {
        id: 'b',
        enabled: true,
        when: { kind: 'compare', left: out(), op: '=', right: 5 },
        log: 'x'
      }
    ])
    s.forward(200)
    expect(s.hits.at(186)).toBe(1)
    expect(s.hits.at(187)).toBe(0)
    expect(s.series('w')!.ticks[0]).toBeLessThanOrEqual(s.history.start)
    expect(s.series('w')!.ticks[1]).toBeGreaterThan(s.history.start)
    s.reset()
    expect(points(s, 'w')).toEqual([[0, 0]])
  })
})

describe('parseWatches and freeColor', () => {
  it('validates and finds the lowest free colour', () => {
    expect(parseWatches([watch('a', out())]).ok).toBe(true)
    expect(parseWatches([{ ...watch('a', out()), color: 8 }]).ok).toBe(false)
    expect(parseWatches(Array.from({ length: 9 }, (_, i) => watch(`w${i}`, out()))).ok).toBe(false)
    expect(freeColor([watch('a', out(), 0), watch('b', out(), 2)])).toBe(1)
    expect(freeColor(Array.from({ length: 8 }, (_, i) => watch(`w${i}`, out(), i)))).toBeUndefined()
  })
})
