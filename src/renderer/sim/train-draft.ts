import { signalTag } from '@core/analysis'
import { signalKey, signalOfKey } from '@core/edit'
import { heldText, type Scenario, type SignalId } from '@core/sim'
import type { TrainFrame } from './protocol'
import {
  int,
  optionalInt,
  plural,
  rowId,
  rows,
  signalsOf,
  signalsText,
  TICK_MAX,
  type Result,
  type SignalRow
} from './scenario-draft'

/**
 * The forms for a scenario's trains and arrivals
 * (docs/spec/09-circuit-debugger.md § Trains): typed text and back. The
 * scenario schema checks the result again in the worker.
 */

export type TrainDef = Scenario['trains'][number]
export type Arrival = Scenario['arrivals'][number]
export type LeaveCondition = Arrival['leave'][number]
export type LeaveKind = LeaveCondition['kind']

export const LEAVE_KINDS: readonly [LeaveKind, string][] = [
  ['time', 'time passed'],
  ['inactivity', 'inactivity'],
  ['full', 'cargo full'],
  ['empty', 'cargo empty'],
  ['item', 'item count'],
  ['fluid', 'fluid count'],
  ['circuit', 'circuit condition'],
  ['manual', 'Leave clicked']
]

export const COMPARATORS = ['<', '>', '=', '≥', '≤', '≠'] as const

export interface TrainDraft {
  id: string
  name: string
  cargo: SignalRow[]
  capacity: string
}

export interface LeaveDraft {
  /** Identifies the row in the form (React keys). */
  row: number
  kind: LeaveKind
  /** How it joins the condition before it. */
  join: 'and' | 'or'
  ticks: string
  /** item, fluid and circuit: the signal compared (a `SignalRow`; its count is not used). */
  first: SignalRow
  comparator: string
  /** A number, or empty to compare with `second`. */
  constant: string
  second: SignalRow
}

export interface ArrivalDraft {
  train: string
  station: string
  /** A stop's `entity_number`, `slot:<id>` for a shared scenario's slot, or empty for any stop of the station. */
  stop: string
  tick: string
  travel: string
  approach: string
  /** "Starts entering station": ticks before it stops that it passes the entry signal. */
  entering: string
  leave: LeaveDraft[]
  load: boolean
  perTick: SignalRow[]
  min: string
  max: string
}

const blankSignal = (): SignalRow => ({ id: rowId(), key: '', count: '0' })

const signalRowOf = (s: SignalId | undefined): SignalRow =>
  s
    ? {
        id: rowId(),
        key: signalKey(s.type, s.name),
        ...(s.quality ? { quality: s.quality } : {}),
        count: '0'
      }
    : blankSignal()

export const newTrainDraft = (id: number): TrainDraft => ({
  id: String(id),
  name: '',
  cargo: [],
  capacity: ''
})

export const trainToDraft = (t: TrainDef): TrainDraft => ({
  id: String(t.id),
  name: t.name ?? '',
  cargo: rows(t.cargo),
  capacity: t.capacity === undefined ? '' : String(t.capacity)
})

/** The train a draft describes; `taken` lists the ids other trains use. */
export function draftToTrain(d: TrainDraft, taken: readonly number[]): Result<TrainDef> {
  const id = int(d.id, 1)
  if (id === undefined)
    return { ok: false, message: 'The train id must be a whole number, 1 or more.' }
  if (taken.includes(id)) return { ok: false, message: `Train #${id} already exists.` }
  const cargo = signalsOf(d.cargo)
  if (!cargo.ok) return cargo
  const capacity = d.capacity.trim() ? int(d.capacity, 1) : undefined
  if (d.capacity.trim() && capacity === undefined)
    return { ok: false, message: 'The capacity must be a whole number, 1 or more.' }
  const name = d.name.trim()
  return {
    ok: true,
    value: {
      id,
      ...(name ? { name } : {}),
      cargo: cargo.value,
      ...(capacity === undefined ? {} : { capacity })
    }
  }
}

export const newLeaveDraft = (kind: LeaveKind = 'time'): LeaveDraft => ({
  row: rowId(),
  kind,
  join: 'or',
  ticks: '600',
  first: blankSignal(),
  comparator: '≥',
  constant: '0',
  second: blankSignal()
})

export function leaveToDraft(c: LeaveCondition): LeaveDraft {
  const d = newLeaveDraft(c.kind)
  d.join = c.compare_type ?? 'or'
  if ('ticks' in c) d.ticks = String(c.ticks)
  if ('condition' in c) {
    const cond = c.condition
    d.first = signalRowOf(cond.first_signal)
    d.comparator = cond.comparator ?? '<'
    d.second = signalRowOf(cond.second_signal)
    d.constant = cond.second_signal ? '' : String(cond.constant ?? 0)
  }
  return d
}

function signalOf(row: SignalRow): SignalId | undefined {
  const key = row.key.trim()
  if (!key) return undefined
  const { type, name } = signalOfKey(key)
  return name ? { type, name, ...(row.quality ? { quality: row.quality } : {}) } : undefined
}

