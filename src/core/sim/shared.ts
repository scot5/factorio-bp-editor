import { z } from 'zod'
import { parseRichText } from '../richtext'
import type { Scenario } from './scenario'

/**
 * The shared scenario library (docs/spec/09-circuit-debugger.md § Scenario
 * library): scenarios saved apart from any blueprint, with every entity
 * reference turned into a slot, and bound again to another blueprint's
 * entities when applied.
 */

export type Slot = NonNullable<Scenario['slots']>[number]

/** What a slot can match in a blueprint. */
export interface SlotEntity {
  entity: number
  name: string
  /** Prototype type, when known. */
  type?: string
  /** A train stop's station name. */
  station?: string
}

const isEntityRef = (v: unknown): v is { entity: number } =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  Number.isInteger((v as { entity?: unknown }).entity)

const isSlotRef = (v: unknown): v is { slot: string } =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  typeof (v as { slot?: unknown }).slot === 'string'

/**
 * A copy of `value` with every entity reference (`{ entity: n }` on its own)
 * and slot reference (`{ slot: id }`) replaced by `map`'s result. Scenarios
 * hold references in many places (targets, conditions, networks, stops), and
 * nothing else in them has that shape.
 */
function mapRefs<T>(value: T, map: (ref: { entity: number } | { slot: string }) => unknown): T {
  const walk = (v: unknown): unknown => {
    if (isEntityRef(v) || isSlotRef(v)) return map(v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(value) as T
}

/** Every entity a scenario refers to, in the order first met. */
export function referencedEntities(s: Scenario): number[] {
  const out: number[] = []
  mapRefs(s, (ref) => {
    if ('entity' in ref && !out.includes(ref.entity)) out.push(ref.entity)
    return ref
  })
  return out
}

/** Every slot id a scenario refers to. */
function referencedSlots(s: Scenario): string[] {
  const out: string[] = []
  mapRefs(s, (ref) => {
    if ('slot' in ref && !out.includes(ref.slot)) out.push(ref.slot)
    return ref
  })
  return out
}

/** A station name's text without its rich text tags (icons, colours), spaces collapsed. */
function withoutTags(station: string): string {
  return parseRichText(station)
    .map((n) => (n.type === 'text' ? n.text : ' '))
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

/** The longest slot label the scenario schema takes. */
const MAX_LABEL = 100

/** The first of `make(1)`, `make(2)`, … that `taken` does not hold. */
function firstFree(make: (n: number) => string, taken: ReadonlySet<string>): string {
  let n = 1
  let value = make(n)
  while (taken.has(value)) {
    n += 1
    value = make(n)
  }
  return value
}

/**
 * A slot's default label: "Iron Unload stop", or the entity's name, numbered
 * when taken. The name is cut short so that it, " stop" and the number fit in
 * MAX_LABEL.
 */
function slotLabel(e: SlotEntity | undefined, entity: number, taken: Set<string>): string {
  const station = e?.station
  const name =
    station === undefined ? (e?.name ?? `entity #${entity}`) : withoutTags(station) || 'Unnamed'
  const kind = station === undefined ? '' : ' stop'
  const label = firstFree((n) => {
    const tail = n > 1 ? `${kind} ${n}` : kind
    return `${name.slice(0, MAX_LABEL - tail.length).trimEnd()}${tail}`
  }, taken)
  taken.add(label)
  return label
}

/** A slot's match: stops by station, other entities by prototype name and type. */
function slotMatch(e: SlotEntity | undefined): Slot['match'] {
  if (!e) return {}
  if (e.station !== undefined) return { station: e.station }
  return { name: e.name, ...(e.type ? { type: e.type } : {}) }
}

/**
 * The scenario as a shared one: each entity it refers to becomes a slot,
 * labelled and matched from `entities`. Slots already in it are kept.
 */
export function toShared(s: Scenario, entities: readonly SlotEntity[]): Scenario {
  const byNumber = new Map(entities.map((e) => [e.entity, e]))
  const slots: Slot[] = [...(s.slots ?? [])]
  const taken = new Set(slots.map((x) => x.label))
  // Ids of slots and of slot references: an applied scenario keeps its unbound
  // references without their slots, and a new slot must not join one of them.
  const ids = new Set([...slots.map((x) => x.id), ...referencedSlots(s)])
  const slotOf = new Map<number, string>()
  for (const entity of referencedEntities(s)) {
    const id = firstFree((n) => (n > 1 ? `s${entity}-${n}` : `s${entity}`), ids)
    ids.add(id)
    slotOf.set(entity, id)
    const e = byNumber.get(entity)
    slots.push({ id, label: slotLabel(e, entity, taken), match: slotMatch(e) })
  }
  const shared = mapRefs(s, (ref) => ('entity' in ref ? { slot: slotOf.get(ref.entity)! } : ref))
  const out: Scenario = { ...shared, slots }
  delete out.from
  return out
}

const plainName = (station: string): string => withoutTags(station).toLowerCase()

/** A default binding being built: each slot's entity, and the entities taken. */
interface Matching {
  out: Map<string, number | undefined>
  used: Set<number>
}

function take(m: Matching, slot: Slot, e: SlotEntity | undefined): void {
  m.out.set(slot.id, e?.entity)
  if (e) m.used.add(e.entity)
}

/** Binds each station slot without a stop yet to the first free stop whose station `same` accepts. */
function matchStops(
  m: Matching,
  slots: readonly Slot[],
  stops: readonly SlotEntity[],
  same: (stop: string, wanted: string) => boolean
): void {
  for (const slot of slots) {
    const station = slot.match.station
    if (station === undefined || m.out.get(slot.id) !== undefined) continue
    take(
      m,
      slot,
      stops.find((e) => !m.used.has(e.entity) && same(e.station!, station))
    )
  }
}

/** The one free entity that `fits`, or none when no entity or several do. */
function onlyFree(
  m: Matching,
  entities: readonly SlotEntity[],
  fits: (e: SlotEntity) => boolean
): SlotEntity | undefined {
  const found = entities.filter((e) => !m.used.has(e.entity) && fits(e))
  return found.length === 1 ? found[0] : undefined
}

/**
 * The entity each slot binds to by default, or none:
 * 1. stops by station name, exact first, then ignoring case and rich text;
 * 2. other slots by `name`, then `type`, only when exactly one unbound entity fits.
 */
export function matchSlots(
  slots: readonly Slot[],
  entities: readonly SlotEntity[]
): Map<string, number | undefined> {
  const m: Matching = { out: new Map(), used: new Set() }
  const stops = entities.filter((e) => e.station !== undefined)
  // Stops first, exact names before loose ones, so a loose match never takes an exact one's stop.
  matchStops(m, slots, stops, (a, b) => a === b)
  matchStops(m, slots, stops, (a, b) => plainName(a) === plainName(b))
  for (const slot of slots) {
    if (slot.match.station !== undefined) continue
    const { name, type } = slot.match
    const byName = name === undefined ? undefined : onlyFree(m, entities, (e) => e.name === name)
    const byType = type === undefined ? undefined : onlyFree(m, entities, (e) => e.type === type)
    take(m, slot, byName ?? byType)
  }
  return m.out
}

/**
 * A shared scenario bound to a blueprint: slot references become the mapped
 * entities (unmapped ones stay slots, so those parts are unbound), the slots
 * go, and `from` notes the shared scenario. An arrival whose stop slot binds
 * to a stop takes that stop's station name, since a loose match may differ
 * in case or tags.
 */
export function bindShared(
  s: Scenario,
  mapping: ReadonlyMap<string, number | undefined>,
  sharedId: string,
  id: string,
  entities: readonly SlotEntity[] = []
): Scenario {
  const stations = new Map(
    entities.flatMap((e) => (e.station === undefined ? [] : [[e.entity, e.station] as const]))
  )
  const arrivals = s.arrivals.map((a) => {
    const slot = a.stop && 'slot' in a.stop ? a.stop.slot : undefined
    const entity = slot === undefined ? undefined : mapping.get(slot)
    const station = entity === undefined ? undefined : stations.get(entity)
    return station === undefined ? a : { ...a, station }
  })
  const bound = mapRefs({ ...s, arrivals }, (ref) => {
    if (!('slot' in ref)) return ref
    const entity = mapping.get(ref.slot)
    return entity === undefined ? ref : { entity }
  })
  const out: Scenario = { ...bound, id, from: sharedId }
  delete out.slots
  return out
}

// --- The library's index -------------------------------------------------------

export const SHARED_VERSION = 1
export const MAX_SHARED_SCENARIOS = 5000

const ID = /^[0-9a-f-]{36}$/

/** Whether `id` is a shared scenario id (a UUID), safe to build a file name from. */
export const isSharedId = (id: unknown): id is string => typeof id === 'string' && ID.test(id)

const SharedEntrySchema = z.object({
  id: z.string().regex(ID),
  title: z.string().trim().min(1).max(100),
  description: z.string().max(2000).optional(),
  /** Slot labels, for the list and search. */
  slots: z.array(z.string().max(100)).max(1000).default([]),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40)
})

export type SharedEntry = z.infer<typeof SharedEntrySchema>

export interface SharedIndex {
  version: typeof SHARED_VERSION
  entries: SharedEntry[]
}

export const emptySharedIndex = (): SharedIndex => ({ version: SHARED_VERSION, entries: [] })

/** The valid entries of an untrusted index (first of duplicate ids). */
export function sanitizeSharedIndex(value: unknown): SharedIndex {
  const list = (value as { entries?: unknown } | null)?.entries
  const seen = new Set<string>()
  const entries: SharedEntry[] = []
  for (const item of Array.isArray(list) ? list : []) {
    const parsed = SharedEntrySchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    seen.add(parsed.data.id)
    entries.push(parsed.data)
    if (entries.length >= MAX_SHARED_SCENARIOS) break
  }
  return { version: SHARED_VERSION, entries }
}

/** Entries with every word of `query` in their title, description or slot labels; all for an empty query. Newest first. */
export function searchShared(index: SharedIndex, query: string): SharedEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return index.entries
    .filter((e) => {
      const text = [e.title, e.description ?? '', ...e.slots].join('\n').toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title))
}
