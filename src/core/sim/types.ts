/**
 * Shared types of the circuit simulator (docs/spec/09-circuit-debugger.md).
 */

/** A signal: `(type, name, quality)`. `type` defaults to item; no quality means normal. */
export interface SignalId {
  type: string
  name: string
  quality?: string
}

/** A signal with its value, as scenarios, overrides and results write it. */
export interface SignalValue {
  signal: SignalId
  count: number
}

/**
 * Signal values on a network or an entity side, keyed by the session's
 * interned signal id (see `SignalTable`). A signal whose value is 0 is
 * absent. Never mutated once built.
 */
export type SignalVec = ReadonlyMap<number, number>

export const EMPTY_VEC: SignalVec = new Map()
