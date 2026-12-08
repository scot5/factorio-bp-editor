import { collisionsWith } from '../analysis/collision'
import type { JsonObject, JsonValue } from '../codec'
import { boxCenter, SpatialIndex, type Box, type Position } from '../geometry'
import type { Blueprint, BlueprintEntity, EntityLayout } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import type { Instance } from '../subbp/types'
import { wireConnectors, wireTuple } from './wires'

/**
 * Replacing what a placement lands on (docs/spec/05-editing.md § Replacing).
 * Placed, pasted and sub-blueprint entities replace the entities they
 * overlap, as building over them does in the game, instead of stacking a
 * duplicate on top. Wires from a replaced entity to entities that stay move
 * to the entity that replaces it; wires between two replaced entities go,
 * since the placement brings its own. Members of sub-blueprint instances are
 * never replaced: the new entity is left out and its wires go to the member.
 */

/** The instance of each locked member, by the parent's `entity_number` (`lockedMembers`). */
export type LockedMembers = ReadonlyMap<number, Pick<Instance, 'id' | 'title'>>

export interface ReplaceContext {
  lookup: PrototypeLookup
  /** For the wire connectors a new entity has; without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Members of sub-blueprint instances, which are kept (11 § Locking). */
  locked?: LockedMembers
}

export interface ReplacePlan {
  /** Parent entities the new ones replace, by `entity_number`. */
  removed: Set<number>
  /** A removed entity → the index of the new entity that takes over its wires. */
  successors: Map<number, number>
  /** The index of a new entity left out → the locked member kept in its place. */
  kept: Map<number, number>
}

const contains = (box: Box, p: Position): boolean =>
  p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom

/** Same prototype, position and direction (or orientation): the game's "already built". */
export function sameSpot(a: BlueprintEntity, b: BlueprintEntity): boolean {
  return (
    a.name === b.name &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    (a.direction ?? 0) === (b.direction ?? 0) &&
    (a.orientation ?? 0) === (b.orientation ?? 0)
  )
}

/**
 * The parent entities a new one lands on: those it collides with (the
 * `overlap` validation's rules), plus exact duplicates of the entities those
 * rules leave out (rails, rolling stock).
 */
function landsOn(
  e: EntityLayout,
  near: readonly EntityLayout[],
  lookup: PrototypeLookup
): EntityLayout[] {
  const hits = new Set(collisionsWith(e, near, lookup))
  for (const o of near) if (sameSpot(o.entity, e.entity)) hits.add(o)
  return near.filter((o) => hits.has(o))
}

/** Of several entities, the one whose box holds `p`, else the first. */
function under(list: readonly EntityLayout[], p: Position): EntityLayout {
  return list.find((o) => contains(o.box, p)) ?? list[0]!
}

/**
 * Which parent entities the `incoming` ones (laid out where they will be)
 * replace. A removed entity's wires go to the new entity over its centre,
 * else the first that lands on it. A new entity that lands on a locked
 * member is left out and replaces nothing.
 */
export function planReplacement(
  parent: readonly EntityLayout[],
  incoming: readonly EntityLayout[],
  lookup: PrototypeLookup,
  locked: LockedMembers = new Map()
): ReplacePlan {
  const index = new SpatialIndex<EntityLayout>()
  for (const e of parent) index.insert(e.box, e)
  const plan: ReplacePlan = { removed: new Set(), successors: new Map(), kept: new Map() }
  const claims = new Map<number, number[]>()
  incoming.forEach((e, i) => {
    const hits = landsOn(e, index.query(e.box), lookup)
    const members = hits.filter((h) => locked.has(h.entity.entity_number))
    if (members.length) {
      plan.kept.set(i, under(members, boxCenter(e.box)).entity.entity_number)
      return
    }
    for (const h of hits) {
      const n = h.entity.entity_number
      plan.removed.add(n)
      claims.set(n, [...(claims.get(n) ?? []), i])
    }
  })
  const byNumber = new Map(parent.map((e) => [e.entity.entity_number, e]))
  for (const [n, list] of claims) {
    const centre = boxCenter(byNumber.get(n)!.box)
    const i = list.find((j) => contains(incoming[j]!.box, centre)) ?? list[0]!
    plan.successors.set(n, i)
  }
  return plan
}

/** Whether an entity of `name` has wire connector `connector` (05 § Wire commands). */
export function connectorTest(ctx: ReplaceContext): (name: string, connector: number) => boolean {
  const cache = new Map<string, readonly number[]>()
  return (name, connector) => {
    let all = cache.get(name)
    if (!all) {
      const { red, green, copper } = wireConnectors(ctx.db ?? null, ctx.lookup, name)
      all = [...red, ...green, ...copper]
      cache.set(name, all)
    }
    return all.includes(connector)
  }
}

/** A wire end in the parent: the entity's number and name, for the connector check. */
export interface EndEntity {
  entity: number
  name: string
}

