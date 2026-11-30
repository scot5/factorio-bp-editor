import { describe, expect, it } from 'vitest'
import { nextRandom, randomIndex } from './rng'
import { SignalTable, sortedIds, sumVecs, VecBuilder, vecEqual } from './signals'

describe('SignalTable', () => {
  it('interns signals; normal quality is no quality', () => {
    const t = new SignalTable()
    const a = t.intern({ type: 'item', name: 'iron-plate' })
    expect(t.intern({ type: 'item', name: 'iron-plate', quality: 'normal' })).toBe(a)
    const rare = t.intern({ type: 'item', name: 'iron-plate', quality: 'rare' })
    expect(rare).not.toBe(a)
    expect(t.intern({ type: 'fluid', name: 'iron-plate' })).not.toBe(a)
    expect(t.signal(a)).toEqual({ type: 'item', name: 'iron-plate' })
    expect(t.signal(rare)).toEqual({ type: 'item', name: 'iron-plate', quality: 'rare' })
    expect(t.find({ type: 'item', name: 'copper-plate' })).toBeUndefined()
    expect(t.size).toBe(3)
    expect(() => t.signal(9)).toThrow(RangeError)
  })
})

describe('signal vectors', () => {
  it('sums with wrap and drops zeros', () => {
    const v = new VecBuilder().add(1, 2147483647).add(1, 1).add(2, 5).add(2, -5).add(3, 0).build()
    expect([...v]).toEqual([[1, -2147483648]])
    expect([
      ...sumVecs([
        new Map([[1, 3]]),
        new Map([
          [1, -3],
          [2, 4]
        ])
      ])
    ]).toEqual([[2, 4]])
  })

  it('compares by content', () => {
    expect(
      vecEqual(
        new Map([
          [1, 2],
          [3, 4]
        ]),
        new Map([
          [3, 4],
          [1, 2]
        ])
      )
    ).toBe(true)
    expect(vecEqual(new Map([[1, 2]]), new Map([[1, 3]]))).toBe(false)
    expect(vecEqual(new Map([[1, 2]]), new Map())).toBe(false)
    expect(
      sortedIds(
        new Map([
          [5, 1],
          [2, 1],
          [9, 1]
        ])
      )
    ).toEqual([2, 5, 9])
  })
})

describe('rng', () => {
  it('is repeatable and uniform enough', () => {
    expect(nextRandom(42)).toEqual(nextRandom(42))
    let state = 7
    const counts = [0, 0, 0, 0]
    for (let i = 0; i < 4000; i++) {
      const r = randomIndex(state, 4)
      state = r.state
      counts[r.index]!++
    }
    for (const c of counts) expect(c).toBeGreaterThan(850)
    expect(nextRandom(1).value).toBeGreaterThanOrEqual(0)
    expect(nextRandom(1).value).toBeLessThan(1)
  })
})
