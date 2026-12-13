import type { Position } from '../geometry'
import type { BlueprintEntity } from '../model'
import type { PrototypeLookup } from '../prototypes'
import { withGameDefaults } from './game-defaults'

/**
 * Lining up and pairing the entities of two versions of a blueprint
 * (docs/spec/06-analysis.md § 7 Diff). The diff and the sub-blueprint update
 * (11 § Updating an instance) share it.
 */

/** What alignment needs of an entity. */
export type Positioned = Pick<BlueprintEntity, 'name' | 'position'>

/** Keys that never make two entities differ: they are compared by position, and renumbered freely. */
const IGNORED_ENTITY_KEYS: ReadonlySet<string> = new Set(['entity_number', 'position'])

/** Pairs of same-name entities looked at when guessing the offset. */
const OFFSET_PAIR_BUDGET = 20_000
/** Most frequent offsets scored in full. */
const OFFSET_CANDIDATES = 8

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]))
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keys = Object.keys(ao)
  if (keys.length !== Object.keys(bo).length) return false
  return keys.every((k) => Object.hasOwn(bo, k) && jsonEqual(ao[k], bo[k]))
}

/** Keys whose values differ between two objects (missing counts as different). */
export function changedKeys(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  ignored: ReadonlySet<string>
): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].filter((k) => !ignored.has(k) && !jsonEqual(a[k], b[k]))
}

/**
 * Keys that make two entities differ: not their number or position, and not a
 * default the game writes out that the other entity leaves out.
 */
export function changedEntityKeys(
  a: BlueprintEntity,
  b: BlueprintEntity,
  lookup: PrototypeLookup
): string[] {
  const keys = changedKeys(a, b, IGNORED_ENTITY_KEYS)
  if (!keys.length) return keys
  return changedKeys(withGameDefaults(a, lookup), withGameDefaults(b, lookup), IGNORED_ENTITY_KEYS)
}

export const posKey = (x: number, y: number): string => `${x},${y}`

function byName(list: readonly Positioned[]): Map<string, Positioned[]> {
  const map = new Map<string, Positioned[]>()
  for (const e of list) {
    const group = map.get(e.name)
    if (group) group.push(e)
    else map.set(e.name, [e])
  }
  return map
}

/** `k` items spread evenly over `list`. */
function spread<T>(list: readonly T[], k: number): T[] {
  if (k >= list.length) return [...list]
  return Array.from({ length: k }, (_, i) => list[Math.floor((i * list.length) / k)]!)
}

/**
 * A group too big for the budget (a row of 150 belts is 22,500 pairs) is
 * sampled rather than skipped: every `after` entity against as many `before`
 * ones as fit, spread over the group, so its shift still gets the most votes.
 */
function sample<T>(ps: readonly T[], qs: readonly T[], budget: number): [T[], T[]] {
  const kp = Math.min(ps.length, Math.max(1, Math.floor(budget / qs.length)))
  const kq = Math.min(qs.length, Math.max(1, Math.floor(budget / kp)))
  return [spread(ps, kp), spread(qs, kq)]
}

/** The most frequent shifts between same-name entities, rarest names first, within a budget (big groups sampled). */
function frequentOffsets(before: readonly Positioned[], after: readonly Positioned[]): Position[] {
  const a = byName(before)
  const b = byName(after)
  const names = [...a.keys()]
    .filter((n) => b.has(n))
    .map((n) => ({ n, pairs: a.get(n)!.length * b.get(n)!.length }))
    .sort((x, y) => x.pairs - y.pairs || x.n.localeCompare(y.n))

  const votes = new Map<string, { offset: Position; votes: number }>()
  const vote = (p: Positioned, q: Positioned): void => {
    const dx = q.position.x - p.position.x
    const dy = q.position.y - p.position.y
    const key = posKey(dx, dy)
    const entry = votes.get(key)
    if (entry) entry.votes++
    else votes.set(key, { offset: { x: dx, y: dy }, votes: 1 })
  }
  let budget = OFFSET_PAIR_BUDGET
  for (const { n, pairs } of names) {
    if (budget < 1) break
    const [ps, qs] = pairs <= budget ? [a.get(n)!, b.get(n)!] : sample(a.get(n)!, b.get(n)!, budget)
    budget -= ps.length * qs.length
    for (const p of ps) for (const q of qs) vote(p, q)
  }
  return [...votes.values()]
    .sort((x, y) => y.votes - x.votes)
    .slice(0, OFFSET_CANDIDATES)
    .map((v) => v.offset)
}

/**
 * The shift that lines up the most entities by name and position. Candidates
 * are the most frequent offsets between same-name entities (rarest names
 * first, within a budget), plus no shift; ties keep the smaller shift.
 */
export function alignmentOffset(
  before: readonly Positioned[],
  after: readonly Positioned[]
): Position {
  const targets = new Set(after.map((e) => `${e.name}@${posKey(e.position.x, e.position.y)}`))
  const score = (offset: Position): number =>
    before.filter((e) =>
      targets.has(`${e.name}@${posKey(e.position.x + offset.x, e.position.y + offset.y)}`)
    ).length
  let best = { offset: { x: 0, y: 0 }, score: score({ x: 0, y: 0 }), size: 0 }
  for (const offset of frequentOffsets(before, after)) {
    const candidate = {
      offset,
      score: score(offset),
      size: Math.abs(offset.x) + Math.abs(offset.y)
    }
    if (
      candidate.score > best.score ||
      (candidate.score === best.score && candidate.size < best.size)
    )
      best = candidate
  }
  return best.offset
}

/**
 * Pairs entities at the same position (after `offset` is added to `before`):
 * identical entities first, then the same name, then the same prototype type
 * (an upgrade, such as a stack inserter replaced by a bulk inserter).
 * Returns before index → after index.
 */
export function matchEntities(
  before: readonly BlueprintEntity[],
  after: readonly BlueprintEntity[],
  offset: Position,
  lookup: PrototypeLookup
): Map<number, number> {
  const at = new Map<string, number[]>()
  after.forEach((e, i) => {
    const key = posKey(e.position.x, e.position.y)
    const list = at.get(key)
    if (list) list.push(i)
    else at.set(key, [i])
  })
  const pairOf = new Map<number, number>()
  const taken = new Set<number>()
  const passes: ((p: BlueprintEntity, q: BlueprintEntity) => boolean)[] = [
    (p, q) => p.name === q.name && changedEntityKeys(p, q, lookup).length === 0,
    (p, q) => p.name === q.name,
    (p, q) => {
      const type = lookup(p.name)?.type
      return type !== undefined && type === lookup(q.name)?.type
    }
  ]
  for (const matches of passes) {
    before.forEach((p, i) => {
      if (pairOf.has(i)) return
      const candidates = at.get(posKey(p.position.x + offset.x, p.position.y + offset.y))
      const j = candidates?.find((c) => !taken.has(c) && matches(p, after[c]!))
      if (j === undefined) return
      pairOf.set(i, j)
      taken.add(j)
    })
  }
  return pairOf
}
