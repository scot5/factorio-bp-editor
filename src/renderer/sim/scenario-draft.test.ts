import { describe, expect, it } from 'vitest'
import { parseScenario, type Scenario, type Track } from '@core/sim'
import {
  applyPart,
  draftToTrack,
  newTrackDraft,
  overrideText,
  rowsOnSignal,
  signalRow,
  trackOnSignal,
  trackText,
  trackToDraft,
  type TrackDraft
} from './scenario-draft'

const IRON = { type: 'item', name: 'iron-plate' }
const A = { type: 'virtual', name: 'signal-A' }
const iron = (count: string): TrackDraft['signals'][number] => ({ id: 0, key: 'iron-plate', count })

describe('draftToTrack', () => {
  it('makes each track kind', () => {
    const d = newTrackDraft('constant', [
      iron('20'),
      { id: 0, key: 'virtual/signal-A', count: '-3' }
    ])
    expect(draftToTrack(d)).toEqual({
      ok: true,
      value: {
        kind: 'constant',
        signals: [
          { signal: IRON, count: 20 },
          { signal: A, count: -3 }
        ]
      }
    })
    expect(
      draftToTrack({
        ...d,
        kind: 'keyframes',
        interpolate: 'linear',
        frames: [
          { id: 0, tick: '0', signals: [iron('0')] },
          { id: 1, tick: '60', signals: [iron('100')] }
        ]
      })
    ).toMatchObject({ ok: true, value: { kind: 'keyframes', interpolate: 'linear' } })
    expect(draftToTrack({ ...d, kind: 'periodic', period: '120' })).toMatchObject({
      ok: true,
      value: { kind: 'periodic', period: 120 }
    })
    expect(draftToTrack({ ...d, kind: 'pulse', ticks: '10, 20 30' })).toMatchObject({
      ok: true,
      value: { kind: 'pulse', ticks: [10, 20, 30] }
    })
    expect(
      draftToTrack({
        ...newTrackDraft('rate', [iron('5')]),
        max: '500',
        whileEntity: '3',
        whileState: 'enabled',
        whileTo: 'true'
      })
    ).toEqual({
      ok: true,
      value: {
        kind: 'rate',
        start: [],
        perTick: [{ signal: IRON, count: 5 }],
        while: { kind: 'state', entity: { entity: 3 }, state: 'enabled', to: true },
        max: 500
      }
    })
  })

  it('explains what is wrong', () => {
    expect(draftToTrack(newTrackDraft('constant', [iron('x')]))).toMatchObject({ ok: false })
    expect(
      draftToTrack(newTrackDraft('constant', [{ id: 0, key: ' ', count: '1' }]))
    ).toMatchObject({
      ok: false
    })
    expect(draftToTrack({ ...newTrackDraft('periodic'), period: '0' })).toMatchObject({ ok: false })
    expect(draftToTrack({ ...newTrackDraft('pulse'), ticks: '1, -2' })).toMatchObject({ ok: false })
    expect(draftToTrack({ ...newTrackDraft('rate'), min: '1.5' })).toMatchObject({ ok: false })
    expect(draftToTrack({ ...newTrackDraft('rate'), whileEntity: 'lamp' })).toMatchObject({
      ok: false
    })
  })
})

describe('trackToDraft', () => {
  it('round-trips every kind, keeping a while the form cannot show', () => {
    const tracks: Track[] = [
      { kind: 'constant', signals: [{ signal: { ...IRON, quality: 'rare' }, count: 2 }] },
      { kind: 'keyframes', frames: [{ tick: 5, signals: [] }], interpolate: 'hold' },
      { kind: 'periodic', period: 60, frames: [{ tick: 0, signals: [{ signal: A, count: 1 }] }] },
      { kind: 'pulse', ticks: [1, 2], signals: [{ signal: A, count: 1 }] },
      {
        kind: 'rate',
        start: [{ signal: IRON, count: 1 }],
        perTick: [],
        min: 0,
        while: { kind: 'all', of: [] }
      }
    ]
    for (const t of tracks) expect(draftToTrack(trackToDraft(t))).toEqual({ ok: true, value: t })
  })
})

