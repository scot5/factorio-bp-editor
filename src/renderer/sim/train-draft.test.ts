import { describe, expect, it } from 'vitest'
import { parseScenario, type Scenario } from '@core/sim'
import { rowId } from './scenario-draft'
import {
  entryChoice,
  withEntryChoice,
  arrivalText,
  arrivalToDraft,
  draftToArrival,
  draftToTrain,
  leaveListText,
  newArrivalDraft,
  newLeaveDraft,
  newTrainDraft,
  renamed,
  trainStatus,
  trainText,
  trainToDraft,
  type Arrival
} from './train-draft'

const IRON = { type: 'item', name: 'iron-plate' }
const row = (key: string, count = '1'): { id: number; key: string; count: string } => ({
  id: rowId(),
  key,
  count
})

describe('trains', () => {
  it('make a train from the form and back', () => {
    const d = {
      ...newTrainDraft(3),
      name: ' Ore ',
      cargo: [row('iron-plate', '40')],
      capacity: '4000'
    }
    const result = draftToTrain(d, [1, 2])
    expect(result).toEqual({
      ok: true,
      value: { id: 3, name: 'Ore', cargo: [{ signal: IRON, count: 40 }], capacity: 4000 }
    })
    if (!result.ok) return
    expect(draftToTrain(trainToDraft(result.value), [])).toEqual(result)
    expect(trainText(result.value)).toBe('#3 Ore: [item=iron-plate] 40, holds 4,000')
  })

  it('explain what is wrong', () => {
    expect(draftToTrain(newTrainDraft(0), [])).toMatchObject({ ok: false })
    expect(draftToTrain(newTrainDraft(2), [2])).toEqual({
      ok: false,
      message: 'Train #2 already exists.'
    })
    expect(draftToTrain({ ...newTrainDraft(1), capacity: '0' }, [])).toMatchObject({ ok: false })
  })
})

describe('arrivals', () => {
  it('make an arrival with every kind of leave condition, and back', () => {
    const d = newArrivalDraft(1, 'Iron Unload', 60)
    d.stop = '12'
    d.travel = '300'
    d.approach = '20'
    d.leave = [
      { ...newLeaveDraft('time'), ticks: '600' },
      {
        ...newLeaveDraft('item'),
        join: 'and',
        first: row('iron-plate'),
        comparator: '≥',
        constant: '4000'
      },
      {
        ...newLeaveDraft('circuit'),
        join: 'or',
        first: row('virtual/signal-G'),
        constant: '',
        second: row('virtual/signal-H')
      },
      { ...newLeaveDraft('inactivity'), join: 'or', ticks: '120' },
      { ...newLeaveDraft('full'), join: 'and' },
      { ...newLeaveDraft('empty'), join: 'or' },
      { ...newLeaveDraft('fluid'), first: row('fluid/water'), comparator: '<', constant: '10' },
      { ...newLeaveDraft('manual'), join: 'or' }
    ]
    d.load = true
    d.perTick = [row('iron-plate', '-50')]
    d.min = '0'
    const result = draftToArrival(d)
    if (!result.ok) throw new Error(result.message)
    const a = result.value
    expect(a).toMatchObject({
      train: 1,
      station: 'Iron Unload',
      stop: { entity: 12 },
      tick: 60,
      travel: 300,
      approach: 20,
      load: { perTick: [{ signal: IRON, count: -50 }], min: 0 }
    })
    expect(a.leave[0]).toEqual({ kind: 'time', ticks: 600 })
    expect(a.leave[1]).toEqual({
      kind: 'item',
      condition: { first_signal: IRON, comparator: '≥', constant: 4000 },
      compare_type: 'and'
    })
    expect(a.leave[2]).toEqual({
      kind: 'circuit',
      condition: {
        first_signal: { type: 'virtual', name: 'signal-G' },
        comparator: '≥',
        second_signal: { type: 'virtual', name: 'signal-H' }
      },
      compare_type: 'or'
    })
    // The scenario schema takes what the form makes.
    expect(
      parseScenario({
        version: 1,
        id: 'x',
        name: 'X',
        seed: 0,
        trains: [{ id: 1, cargo: [] }],
        arrivals: [a]
      }).ok
    ).toBe(true)
    expect(draftToArrival(arrivalToDraft(a))).toEqual(result)
  })

  it('explain what is wrong', () => {
    const d = newArrivalDraft(1, 'Iron', 0)
    expect(draftToArrival({ ...d, station: ' ' })).toEqual({
      ok: false,
      message: 'Name the station it goes to.'
    })
    expect(draftToArrival({ ...d, approach: '0' })).toMatchObject({ ok: false })
    expect(draftToArrival({ ...d, leave: [newLeaveDraft('item')] })).toEqual({
      ok: false,
      message: 'A count condition needs a signal.'
    })
    expect(
      draftToArrival({
        ...d,
        leave: [{ ...newLeaveDraft('item'), first: row('iron-plate'), constant: '' }]
      })
    ).toEqual({ ok: false, message: 'Compare with a number or a second signal.' })
  })

  it('read as text, AND binding before OR', () => {
    const a: Arrival = {
      train: 2,
      station: 'Iron',
      tick: 600,
      travel: 30,
      approach: 1,
      entering: 0,
      leave: [
        { kind: 'time', ticks: 60 },
        { kind: 'full', compare_type: 'and' },
        { kind: 'manual', compare_type: 'or' }
      ]
    }
    expect(arrivalText(a, 'Ore')).toBe(
      'tick 600: #2 Ore to Iron, 30 ticks on the way; leaves 60 ticks passed and full or Leave clicked'
    )
    expect(leaveListText([])).toBe('at once')
  })
})

