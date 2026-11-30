import { describe, expect, it } from 'vitest'
import type { SimFrame } from './protocol'
import {
  entityView,
  formatCount,
  LAMP_WHITE,
  lampColor,
  rangeOf,
  simView,
  tickStep,
  topSignal,
  valueAt
} from './view'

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
    watches: [],
    series: { replace: false, data: [] },
    manual: [],
    trains: [],
    events: [],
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
    expect(v.stopped).toBeNull()
  })

  it('shows the train stopped at each stop with its largest cargo', () => {
    const trains: SimFrame['trains'] = [
      {
        id: 3,
        phase: 'stopped',
        stop: 9,
        since: 2,
        cargo: [
          { signal: A, count: 5 },
          { signal: B, count: -40 }
        ],
        manual: false
      },
      { id: 4, phase: 'waiting', stop: 9, since: 2, cargo: [], manual: false },
      { id: 5, phase: 'leaving', stop: 10, since: 1, cargo: [], manual: false }
    ]
    const v = simView({ ...frame, trains }, [], { wires: false, states: true }, icon)
    expect([...v.stopped!]).toEqual([
      [9, { train: 3, cargo: { signal: B, count: -40 }, more: 1 }],
      [10, { train: 5, more: 0 }]
    ])
  })
})

describe('series helpers', () => {
  const points = { ticks: [0, 10, 20, 30], values: [1, 5, null, -3] }

  it('finds the value in force at a tick', () => {
    expect([-1, 0, 9, 10, 25, 99].map((t) => valueAt(points, t))).toEqual([
      undefined,
      1,
      1,
      5,
      null,
      -3
    ])
  })

  it('finds the range over a span, from the value in force at its start', () => {
    expect(rangeOf(points, 5, 15)).toEqual([1, 5])
    expect(rangeOf(points, 12, 19)).toEqual([5, 5])
    expect(rangeOf(points, 21, 25)).toBeUndefined()
    expect(rangeOf(points, 0, 99)).toEqual([-3, 5])
  })

  it('picks 1-2-5 tick steps', () => {
    expect(tickStep(60, 6)).toBe(10)
    expect(tickStep(1000, 6)).toBe(200)
    expect(tickStep(36000, 8)).toBe(5000)
    expect(tickStep(3, 10)).toBe(1)
  })
})