function draftToLeave(d: LeaveDraft, first: boolean): Result<LeaveCondition> {
  const join = first ? {} : { compare_type: d.join }
  if (d.kind === 'time' || d.kind === 'inactivity') {
    const ticks = int(d.ticks, 0, TICK_MAX)
    if (ticks === undefined)
      return { ok: false, message: 'Wait times must be whole numbers of ticks, 0 or more.' }
    return { ok: true, value: { kind: d.kind, ticks, ...join } }
  }
  if (d.kind === 'full' || d.kind === 'empty' || d.kind === 'manual')
    return { ok: true, value: { kind: d.kind, ...join } }
  const firstSignal = signalOf(d.first)
  if (!firstSignal) return { ok: false, message: 'A count condition needs a signal.' }
  const comparator = COMPARATORS.find((c) => c === d.comparator) ?? '<'
  const second = signalOf(d.second)
  const constant = d.constant.trim() ? int(d.constant) : undefined
  if (d.constant.trim() && constant === undefined)
    return { ok: false, message: 'The compared value must be a whole number.' }
  if (constant === undefined && !second)
    return { ok: false, message: 'Compare with a number or a second signal.' }
  return {
    ok: true,
    value: {
      kind: d.kind,
      condition: {
        first_signal: firstSignal,
        comparator,
        ...(constant === undefined ? { second_signal: second } : { constant })
      },
      ...join
    }
  }
}

/** How a slot stop is kept in `ArrivalDraft.stop`, so saving the form does not drop it. */
export const SLOT_PREFIX = 'slot:'

function stopField(stop: Arrival['stop']): string {
  if (!stop) return ''
  return 'entity' in stop ? String(stop.entity) : SLOT_PREFIX + stop.slot
}

function stopOf(text: string): Result<Arrival['stop']> {
  const t = text.trim()
  if (!t) return { ok: true, value: undefined }
  if (t.startsWith(SLOT_PREFIX)) return { ok: true, value: { slot: t.slice(SLOT_PREFIX.length) } }
  const entity = int(t, 1)
  return entity === undefined
    ? { ok: false, message: 'Pick a stop.' }
    : { ok: true, value: { entity } }
}

export const newArrivalDraft = (train: number, station: string, tick: number): ArrivalDraft => ({
  train: String(train),
  station,
  stop: '',
  tick: String(tick),
  travel: '0',
  approach: '10',
  entering: '10',
  leave: [newLeaveDraft('time')],
  load: false,
  perTick: [],
  min: '',
  max: ''
})

export const arrivalToDraft = (a: Arrival): ArrivalDraft => ({
  train: String(a.train),
  station: a.station,
  stop: stopField(a.stop),
  tick: String(a.tick),
  travel: String(a.travel),
  approach: String(a.approach),
  entering: String(a.entering),
  leave: a.leave.map(leaveToDraft),
  load: a.load !== undefined,
  perTick: rows(a.load?.perTick ?? []),
  min: a.load?.min === undefined ? '' : String(a.load.min),
  max: a.load?.max === undefined ? '' : String(a.load.max)
})

function ticksOf(
  d: ArrivalDraft
): Result<{ tick: number; travel: number; approach: number; entering: number }> {
  const tick = int(d.tick, 0, TICK_MAX)
  const travel = int(d.travel, 0, TICK_MAX)
  const approach = int(d.approach, 1, TICK_MAX)
  const entering = int(d.entering, 0, TICK_MAX)
  if (tick === undefined || travel === undefined || entering === undefined)
    return {
      ok: false,
      message: 'The tick, travel and entering times must be whole numbers, 0 or more.'
    }
  if (approach === undefined)
    return { ok: false, message: 'The wait before moving in must be a whole number, 1 or more.' }
  return { ok: true, value: { tick, travel, approach, entering } }
}

function loadOf(d: ArrivalDraft): Result<Arrival['load']> {
  if (!d.load) return { ok: true, value: undefined }
  const perTick = signalsOf(d.perTick)
  if (!perTick.ok) return perTick
  const min = optionalInt(d.min, 'Min')
  if (!min.ok) return min
  const max = optionalInt(d.max, 'Max')
  if (!max.ok) return max
  return {
    ok: true,
    value: {
      perTick: perTick.value,
      ...(min.value === undefined ? {} : { min: min.value }),
      ...(max.value === undefined ? {} : { max: max.value })
    }
  }
}

