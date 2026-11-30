import { z } from 'zod'
import { valueOf, valuesAt, type SignalAt } from './conditions'
import type { CircuitGraph } from './graph'
import { SignalAtSchema } from './scenario'
import type { SimState } from './session'

/**
 * Watches and their series (docs/spec/09-circuit-debugger.md § Watches and
 * the timeline). A watch reads one signal at a place, or with `anything` /
 * `everything` the whole place, whose plotted value is how many signals it
 * holds. Series are recorded as change points while the run goes forward,
 * so the timeline shows the run as it happened.
 */

export interface Watch {
  id: string
  label?: string
  target: SignalAt
  /** Its colour slot (0–7), fixed when it was added. */
  color: number
}

/** Watches per blueprint: one colour slot each, never reused at once. */
export const MAX_WATCHES = 8

export const WatchSchema: z.ZodType<Watch> = z.object({
  id: z.string().min(1).max(100),
  label: z.string().max(500).optional(),
  target: SignalAtSchema,
  color: z
    .int()
    .min(0)
    .max(MAX_WATCHES - 1)
})

/** Validates untrusted JSON as a list of watches. */
export function parseWatches(
  value: unknown
): { ok: true; watches: Watch[] } | { ok: false; message: string } {
  const result = z.array(WatchSchema).max(MAX_WATCHES).safeParse(value)
  if (result.success) return { ok: true, watches: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue ? `${issue.path.join('.') || 'watches'}: ${issue.message}` : 'Invalid watches'
  }
}

/** Whether a watch reads a whole place (all its signals) rather than one signal. */
export const wholePlace = (w: Watch): boolean => typeof w.target.signal === 'string'

/** A watch's value in a state: the signal's value, or the number of signals; null when unbound. */
export function watchValue(w: Watch, graph: CircuitGraph, state: SimState): number | null {
  const vec = valuesAt(w.target.at, graph, state)
  if (!vec) return null
  return wholePlace(w) ? vec.size : valueOf(w.target, graph, state)
}

/** The lowest colour slot no watch uses, or undefined when all are taken. */
export function freeColor(watches: readonly Watch[]): number | undefined {
  const used = new Set(watches.map((w) => w.color))
  for (let c = 0; c < MAX_WATCHES; c++) if (!used.has(c)) return c
  return undefined
}

/**
 * A value over ticks as change points: `values[i]` holds from `ticks[i]`
 * until the next point. Points are dropped from the front as history is
 * trimmed; `dropped` counts them, so a reader can tell which are new.
 */
export class Series {
  readonly ticks: number[] = []
  readonly values: (number | null)[] = []
  private droppedCount = 0

  get dropped(): number {
    return this.droppedCount
  }

  /** Points ever added (kept plus dropped). */
  get total(): number {
    return this.droppedCount + this.ticks.length
  }

  /**
   * Records the value at `tick`, at or after the last point; only a change
   * adds a point. At the last point's tick (an edit) it replaces its value.
   */
  add(tick: number, value: number | null): void {
    const n = this.ticks.length
    if (n > 0 && this.ticks[n - 1] === tick) {
      if (n > 1 && this.values[n - 2] === value) {
        this.ticks.pop()
        this.values.pop()
      } else this.values[n - 1] = value
      return
    }
    if (n > 0 && this.values[n - 1] === value) return
    this.ticks.push(tick)
    this.values.push(value)
  }

  /** The value at `tick`, or undefined before the first point. */
  at(tick: number): number | null | undefined {
    const i = this.indexAt(tick)
    return i < 0 ? undefined : this.values[i]
  }

  /** Drops the points after `tick`. */
  truncateAfter(tick: number): void {
    const keep = this.indexAt(tick) + 1
    this.ticks.length = keep
    this.values.length = keep
  }

  /** Drops points wholly before `tick`, keeping the one in force at it. */
  trimBefore(tick: number): void {
    const i = this.indexAt(tick)
    if (i <= 0) return
    this.ticks.splice(0, i)
    this.values.splice(0, i)
    this.droppedCount += i
  }

  /** The index of the last point at or before `tick`; -1 when none. */
  private indexAt(tick: number): number {
    let lo = 0
    let hi = this.ticks.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (this.ticks[mid]! <= tick) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }
}
