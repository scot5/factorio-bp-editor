import { signalTag } from '@core/analysis'
import { signalKey, signalOfKey } from '@core/edit'
import {
  add,
  placeText,
  STATE_KINDS,
  type Override,
  type ReadingKind,
  type Scenario,
  type SignalId,
  type SignalValue,
  type SimCondition,
  type Track
} from '@core/sim'

/**
 * The scenario editor's forms (docs/spec/09-circuit-debugger.md § Scenarios):
 * tracks and signal lists as typed text, and back. The scenario schema checks
 * the result again in the worker.
 */

/** A signal row: the picker key (`signalKey`), its quality and the count as typed. */
export interface SignalRow {
  /** Identifies the row in the form (React keys). */
  id: number
  key: string
  quality?: string
  count: string
}

export interface FrameRow {
  id: number
  tick: string
  signals: SignalRow[]
}

export type TrackKind = Track['kind']

export interface TrackDraft {
  kind: TrackKind
  /** constant and pulse */
  signals: SignalRow[]
  /** keyframes and periodic */
  frames: FrameRow[]
  interpolate: 'hold' | 'linear'
  period: string
  /** pulse: ticks separated by commas or spaces */
  ticks: string
  /** rate */
  start: SignalRow[]
  perTick: SignalRow[]
  min: string
  max: string
  /** rate: "while entity N's state holds"; an empty entity means no condition. */
  whileEntity: string
  whileState: string
  whileTo: 'any' | 'true' | 'false'
  /** A `while` the form cannot show (a compare or a group): kept as it is. */
  whileOther?: SimCondition
}

export const TRACK_KINDS: readonly [TrackKind, string][] = [
  ['constant', 'constant'],
  ['keyframes', 'keyframes'],
  ['periodic', 'repeating'],
  ['pulse', 'pulses'],
  ['rate', 'rate']
]

let lastRowId = 0

/** A fresh id for a form row. */
export const rowId = (): number => ++lastRowId

export const signalRow = (signal: SignalId, count: number): SignalRow => ({
  id: rowId(),
  key: signalKey(signal.type, signal.name),
  ...(signal.quality ? { quality: signal.quality } : {}),
  count: String(count)
})

/**
 * The rows as at most one row on `signal`, the one signal a reading outputs
 * on: the row already on it, or with `sum` the sum of every row, as the
 * simulator adds a source's values onto that signal.
 */
export function rowsOnSignal(
  rows: readonly SignalRow[],
  signal: SignalId,
  sum: boolean
): SignalRow[] {
  const key = signalKey(signal.type, signal.name)
  const quality = qualityOf(signal.quality)
  const on = rows.find((r) => r.key === key && qualityOf(r.quality) === quality)
  let count = on?.count
  if (sum && rows.length > 0 && !(rows.length === 1 && on)) {
    const counts = rows.map((r) => int(r.count))
    // A count that is not a number stays, so saving the form reports it.
    if (counts.includes(undefined)) return [...rows]
    count = String((counts as number[]).reduce((a, b) => add(a, b), 0))
  }
  if (count === undefined) return []
  return [{ id: on?.id ?? rows[0]?.id ?? rowId(), key, ...(quality ? { quality } : {}), count }]
}

/** Normal quality and none are the same signal. */
const qualityOf = (q: string | undefined): string | undefined =>
  q && q !== 'normal' ? q : undefined

/** Every signal list of a track draft as `rowsOnSignal` makes it. */
export function trackOnSignal(d: TrackDraft, signal: SignalId, sum: boolean): TrackDraft {
  const on = (rows: readonly SignalRow[]): SignalRow[] => rowsOnSignal(rows, signal, sum)
  return {
    ...d,
    signals: on(d.signals),
    frames: d.frames.map((f) => ({ ...f, signals: on(f.signals) })),
    start: on(d.start),
    perTick: on(d.perTick)
  }
}

export function newTrackDraft(kind: TrackKind = 'constant', signals: SignalRow[] = []): TrackDraft {
  return {
    kind,
    signals,
    frames: [{ id: rowId(), tick: '0', signals: signals.map((s) => ({ ...s, id: rowId() })) }],
    interpolate: 'hold',
    period: '600',
    ticks: '',
    start: [],
    perTick: signals.map((s) => ({ ...s, id: rowId() })),
    min: '',
    max: '',
    whileEntity: '',
    whileState: 'enabled',
    whileTo: 'any'
  }
}

const INT32_MIN = -2147483648
const INT32_MAX = 2147483647
export const TICK_MAX = 2 ** 31 - 1

/** A whole number from a field within [min, max], or undefined. */
export function int(text: string, min = INT32_MIN, max = INT32_MAX): number | undefined {
  if (!/^\s*-?\d+\s*$/.test(text)) return undefined
  const n = Number(text)
  return n >= min && n <= max ? n : undefined
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string }

