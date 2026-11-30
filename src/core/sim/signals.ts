import { add } from './int32'
import type { SignalId, SignalVec } from './types'

/**
 * Interned signals. Every signal a session meets gets a small integer id,
 * which signal vectors use as keys. The table only grows, so ids stay valid
 * across hot reloads and in kept history.
 */
export class SignalTable {
  private readonly ids = new Map<string, number>()
  private readonly signals: SignalId[] = []

  /** The id of a signal, adding it when new. Normal quality and no quality are the same signal. */
  intern(signal: SignalId): number {
    const key = signalKey(signal)
    const known = this.ids.get(key)
    if (known !== undefined) return known
    const id = this.signals.length
    const quality = signal.quality && signal.quality !== 'normal' ? signal.quality : undefined
    this.signals.push({ type: signal.type, name: signal.name, ...(quality ? { quality } : {}) })
    this.ids.set(key, id)
    return id
  }

  /** The id of a known signal, without adding it. */
  find(signal: SignalId): number | undefined {
    return this.ids.get(signalKey(signal))
  }

  signal(id: number): SignalId {
    const s = this.signals[id]
    if (!s) throw new RangeError(`Unknown signal id ${id}`)
    return s
  }

  get size(): number {
    return this.signals.length
  }
}

export function signalKey(s: SignalId): string {
  const quality = s.quality && s.quality !== 'normal' ? s.quality : ''
  return `${s.type}:${s.name}:${quality}`
}

/** Builds a vector, summing repeated signals with wrap and dropping zeros. */
export class VecBuilder {
  private readonly values = new Map<number, number>()

  add(id: number, value: number): this {
    if (value !== 0) this.values.set(id, add(this.values.get(id) ?? 0, value))
    return this
  }

  addVec(vec: SignalVec): this {
    for (const [id, value] of vec) this.add(id, value)
    return this
  }

  build(): SignalVec {
    for (const [id, value] of this.values) if (value === 0) this.values.delete(id)
    return this.values
  }
}

/** `a + b` per signal, with wrap. */
export function sumVecs(vecs: Iterable<SignalVec>): SignalVec {
  const b = new VecBuilder()
  for (const v of vecs) b.addVec(v)
  return b.build()
}

export function vecEqual(a: SignalVec, b: SignalVec): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [id, value] of a) if (b.get(id) !== value) return false
  return true
}

/** Signal ids in ascending order: the simulator's fixed iteration order. */
export const sortedIds = (vec: SignalVec): number[] => [...vec.keys()].sort((x, y) => x - y)