describe('trainStatus', () => {
  it('says what a train is doing', () => {
    const base = { id: 1, since: 0, cargo: [], manual: false, station: 'Iron' }
    expect(trainStatus({ ...base, phase: 'held', held: 'full' })).toBe(
      'held for Iron: no free slot'
    )
    expect(trainStatus({ ...base, phase: 'stopped', since: 1200 })).toBe(
      'stopped at Iron since tick 1,200'
    )
    expect(trainStatus({ ...base, phase: 'travelling' })).toBe('on the way to Iron')
  })
})

describe('slot stops and renamed trains', () => {
  it('keep a slot stop when the form is saved unchanged', () => {
    const a: Arrival = {
      train: 1,
      station: 'Iron',
      stop: { slot: 'unload' },
      tick: 0,
      travel: 0,
      approach: 1,
      entering: 0,
      leave: []
    }
    expect(draftToArrival(arrivalToDraft(a))).toEqual({ ok: true, value: a })
    expect(arrivalText(a)).toContain('(slot unload)')
  })

  it('carry arrivals and saved Leave clicks to a new train id', () => {
    const base = parseScenario({ version: 1, id: 'x', name: 'X', seed: 0 })
    if (!base.ok) throw new Error(base.message)
    const s: Scenario = {
      ...base.scenario,
      trains: [{ id: 4, cargo: [] }],
      arrivals: [
        { train: 4, station: 'Iron', tick: 0, travel: 0, approach: 1, entering: 0, leave: [] },
        { train: 5, station: 'Iron', tick: 0, travel: 0, approach: 1, entering: 0, leave: [] }
      ],
      overrides: [
        { tick: 3, target: { leave: 4 }, signals: null },
        { tick: 4, target: { leave: 9 }, signals: null }
      ]
    }
    const next = renamed(s, 4, 7)
    expect(next.arrivals.map((a) => a.train)).toEqual([7, 5])
    expect(next.overrides.map((o) => o.target)).toEqual([{ leave: 7 }, { leave: 9 }])
    expect(renamed(s, 4, 4)).toBe(s)
  })
})

describe('entry signal choices', () => {
  it('set, switch off and go back to the guess', () => {
    const parsed = parseScenario({ version: 1, id: 'x', name: 'X', seed: 0 })
    if (!parsed.ok) throw new Error(parsed.message)
    const s = parsed.scenario
    expect(entryChoice(s, 3)).toBe('guess')
    const chosen = withEntryChoice(s, 3, 7)
    expect(chosen.entrySignals).toEqual([{ stop: { entity: 3 }, signal: { entity: 7 } }])
    expect(entryChoice(chosen, 3)).toBe(7)
    const off = withEntryChoice(chosen, 3, 'none')
    expect(off.entrySignals).toEqual([{ stop: { entity: 3 }, signal: null }])
    expect(entryChoice(off, 3)).toBe('none')
    expect(withEntryChoice(off, 3, 'guess').entrySignals).toEqual([])
  })
})