export function signalsOf(rows: readonly SignalRow[]): Result<SignalValue[]> {
  const out: SignalValue[] = []
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) return { ok: false, message: 'Every row needs a signal.' }
    const count = int(row.count)
    if (count === undefined)
      return { ok: false, message: `The count of ${key} must be a whole number.` }
    const { type, name } = signalOfKey(key)
    if (!name) return { ok: false, message: `${key} is not a complete signal.` }
    out.push({ signal: { type, name, ...(row.quality ? { quality: row.quality } : {}) }, count })
  }
  return { ok: true, value: out }
}

function framesOf(rows: readonly FrameRow[]): Result<{ tick: number; signals: SignalValue[] }[]> {
  const out: { tick: number; signals: SignalValue[] }[] = []
  for (const row of rows) {
    const tick = int(row.tick, 0, TICK_MAX)
    if (tick === undefined)
      return { ok: false, message: 'Frame ticks must be whole numbers, 0 or more.' }
    const signals = signalsOf(row.signals)
    if (!signals.ok) return signals
    out.push({ tick, signals: signals.value })
  }
  return { ok: true, value: out }
}

function whileOf(d: TrackDraft): Result<SimCondition | undefined> {
  if (d.whileOther) return { ok: true, value: d.whileOther }
  if (!d.whileEntity.trim()) return { ok: true, value: undefined }
  const entity = int(d.whileEntity, 1)
  if (entity === undefined)
    return { ok: false, message: 'The “while” entity must be an entity number.' }
  const state = d.whileState as (typeof STATE_KINDS)[number]
  if (!STATE_KINDS.includes(state)) return { ok: false, message: 'Pick a state for “while”.' }
  return {
    ok: true,
    value: {
      kind: 'state',
      entity: { entity },
      state,
      ...(d.whileTo === 'any' ? {} : { to: d.whileTo === 'true' })
    }
  }
}

export function optionalInt(text: string, what: string): Result<number | undefined> {
  if (!text.trim()) return { ok: true, value: undefined }
  const n = int(text)
  return n === undefined
    ? { ok: false, message: `${what} must be a whole number.` }
    : { ok: true, value: n }
}

function rateOf(d: TrackDraft): Result<Track> {
  const start = signalsOf(d.start)
  if (!start.ok) return start
  const perTick = signalsOf(d.perTick)
  if (!perTick.ok) return perTick
  const min = optionalInt(d.min, 'Min')
  if (!min.ok) return min
  const max = optionalInt(d.max, 'Max')
  if (!max.ok) return max
  const cond = whileOf(d)
  if (!cond.ok) return cond
  return {
    ok: true,
    value: {
      kind: 'rate',
      start: start.value,
      perTick: perTick.value,
      ...(cond.value ? { while: cond.value } : {}),
      ...(min.value === undefined ? {} : { min: min.value }),
      ...(max.value === undefined ? {} : { max: max.value })
    }
  }
}

function pulseOf(d: TrackDraft): Result<Track> {
  const parts = d.ticks.split(/[\s,]+/).filter(Boolean)
  const ticks = parts.map((p) => int(p, 0, TICK_MAX))
  if (ticks.includes(undefined))
    return { ok: false, message: 'Pulse ticks must be whole numbers, 0 or more.' }
  const signals = signalsOf(d.signals)
  if (!signals.ok) return signals
  return { ok: true, value: { kind: 'pulse', ticks: ticks as number[], signals: signals.value } }
}

/** The track a draft describes, or why it cannot be made. */
export function draftToTrack(d: TrackDraft): Result<Track> {
  switch (d.kind) {
    case 'constant': {
      const signals = signalsOf(d.signals)
      return signals.ok
        ? { ok: true, value: { kind: 'constant', signals: signals.value } }
        : signals
    }
    case 'keyframes': {
      const frames = framesOf(d.frames)
      if (!frames.ok) return frames
      return {
        ok: true,
        value: { kind: 'keyframes', frames: frames.value, interpolate: d.interpolate }
      }
    }
    case 'periodic': {
      const period = int(d.period, 1, TICK_MAX)
      if (period === undefined) return { ok: false, message: 'The period must be 1 tick or more.' }
      const frames = framesOf(d.frames)
      if (!frames.ok) return frames
      return { ok: true, value: { kind: 'periodic', period, frames: frames.value } }
    }
    case 'pulse':
      return pulseOf(d)
    case 'rate':
      return rateOf(d)
  }
}

export const rows = (values: readonly SignalValue[]): SignalRow[] =>
  values.map((v) => signalRow(v.signal, v.count))

