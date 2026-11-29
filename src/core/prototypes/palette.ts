import { ENTITY_SIZES } from '../generated/entity-sizes'
import type { PrototypeDb } from './db'
import { categoryOf, type EntityCategory } from './sizes'

/**
 * The place tool's palette (docs/spec/05-editing.md § Palette): placeable
 * entities grouped like the game's crafting menu. With game data, the items
 * that place an entity, by item group (tab) and subgroup (row) in the game's
 * `order`. Without, every entity in the fallback size table, by colour
 * category.
 */

export interface PaletteEntry {
  /** The item that places it; equals `entity` without game data. */
  item: string
  entity: string
  /** For an item that places a tile (`place_as_tile`): the tile, which `entity` repeats. */
  tile?: string
  /** Hidden from the game's crafting menu (loaders, infinity chests, …): shown when searching. */
  hidden: boolean
}

export interface PaletteSubgroup {
  name: string
  entries: PaletteEntry[]
}

export interface PaletteGroup {
  /** The item group, or the entity category without game data. */
  name: string
  /** Whether `name` is an item group (it has an icon and a display name). */
  itemGroup: boolean
  subgroups: PaletteSubgroup[]
}

const compare = (a: string, b: string): number => {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/** The game sorts by `order` string, then by name (both compared bytewise). */
export const byOrder = (
  a: { order: string; name: string },
  b: { order: string; name: string }
): number => compare(a.order, b.order) || compare(a.name, b.name)

/**
 * Items that place an entity or a tile in the DB, grouped and sorted as in the
 * crafting menu (tile items such as concrete sit in their own rows there).
 */
export function paletteFromDb(db: PrototypeDb): PaletteGroup[] {
  const groups = db.itemGroups ?? {}
  const subgroups = db.itemSubgroups ?? {}
  const rows = new Map<string, { order: string; name: string; entry: PaletteEntry }[]>()
  const placed = new Set<string>()
  const tileOf = tilesByItem(db)
  const placesEntity = (item: { placeResult?: string }): boolean =>
    item.placeResult !== undefined && db.entities[item.placeResult] !== undefined
  const items = Object.entries(db.items)
    .filter(([name, item]) => placesEntity(item) || tileOf.has(name))
    .map(([name, item]) => ({ name, order: item.order ?? '', item }))
    .sort(byOrder)
  for (const { name, order, item } of items) {
    const tile = placesEntity(item) ? undefined : tileOf.get(name)
    const entity = tile ?? item.placeResult!
    const key = tile ? `tile:${tile}` : entity
    if (placed.has(key)) continue // the first item in order places it
    placed.add(key)
    const subgroup = item.subgroup && subgroups[item.subgroup] ? item.subgroup : 'other'
    const row = rows.get(subgroup) ?? []
    const entry: PaletteEntry = { item: name, entity, hidden: item.hidden === true }
    if (tile) entry.tile = tile
    row.push({ name, order, entry })
    rows.set(subgroup, row)
  }
  const tabs = new Map<string, { order: string; name: string; rows: PaletteSubgroup[] }>()
  const sortedRows = [...rows.keys()]
    .map((name) => ({ name, order: subgroups[name]?.order ?? '' }))
    .sort(byOrder)
  for (const { name } of sortedRows) {
    const group = subgroups[name]?.group ?? 'other'
    const tab = tabs.get(group) ?? { name: group, order: groups[group]?.order ?? '', rows: [] }
    tab.rows.push({ name, entries: rows.get(name)!.map((r) => r.entry) })
    tabs.set(group, tab)
  }
  return [...tabs.values()].sort(byOrder).map((tab) => ({
    name: tab.name,
    itemGroup: groups[tab.name] !== undefined,
    subgroups: tab.rows
  }))
}

/**
 * The tile each item lays. An item places its own `place_as_tile` tile; other
 * tiles may name it in `placeable_by` too (Space Age frozen concrete), so
 * those come second.
 */
function tilesByItem(db: PrototypeDb): Map<string, string> {
  const tileOf = new Map<string, string>()
  for (const [name, item] of Object.entries(db.items))
    if (item.placeAsTile && db.tileItems?.[item.placeAsTile]) tileOf.set(name, item.placeAsTile)
  for (const [tile, items] of Object.entries(db.tileItems ?? {}))
    for (const { item } of items) if (!tileOf.has(item)) tileOf.set(item, tile)
  return tileOf
}

/** Category order of the fallback palette, close to the game's tabs. */
const FALLBACK_ORDER: readonly EntityCategory[] = [
  'storage',
  'belt',
  'inserter',
  'power',
  'fluid',
  'rail',
  'vehicle',
  'logistics',
  'circuit',
  'machine',
  'module',
  'defense',
  'other'
]

/** Every entity in the fallback size table, one group per colour category (no game data). */
export function paletteFallback(
  sizes: Readonly<Record<string, readonly [string, number, number]>> = ENTITY_SIZES
): PaletteGroup[] {
  const byCategory = new Map<EntityCategory, PaletteEntry[]>()
  for (const name of Object.keys(sizes).sort((a, b) => a.localeCompare(b))) {
    const [type, width, height] = sizes[name]!
    const category = categoryOf({ type, width, height })
    const list = byCategory.get(category) ?? []
    list.push({ item: name, entity: name, hidden: false })
    byCategory.set(category, list)
  }
  return FALLBACK_ORDER.filter((c) => byCategory.has(c)).map((c) => ({
    name: c,
    itemGroup: false,
    subgroups: [{ name: c, entries: byCategory.get(c)! }]
  }))
}

/**
 * Entries whose display name or internal name holds every word of `query`
 * (case-insensitive), hidden ones included. A name equal to the query comes
 * first, then names starting with it, then the rest; each in palette order.
 */
export function searchPalette(
  groups: readonly PaletteGroup[],
  query: string,
  nameOf: (entry: PaletteEntry) => string
): PaletteEntry[] {
  return searchByName(
    groups.flatMap((g) => g.subgroups.flatMap((row) => row.entries)),
    query,
    (entry) => [nameOf(entry), entry.item, entry.entity]
  )
}

/**
 * The values whose names hold every word of `query` (case-insensitive, `-`
 * as a space), ranked: a name equal to the query first, then names starting
 * with it, then the rest; each group in input order. Empty for an empty query.
 */
export function searchByName<T>(
  values: readonly T[],
  query: string,
  namesOf: (value: T) => string[]
): T[] {
  const words = normalize(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const phrase = words.join(' ')
  const ranked: { value: T; rank: number }[] = []
  for (const value of values) {
    const rank = searchRank(namesOf(value).map(normalize), words, phrase)
    if (rank !== undefined) ranked.push({ value, rank })
  }
  return ranked.toSorted((a, b) => a.rank - b.rank).map((r) => r.value)
}

const normalize = (text: string): string => text.toLowerCase().replaceAll('-', ' ')

/** 0 for an exact name, 1 for a name starting with the phrase, 2 for any other match, else undefined. */
function searchRank(names: string[], words: string[], phrase: string): number | undefined {
  const text = names.join('|')
  if (!words.every((w) => text.includes(w))) return undefined
  if (names.includes(phrase)) return 0
  return names.some((n) => n.startsWith(phrase)) ? 1 : 2
}