type WireTuple = [number, number, number, number]
/** A wire's key with its lower end first, so a wire stored either way round matches. */
const wireKey = (w: readonly unknown[]): string => {
  const [a, ca, b, cb] = w as number[]
  return wireTuple({ entity: a!, connector: ca! }, { entity: b!, connector: cb! }).join(',')
}

/**
 * Rewrites the parent's wires for a replacement: a wire with one removed end
 * moves to that end's successor, when it has the connector (the same
 * prototype always has); a wire between two removed entities goes. Returns
 * how many wires were dropped for want of a connector.
 */
export function rewireReplaced(
  blueprint: JsonObject,
  plan: ReplacePlan,
  successor: (removed: number) => EndEntity,
  has: (name: string, connector: number) => boolean
): number {
  const wires = blueprint['wires']
  if (!Array.isArray(wires) || !plan.removed.size) return 0
  const names = new Map(
    ((blueprint['entities'] ?? []) as BlueprintEntity[]).map((e) => [e.entity_number, e.name])
  )
  const end = (n: number, connector: number): { entity: number; connector: number } | null => {
    if (!plan.removed.has(n)) return { entity: n, connector }
    const next = successor(n)
    if (next.name !== names.get(n) && !has(next.name, connector)) return null
    return { entity: next.entity, connector }
  }
  const list = wires as unknown as WireTuple[]
  if (!list.some(([a, , b]) => plan.removed.has(a) || plan.removed.has(b))) return 0
  let dropped = 0
  const seen = new Set(
    list.filter(([a, , b]) => !plan.removed.has(a) && !plan.removed.has(b)).map(wireKey)
  )
  const kept: JsonValue[] = []
  for (const w of list) {
    const [a, ca, b, cb] = w
    const goneA = plan.removed.has(a)
    const goneB = plan.removed.has(b)
    if (!goneA && !goneB) kept.push(w as unknown as JsonValue)
    if (goneA === goneB) continue
    const x = end(a, ca)
    const y = end(b, cb)
    if (!x || !y) {
      dropped++
      continue
    }
    const tuple = wireTuple(x, y)
    if (seen.has(wireKey(tuple))) continue
    seen.add(wireKey(tuple))
    kept.push(tuple)
  }
  if (kept.length) blueprint['wires'] = kept
  else delete blueprint['wires']
  return dropped
}

/**
 * The clipboard's wires in the parent: `numbers` maps clipboard numbers to
 * parent ones, and an end on a new entity that was left out (`kept`) goes to
 * the member kept in its place, when it has the connector. A wire between two
 * members of one instance is left out (the instance has its own), and so is
 * one the parent already has.
 */
export function incomingWires(
  clip: Blueprint,
  numbers: ReadonlyMap<number, number>,
  kept: ReadonlyMap<number, EndEntity & { instance: string }>,
  existing: readonly unknown[],
  has: (name: string, connector: number) => boolean
): { wires: WireTuple[]; dropped: number } {
  const names = new Map((clip.entities ?? []).map((e) => [e.entity_number, e.name]))
  const seen = new Set(existing.flatMap((w) => (Array.isArray(w) ? [wireKey(w)] : [])))
  const wires: WireTuple[] = []
  let dropped = 0
  for (const [a, ca, b, cb] of clip.wires ?? []) {
    const x = numbers.get(a)
    const y = numbers.get(b)
    if (x === undefined || y === undefined) continue
    const ka = kept.get(a)
    const kb = kept.get(b)
    if (ka && ka.instance === kb?.instance) continue
    const fits = (k: EndEntity | undefined, n: number, c: number): boolean =>
      !k || k.name === names.get(n) || has(k.name, c)
    if (!fits(ka, a, ca) || !fits(kb, b, cb)) {
      dropped++
      continue
    }
    if (x === y && ca === cb) continue
    const tuple = wireTuple({ entity: x, connector: ca }, { entity: y, connector: cb })
    if (seen.has(wireKey(tuple))) continue
    seen.add(wireKey(tuple))
    wires.push(tuple)
  }
  return { wires, dropped }
}

/** The warnings of a replacement: members kept per instance, wires dropped. */
export function replaceWarnings(
  kept: Iterable<Pick<Instance, 'title'>>,
  droppedWires: number
): string[] {
  const byTitle = new Map<string, number>()
  for (const instance of kept) {
    const title = instance.title || 'without a title'
    byTitle.set(title, (byTitle.get(title) ?? 0) + 1)
  }
  const entities = (n: number): string => (n === 1 ? '1 entity' : `${n} entities`)
  const rest = (n: number): string =>
    n === 1 ? 'the new one there was left out' : 'the new ones there were left out'
  const warnings = [...byTitle].map(
    ([title, n]) => `Kept ${entities(n)} of sub-blueprint ${title}; ${rest(n)}.`
  )
  const wires = droppedWires === 1 ? '1 wire' : `${droppedWires} wires`
  if (droppedWires) warnings.push(`Dropped ${wires} the new entities have no connector for.`)
  return warnings
}
