import {
  circuitSignal,
  integer,
  READS,
  readOn,
  wildcardOf,
  type Settings
} from '../circuit/settings'
import { add } from './int32'
import { vecEqual, VecBuilder, type SignalTable } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * Readings: what entities output about the world
 * (docs/spec/09-circuit-debugger.md § Readings). The world is not simulated,
 * so a reading outputs what the scenario's source for it says; a few are
 * computed from settings instead.
 */

/** Every reading an entity can have, named after the circuit report's labels (06 § 5). */
export const READING_KINDS = [
  'contents',
  'resources',
  'fuel',
  'ingredients',
  'ammo',
  'train-contents',
  'transfers',
  'research-cost',
  'logistic-network-contents',
  'recipe-finished',
  'working',
  'temperature',
  'charge',
  'nearby-units',
  'stopped-train',
  'trains-on-the-way',
  'empty-slots',
  'launched-rockets',
  'damage-taken',
  'speed',
  'technology-level',
  'signal-state',
  'robot-counts',
  'hand-contents',
  'belt-contents',
  /** Not an output: the logistic network's contents, which the logistic condition reads. */
  'logistic-condition'
] as const

export type ReadingKind = (typeof READING_KINDS)[number]

export const isReadingKind = (v: unknown): v is ReadingKind =>
  typeof v === 'string' && (READING_KINDS as readonly string[]).includes(v)

/** `trains on the way` → `trains-on-the-way`. */
export const readingKindOf = (label: string): string => label.replaceAll(' ', '-')

export interface ReadingDef {
  kind: ReadingKind
  /**
   * The signals the entity's settings choose for it (accumulator charge on
   * `output_signal`, …). With one, the source's values are summed onto it;
   * otherwise the source's signals are output as they are.
   */
  signals: number[]
  /** Output only in the tick the value changes (inserter hand and belt pulse modes). */
  pulse: boolean
}

/** Signals the game uses when the blueprint leaves a reading's signal out (verify). */
const DEFAULT_SIGNALS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  accumulator: { output_signal: 'signal-A' },
  'train-stop': { train_stopped_signal: 'signal-T', trains_count_signal: 'signal-C' }
}

const BELT_TYPES: ReadonlySet<string> = new Set([
  'transport-belt',
  'underground-belt',
  'splitter',
  'linked-belt',
  'loader',
  'loader-1x1'
])

function chosenSignals(
  cb: Settings,
  fields: readonly string[],
  type: string,
  signals: SignalTable
): number[] {
  const out: number[] = []
  for (const field of fields) {
    const s = circuitSignal(cb[field])
    if (s && !wildcardOf(s)) out.push(signals.intern(s))
    else {
      const fallback = DEFAULT_SIGNALS[type]?.[field]
      if (fallback) out.push(signals.intern({ type: 'virtual', name: fallback }))
    }
  }
  return out
}

/** The readings an entity's settings switch on. */
export function parseReadings(type: string, cb: Settings, signals: SignalTable): ReadingDef[] {
  const out: ReadingDef[] = []
  const push = (def: ReadingDef): void => {
    if (!out.some((d) => d.kind === def.kind)) out.push(def)
  }
  for (const rule of READS) {
    if (!readOn(cb, rule, type)) continue
    const kind = readingKindOf(rule.label)
    if (!isReadingKind(kind)) continue
    push({ kind, signals: chosenSignals(cb, rule.signals ?? [], type, signals), pulse: false })
  }
  if (cb['circuit_read_hand_contents'] === true) {
    if (type === 'inserter')
      // circuit_hand_read_mode: 0 hold, 1 pulse (the default).
      push({
        kind: 'hand-contents',
        signals: [],
        pulse: integer(cb['circuit_hand_read_mode'], 1) === 1
      })
    else if (BELT_TYPES.has(type))
      // circuit_contents_read_mode: 0 pulse (the default), 1 hold, 2 entire belt hold.
      push({
        kind: 'belt-contents',
        signals: [],
        pulse: integer(cb['circuit_contents_read_mode'], 0) === 0
      })
  }
  // A storage tank sends its contents unless its mode is 0 (none); 1 (the default) sends the
  // tank's, 2 its fluid segment's (defines.control_behavior.single_fluid_box.exclusive_mode).
  if (type === 'storage-tank' && integer(cb['circuit_mode_of_operation'], 1) !== 0)
    push({ kind: 'contents', signals: [], pulse: false })
  return out
}

/** A source's value this tick, and in the last tick (for pulse modes). */
export interface SourceValue {
  now: SignalVec
  before: SignalVec | undefined
}

/** Adds a reading's output to `out`. */
export function addReading(def: ReadingDef, value: SourceValue, out: VecBuilder): void {
  if (def.pulse && vecEqual(value.now, value.before ?? EMPTY_VEC)) return
  if (def.signals.length !== 1) {
    out.addVec(value.now)
    return
  }
  let total = 0
  for (const v of value.now.values()) total = add(total, v)
  out.add(def.signals[0]!, total)
}

/** Readings without a source that the simulator computes from settings, state and trains. */
export const COMPUTED: ReadonlySet<ReadingKind> = new Set([
  'ingredients',
  'signal-state',
  'train-contents',
  'stopped-train',
  'trains-on-the-way'
])
