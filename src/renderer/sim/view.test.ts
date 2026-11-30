import { describe, expect, it } from 'vitest'
import type { SimFrame } from './protocol'
import { entityView, formatCount, LAMP_WHITE, lampColor, simView, topSignal } from './view'

const A = { type: 'virtual', name: 'signal-A' }
const B = { type: 'virtual', name: 'signal-B' }

describe('formatCount', () => {
  it('keeps small numbers and shortens large ones', () => {
    expect(formatCount(0)).toBe('0')
    expect(formatCount(-999)).toBe('-999')
    expect(formatCount(1000)).toBe('1k')
    expect(formatCount(1290)).toBe('1.2k')
    expect(formatCount(12_345)).toBe('12k')
    expect(formatCount(-3_456_789)).toBe('-3.4M')
    expect(formatCount(2_147_483_647)).toBe('2.1G')
    expect(formatCount(-2_147_483_648)).toBe('-2.1G')
  })
})

describe('topSignal', () => {
  it('picks the largest absolute value, the first on a tie', () => {
    expect(topSignal([])).toBeUndefined()
    expect(
      topSignal([
        { signal: A, count: 5 },
        { signal: B, count: -7 }
      ])?.signal
    ).toBe(B)
    expect(
      topSignal([
        { signal: A, count: 5 },
        { signal: B, count: -5 }
      ])?.signal
    ).toBe(A)
  })
})

describe('lampColor', () => {
  it('is undefined for non-lamps, null when off, and follows the colour mode', () => {
    expect(lampColor({ enabled: true })).toBeUndefined()
    expect(lampColor({ on: false })).toBeNull()
    expect(lampColor({ on: true })).toBe(LAMP_WHITE)
    expect(lampColor({ on: true, color: { r: 255, g: 128, b: 1 } })).toBe(0xff8001)
    expect(lampColor({ on: true, colorSignal: { type: 'virtual', name: 'signal-red' } })).toBe(
      0xff2020
    )
  })
})

describe('entityView', () => {
  it('collects the lamp, the enabled mark and the badge', () => {
    expect(
      entityView({
        entity: 1,
        red: [],
        green: [],
        output: [
          { signal: A, count: 3 },
          { signal: B, count: 40 }
        ],
        state: { enabled: false, on: false }
      })
    ).toEqual({ lamp: null, enabled: false, badge: { signal: B, count: 40, more: 1 } })
    expect(entityView({ entity: 1, red: [], green: [], output: [] })).toEqual({})
  })
})

describe('simView', () => {
  const frame: SimFrame = {
    kind: 'frame',
    session: 's',
    tick: 7,
    historyStart: 0,
    head: 7,
    running: false,
    speed: 1,
    replayed: false,
    edits: [],
    breakpoints: [],
    log: [],
    logReplace: false,
    active: [1],
    nets: [],
    entities: [{ entity: 4, red: [], green: [], output: [{ signal: A, count: 2 }] }]
  }
  const icon = (): null => null

  it('marks the wires of active networks and maps entities', () => {
    const v = simView(frame, [0, 1, -1, 1], { wires: true, states: true }, icon)
    expect(v.tick).toBe(7)
    expect([...v.activeWires!]).toEqual([1, 3])
    expect(v.entities!.get(4)).toEqual({ badge: { signal: A, count: 2, more: 0 } })
  })

  it('leaves out the overlays that are off', () => {
    const v = simView(frame, [1], { wires: false, states: false }, icon)
    expect(v.activeWires).toBeNull()
    expect(v.entities).toBeNull()
  })
})