/** The arrival a draft describes, or why it cannot be made. */
export function draftToArrival(d: ArrivalDraft): Result<Arrival> {
  const train = int(d.train, 1)
  if (train === undefined) return { ok: false, message: 'Pick a train.' }
  const station = d.station
  if (!station.trim()) return { ok: false, message: 'Name the station it goes to.' }
  const stop = stopOf(d.stop)
  if (!stop.ok) return stop
  const ticks = ticksOf(d)
  if (!ticks.ok) return ticks
  const leave: LeaveCondition[] = []
  for (const [i, c] of d.leave.entries()) {
    const parsed = draftToLeave(c, i === 0)
    if (!parsed.ok) return parsed
    leave.push(parsed.value)
  }
  const load = loadOf(d)
  if (!load.ok) return load
  return {
    ok: true,
    value: {
      train,
      station,
      ...(stop.value ? { stop: stop.value } : {}),
      ...ticks.value,
      leave,
      ...(load.value ? { load: load.value } : {})
    }
  }
}

export /** A new train id carries the train's arrivals and saved Leave clicks with it. */
function renamed(s: Scenario, from: number | undefined, to: number): Scenario {
  if (from === undefined || from === to) return s
  return {
    ...s,
    arrivals: s.arrivals.map((a) => (a.train === from ? { ...a, train: to } : a)),
    overrides: s.overrides.map((o) =>
      'leave' in o.target && o.target.leave === from ? { ...o, target: { leave: to } } : o
    )
  }
}

// --- Text -------------------------------------------------------------------

/** A train in a few words, as rich text: "#1 Ore train: [item=iron-plate] 40". */
export function trainText(t: TrainDef): string {
  const name = t.name ? ` ${t.name}` : ''
  const capacity = t.capacity === undefined ? '' : `, holds ${t.capacity.toLocaleString('en')}`
  return `#${t.id}${name}: ${signalsText(t.cargo)}${capacity}`
}

function conditionText(c: Extract<LeaveCondition, { condition: unknown }>): string {
  const cond = c.condition
  const first = cond.first_signal ? signalTag(cond.first_signal) : '?'
  const right = cond.second_signal
    ? signalTag(cond.second_signal)
    : (cond.constant ?? 0).toLocaleString('en')
  return `${c.kind} ${first} ${cond.comparator ?? '<'} ${right}`
}

/** A leave condition as rich text. */
export function leaveText(c: LeaveCondition): string {
  switch (c.kind) {
    case 'time':
      return `${plural(c.ticks, 'tick')} passed`
    case 'inactivity':
      return `${plural(c.ticks, 'tick')} inactive`
    case 'full':
      return 'full'
    case 'empty':
      return 'empty'
    case 'manual':
      return 'Leave clicked'
    default:
      return conditionText(c)
  }
}

/** The leave conditions joined as the game reads them ("and" binds before "or"). */
export function leaveListText(list: readonly LeaveCondition[]): string {
  if (list.length === 0) return 'at once'
  return list.map((c, i) => (i === 0 ? '' : ` ${c.compare_type ?? 'or'} `) + leaveText(c)).join('')
}

function stopText(stop: NonNullable<Arrival['stop']>): string {
  return 'entity' in stop ? `stop #${stop.entity}` : `slot ${stop.slot}`
}

/** An arrival in a few words, as rich text. */
export function arrivalText(a: Arrival, trainName?: string): string {
  const train = trainName ? `#${a.train} ${trainName}` : `#${a.train}`
  const stop = a.stop ? ' (' + stopText(a.stop) + ')' : ''
  const travel = a.travel ? `, ${plural(a.travel, 'tick')} on the way` : ''
  return `tick ${a.tick.toLocaleString('en')}: ${train} to ${a.station}${stop}${travel}; leaves ${leaveListText(a.leave)}`
}

/** What a train is doing, as rich text. */
export function trainStatus(t: TrainFrame): string {
  const at = t.station ?? ''
  switch (t.phase) {
    case 'idle':
      return 'idle'
    case 'held':
      return `held for ${at}: ${t.held ? heldText(t.held) : ''}`
    case 'travelling':
      return `on the way to ${at}`
    case 'waiting':
      return `waiting for ${at}`
    case 'stopped':
      return `stopped at ${at} since tick ${t.since.toLocaleString('en')}`
    case 'leaving':
      return `leaving ${at}`
  }
}

/** A stop's entry signal in the scenario form: the guess, none, or a chosen signal's `entity_number`. */
export type EntryChoice = 'guess' | 'none' | number

export function entryChoice(s: Scenario, stop: number): EntryChoice {
  const c = s.entrySignals.find((x) => 'entity' in x.stop && x.stop.entity === stop)
  if (!c) return 'guess'
  if (c.signal === null) return 'none'
  return 'entity' in c.signal ? c.signal.entity : 'guess'
}

/** The scenario with a stop's entry signal set; 'guess' removes the choice. */
export function withEntryChoice(s: Scenario, stop: number, choice: EntryChoice): Scenario {
  const rest = s.entrySignals.filter((x) => !('entity' in x.stop && x.stop.entity === stop))
  if (choice === 'guess') return { ...s, entrySignals: rest }
  const signal = choice === 'none' ? null : { entity: choice }
  return { ...s, entrySignals: [...rest, { stop: { entity: stop }, signal }] }
}
