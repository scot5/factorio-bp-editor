import type { Compiled } from './reload'
import type { SimState } from './session'
import type { TrainState } from './trains'
import type { SignalVec } from './types'

/**
 * The run's history (docs/spec/09-circuit-debugger.md § History and step
 * back): a keyframe every `interval` ticks, plus one at each edit, so any
 * kept tick is reached by restoring the nearest keyframe and replaying.
 *
 * States are immutable and share what did not change, so a keyframe is the
 * state itself, not a copy. Its estimated size counts only what it does not
 * share with the keyframe before it.
 */

export interface HistoryOptions {
  /** Ticks between keyframes. */
  interval: number
  /** Ticks kept behind the latest one. */
  window: number
  /** The estimated size above which the oldest keyframes are dropped. */
  maxBytes: number
}

export const DEFAULT_HISTORY: HistoryOptions = {
  interval: 60,
  window: 36_000,
  maxBytes: 256 * 1024 * 1024
}

export interface Keyframe {
  state: SimState
  /** The graph and scenario the state belongs to. */
  at: Compiled
  /** Estimated bytes it adds to the keyframe before it. */
  bytes: number
}

// V8 costs, fitted to measured heap growth of the bench circuits (2026-11-30): a Map with its table, an entry, an array slot, a small object.
const MAP_BYTES = 120
const ENTRY_BYTES = 28
const SLOT_BYTES = 8
const OBJECT_BYTES = 96
const STATE_BYTES = 200

const vecBytes = (v: SignalVec | undefined): number =>
  v && v.size > 0 ? MAP_BYTES + v.size * ENTRY_BYTES : 0

const objectBytes = (v: object | undefined): number => (v ? OBJECT_BYTES : 0)

/** What `list` costs beyond `prev`: nothing when shared, else its slots and new items. */
function arrayBytes<T>(
  list: readonly T[],
  prev: readonly T[] | undefined,
  cost: (item: T, prevItem: T | undefined) => number
): number {
  if (list === prev) return 0
  let bytes = list.length * SLOT_BYTES
  for (const [i, item] of list.entries()) if (item !== prev?.[i]) bytes += cost(item, prev?.[i])
  return bytes
}

/** A changed train record, and its cargo map when that map is new. */
const trainBytes = (t: TrainState, prev: TrainState | undefined): number =>
  OBJECT_BYTES + (t.cargo === prev?.cargo ? 0 : vecBytes(t.cargo))

/** The estimated bytes `state` holds that `prev` does not share. */
export function estimateBytes(state: SimState, prev?: SimState): number {
  return (
    STATE_BYTES +
    arrayBytes(state.nets, prev?.nets, vecBytes) +
    arrayBytes(state.out, prev?.out, vecBytes) +
    arrayBytes(state.sources, prev?.sources, vecBytes) +
    arrayBytes(state.memory, prev?.memory, objectBytes) +
    arrayBytes(state.states, prev?.states, objectBytes) +
    arrayBytes(state.trains, prev?.trains, trainBytes) +
    arrayBytes(state.events, prev?.events, objectBytes)
  )
}

export class History {
  private frames: Keyframe[] = []
  private edits: number[] = []
  private total = 0
  readonly options: HistoryOptions

  constructor(options: Partial<HistoryOptions> = {}) {
    this.options = { ...DEFAULT_HISTORY, ...options }
  }

  /** The oldest tick that can be restored. */
  get start(): number {
    return this.frames[0]?.state.tick ?? 0
  }

  /** The estimated size of the kept keyframes. */
  get bytes(): number {
    return this.total
  }

  get keyframes(): readonly Keyframe[] {
    return this.frames
  }

  /** Ticks of the edits made during the kept history, for the timeline. */
  get editTicks(): readonly number[] {
    return this.edits
  }

  /**
   * Keeps `state` as a keyframe when its tick is on the interval, or always
   * with `force`. A keyframe at the same tick is replaced.
   */
  record(state: SimState, at: Compiled, force = false): void {
    if (!force && state.tick % this.options.interval !== 0) return
    const i = this.insertionPoint(state.tick)
    if (this.frames[i]?.state.tick === state.tick) this.remove(i)
    this.frames.splice(i, 0, { state, at, bytes: 0 })
    this.measure(i)
    this.measure(i + 1)
    this.trim(this.frames.at(-1)!.state.tick)
  }

  /** Marks an edit at `tick` (shown on the timeline). */
  markEdit(tick: number): void {
    if (this.edits.at(-1) !== tick) this.edits.push(tick)
    this.edits.sort((a, b) => a - b)
  }

  /** The last keyframe at or before `tick`. */
  nearest(tick: number): Keyframe | undefined {
    const i = this.insertionPoint(tick + 1) - 1
    return i >= 0 ? this.frames[i] : undefined
  }

  /** Drops everything after `tick`: running on from a past tick starts a new branch. */
  truncateAfter(tick: number): void {
    const i = this.insertionPoint(tick + 1)
    for (const f of this.frames.splice(i)) this.total -= f.bytes
    this.edits = this.edits.filter((t) => t <= tick)
  }

  clear(): void {
    this.frames = []
    this.edits = []
    this.total = 0
  }

  /** The index of the first keyframe at or after `tick`. */
  private insertionPoint(tick: number): number {
    let lo = 0
    let hi = this.frames.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (this.frames[mid]!.state.tick < tick) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  private remove(i: number): void {
    const [f] = this.frames.splice(i, 1)
    if (f) this.total -= f.bytes
    this.measure(i)
  }

  /** Estimates keyframe `i` against the one before it. */
  private measure(i: number): void {
    const f = this.frames[i]
    if (!f) return
    this.total -= f.bytes
    f.bytes = estimateBytes(f.state, this.frames[i - 1]?.state)
    this.total += f.bytes
  }

  /** Drops the oldest keyframes outside the window or over the size budget; one is always kept. */
  private trim(latest: number): void {
    const from = latest - this.options.window
    const before = this.frames.length
    while (
      this.frames.length > 1 &&
      (this.frames[1]!.state.tick <= from || this.total > this.options.maxBytes)
    )
      this.remove(0)
    if (this.frames.length < before) this.edits = this.edits.filter((t) => t >= this.start)
  }
}
