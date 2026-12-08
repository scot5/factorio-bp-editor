import { strToU8 } from 'fflate'
import type { JsonObject, JsonValue } from '../codec'

/**
 * Out-of-date hashes (docs/spec/11-sub-blueprints.md § Out of date).
 *
 * A source's hash has two parts: the resolved source (after its variant,
 * before formulas and placeholder renumbering), and the game data its
 * dependent formulas read (`{ p0_s: 100 }`), when there was any. Without game
 * data only the first part can be compared, so opening a parent without game
 * data does not mark every instance with a formula as out of date.
 */

/** Keeps every 32-bit wrap in one place (`x | 0` is flagged by Sonar S7767). */
const u32 = (x: number): number => x >>> 0

const TWO_32 = 4_294_967_296
/** The FNV-64 prime is 2^40 + 0x1b3. */
const PRIME_LOW = 0x1b3

/** 64-bit FNV-1a of the UTF-8 bytes of `text`, as 16 hex digits. */
export function fnv1a64(text: string): string {
  let hi = 0xcbf29ce4
  let lo = 0x84222325
  for (const byte of strToU8(text)) {
    lo = u32(lo ^ byte)
    // (hi·2^32 + lo) · (2^40 + 0x1b3) mod 2^64, in halves small enough for doubles.
    const low = lo * PRIME_LOW
    const high = hi * PRIME_LOW + u32(lo * 256) + Math.floor(low / TWO_32)
    lo = u32(low)
    hi = u32(high)
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0')
}

/** The parts of a source that reach the parent (11 § Materialising), plus its parameter list. */
export const HASHED_KEYS = [
  'entities',
  'wires',
  'schedules',
  'stock_connections',
  'tiles',
  'parameters'
] as const

/**
 * The hash of a resolved source, and of the formula inputs when there are any:
 * `"<16 hex>"` or `"<16 hex>:<16 hex>"`.
 */
export function sourceHash(
  resolved: JsonObject,
  inputs?: Readonly<Record<string, number | null>>
): string {
  const kept: Record<string, JsonValue> = {}
  for (const key of HASHED_KEYS) if (resolved[key] !== undefined) kept[key] = resolved[key]
  const main = fnv1a64(JSON.stringify(kept))
  if (!inputs || !Object.keys(inputs).length) return main
  const sorted = Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : 1)))
  return `${main}:${fnv1a64(JSON.stringify(sorted))}`
}

/**
 * Whether an instance synced at `stored` is out of date against the source's
 * `current` hash. The game data part counts only when `current` has one: with
 * no game data loaded, formulas could not be worked out, and only the source
 * itself is compared.
 */
export function isOutOfDate(stored: string, current: string): boolean {
  const [storedMain, storedInputs] = stored.split(':')
  const [currentMain, currentInputs] = current.split(':')
  if (storedMain !== currentMain) return true
  return currentInputs !== undefined && currentInputs !== storedInputs
}

/**
 * The ids of the instances that are out of date (11 § Out of date), given the
 * current hash of each source that could be read. A source not in `current`
 * (missing, unreadable, or not checked yet) marks none of its instances.
 */
export function staleInstances(
  instances: readonly { id: string; source: string; hash: string }[],
  current: ReadonlyMap<string, string>
): Set<string> {
  const stale = new Set<string>()
  for (const instance of instances) {
    const hash = current.get(instance.source)
    if (hash !== undefined && isOutOfDate(instance.hash, hash)) stale.add(instance.id)
  }
  return stale
}
