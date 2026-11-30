import { toInt32 } from './int32'

/**
 * Seeded PRNG (mulberry32) for the selector combinator's random mode
 * (docs/spec/09-circuit-debugger.md § Combinators). The whole state is one
 * 32-bit number kept in `SimState`, so step back repeats the same picks. It
 * does not match the game's RNG.
 */

/** The next state and a uniform value in [0, 1). */
export function nextRandom(state: number): { state: number; value: number } {
  const next = toInt32(state + 0x6d2b79f5)
  let t = next
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296
  return { state: next, value }
}

/** An integer in [0, n) and the next state. */
export function randomIndex(state: number, n: number): { state: number; index: number } {
  const r = nextRandom(state)
  return { state: r.state, index: Math.floor(r.value * n) }
}