describe('texts', () => {
  it('describe tracks and overrides', () => {
    expect(trackText({ kind: 'constant', signals: [] })).toBe('nothing')
    expect(trackText({ kind: 'pulse', ticks: [3], signals: [{ signal: IRON, count: 1000 }] })).toBe(
      '[item=iron-plate] 1,000 on 1 tick'
    )
    expect(trackText({ kind: 'periodic', period: 60, frames: [] })).toBe('0 frames every 60 ticks')
    expect(
      overrideText(
        {
          tick: 6,
          target: { entity: { entity: 1 }, reading: 'contents' },
          signals: [{ signal: IRON, count: 20 }]
        },
        () => 'Iron chest'
      )
    ).toBe('tick 6: Iron chest #1 contents = [item=iron-plate] 20')
    expect(
      overrideText({
        tick: 9,
        target: { network: { entity: { entity: 2 }, connector: 1 } },
        signals: null
      })
    ).toBe('tick 9: the network at #2 connector 1 cleared')
    expect(signalRow(A, 4)).toMatchObject({ key: 'virtual/signal-A', count: '4' })
  })
})

describe('rowsOnSignal', () => {
  const C = { type: 'virtual', name: 'signal-C' }
  const c = (count: string): TrackDraft['signals'][number] => ({
    id: 5,
    key: 'virtual/signal-C',
    count
  })

  it('keeps the row on the signal, or none', () => {
    expect(rowsOnSignal([iron('4'), c('2')], C, false)).toEqual([c('2')])
    expect(rowsOnSignal([iron('4')], C, false)).toEqual([])
    expect(rowsOnSignal([], C, true)).toEqual([])
  })

  it('sums every row onto the signal, as the simulator does', () => {
    expect(rowsOnSignal([iron('4'), c('2')], C, true)).toEqual([c('6')])
    expect(rowsOnSignal([iron('4')], C, true)).toEqual([
      { id: 0, key: 'virtual/signal-C', count: '4' }
    ])
    // A count that is not a number keeps the rows, for the form to report.
    expect(rowsOnSignal([iron('x'), c('2')], C, true)).toEqual([iron('x'), c('2')])
    // Counts add up as the simulator adds them: wrapped to 32 bits.
    expect(rowsOnSignal([iron('2147483647'), c('1')], C, true)).toEqual([c('-2147483648')])
  })

  it('matches quality, and covers every list of a track', () => {
    const rare = { ...c('3'), quality: 'rare' }
    expect(rowsOnSignal([rare], { ...C, quality: 'rare' }, false)).toEqual([rare])
    expect(rowsOnSignal([rare], C, false)).toEqual([])
    // Normal quality is no quality.
    expect(rowsOnSignal([{ ...c('3'), quality: 'normal' }], C, false)).toMatchObject([
      { count: '3' }
    ])
    const d = trackOnSignal({ ...newTrackDraft('rate', [iron('1')]), start: [iron('7')] }, C, true)
    expect(d.perTick).toMatchObject([{ key: 'virtual/signal-C', count: '1' }])
    expect(d.start).toEqual([{ id: 0, key: 'virtual/signal-C', count: '7' }])
    expect(d.frames[0]!.signals[0]).toMatchObject({ key: 'virtual/signal-C', count: '1' })
  })
})

describe('signal keys', () => {
  it('reject a type without a name', () => {
    expect(
      draftToTrack(newTrackDraft('constant', [{ id: 0, key: 'virtual/', count: '1' }]))
    ).toEqual({
      ok: false,
      message: 'virtual/ is not a complete signal.'
    })
  })
})

describe('applyPart', () => {
  const track: Track = { kind: 'constant', signals: [] }
  const scenario = (): Scenario => {
    const parsed = parseScenario({
      version: 1,
      id: 's',
      name: 'S',
      seed: 0,
      sources: ['a', 'b', 'c'].map((n, i) => ({
        target: { entity: i + 1 },
        reading: 'contents',
        track: { kind: 'constant', signals: [{ signal: { type: 'item', name: n }, count: 1 }] }
      }))
    })
    if (!parsed.ok) throw new Error(parsed.message)
    return parsed.scenario
  }

  it('replaces the row it was opened on, found by identity', () => {
    const s = scenario()
    const b = s.sources[1]!
    // Row A is removed while B's form is open: C must stay.
    const without = { ...s, sources: s.sources.filter((_, i) => i !== 0) }
    const out = applyPart(
      without,
      { part: 'source', scenario: 's', original: b, entity: 9, reading: 'contents' },
      track
    )
    expect(
      typeof out !== 'string' &&
        out.sources.map((x) => ('entity' in x.target ? x.target.entity : 0))
    ).toEqual([9, 3])
  })

  it('refuses a row that is gone, and appends a new one', () => {
    const s = scenario()
    const gone = { ...s.sources[0]! }
    expect(
      applyPart(
        s,
        { part: 'source', scenario: 's', original: gone, entity: 1, reading: 'contents' },
        track
      )
    ).toBe('This source was removed meanwhile.')
    const out = applyPart(s, { part: 'injection', scenario: 's', entity: 2, connector: 1 }, track)
    expect(typeof out !== 'string' && out.injections).toHaveLength(1)
  })
})