/** The form for a track. */
export function trackToDraft(t: Track): TrackDraft {
  const d = newTrackDraft(t.kind)
  switch (t.kind) {
    case 'constant':
      return { ...d, signals: rows(t.signals) }
    case 'keyframes':
      return { ...d, frames: frameRows(t.frames), interpolate: t.interpolate }
    case 'periodic':
      return { ...d, frames: frameRows(t.frames), period: String(t.period) }
    case 'pulse':
      return { ...d, signals: rows(t.signals), ticks: t.ticks.join(', ') }
    case 'rate':
      return {
        ...d,
        start: rows(t.start),
        perTick: rows(t.perTick),
        min: t.min === undefined ? '' : String(t.min),
        max: t.max === undefined ? '' : String(t.max),
        ...whileFields(t.while)
      }
  }
}

function frameRows(frames: readonly { tick: number; signals: SignalValue[] }[]): FrameRow[] {
  return frames.map((f) => ({ id: rowId(), tick: String(f.tick), signals: rows(f.signals) }))
}

function whileFields(c: SimCondition | undefined): Partial<TrackDraft> {
  if (!c) return {}
  if (c.kind === 'state' && 'entity' in c.entity)
    return {
      whileEntity: String(c.entity.entity),
      whileState: c.state,
      whileTo: c.to === undefined ? 'any' : (String(c.to) as 'true' | 'false')
    }
  return { whileOther: c }
}

// --- Text -------------------------------------------------------------------

const MAX_SHOWN = 3

/** Signals as rich text: "[item=iron-plate] 20, [virtual-signal=signal-A] 1 +2". */
export function signalsText(values: readonly SignalValue[]): string {
  if (values.length === 0) return 'nothing'
  const shown = values
    .slice(0, MAX_SHOWN)
    .map((v) => `${signalTag(v.signal)} ${v.count.toLocaleString('en')}`)
  const more = values.length > MAX_SHOWN ? ` +${values.length - MAX_SHOWN}` : ''
  return shown.join(', ') + more
}

export const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** A track in a few words, as rich text. */
export function trackText(t: Track): string {
  switch (t.kind) {
    case 'constant':
      return signalsText(t.signals)
    case 'keyframes':
      return `${plural(t.frames.length, 'keyframe')}${t.interpolate === 'linear' ? ', linear' : ''}`
    case 'periodic':
      return `${plural(t.frames.length, 'frame')} every ${plural(t.period, 'tick')}`
    case 'pulse':
      return `${signalsText(t.signals)} on ${plural(t.ticks.length, 'tick')}`
    case 'rate': {
      const cond = t.while ? ' while a condition holds' : ''
      return `${signalsText(t.perTick)} per tick${cond}`
    }
  }
}

/** An override as rich text: "tick 6: #1 contents = [item=iron-plate] 20". */
export function overrideText(o: Override, names?: (entity: number) => string | undefined): string {
  if ('leave' in o.target)
    return `tick ${o.tick.toLocaleString('en')}: train #${o.target.leave} told to leave`
  const target =
    'network' in o.target
      ? placeText({ network: o.target.network }, names)
      : `${placeText({ entity: o.target.entity, side: 'output', wires: 'both' }, names).replace(/ output$/, '')} ${o.target.reading}`
  const value = o.signals === null ? 'cleared' : `= ${signalsText(o.signals)}`
  return `tick ${o.tick.toLocaleString('en')}: ${target} ${value}`
}

type Source = Scenario['sources'][number]
type Injection = Scenario['injections'][number]

/**
 * What a source or injection form edits: the scenario it belongs to (null:
 * a new scenario) and, when editing, the part as it was, found again by
 * identity so a removed or moved row is never overwritten.
 */
export type PartDraft =
  | {
      part: 'source'
      scenario: string | null
      original?: Source
      entity: number
      reading: ReadingKind
    }
  | {
      part: 'injection'
      scenario: string | null
      original?: Injection
      entity: number
      connector: number
    }

/** The scenario with the part added or replaced, or why it cannot be. */
export function applyPart(s: Scenario, d: PartDraft, track: Track): Scenario | string {
  if (d.part === 'source') {
    const part: Source = { target: { entity: d.entity }, reading: d.reading, track }
    const sources = replaced(s.sources, d.original, part)
    return sources ? { ...s, sources } : 'This source was removed meanwhile.'
  }
  const part: Injection = {
    network: { entity: { entity: d.entity }, connector: d.connector },
    track
  }
  const injections = replaced(s.injections, d.original, part)
  return injections ? { ...s, injections } : 'This injection was removed meanwhile.'
}

/** The list with `original` replaced by `part` (appended when there is no original); undefined when it is gone. */
function replaced<T>(list: readonly T[], original: T | undefined, part: T): T[] | undefined {
  if (original === undefined) return [...list, part]
  const i = list.indexOf(original)
  return i < 0 ? undefined : list.map((x, j) => (j === i ? part : x))
}
