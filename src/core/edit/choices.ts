import { moduleLimits } from '../analysis/effects'
import { byOrder, displayName, type NameCategory, type PrototypeDb } from '../prototypes'

/**
 * Option lists for the inspector's pickers (docs/spec/05-editing.md § Inspector
 * editing), sorted as the game's menus: by item group, subgroup and `order`.
 * They all need game data; without it the inspector shows values read-only.
 */

export interface Choice {
  name: string
  /** Icon folder and name category. */
  kind: 'item' | 'recipe' | 'quality' | 'fluid' | 'virtual-signal'
  /** Display name (the internal name without locale). */
  label: string
  /** What the picker reports when names repeat across kinds (signals: `fluid/water`); default `name`. */
  key?: string
}

/** Recipe categories never picked in a machine: parameter recipes of parametrised blueprints. */
const PARAMETER_CATEGORY = 'parameters'

interface Sortable {
  name: string
  group: string
  subgroup: string
  order: string
}

/** Sort key of an item (or an item-like prototype) in the crafting menu. */
function itemSortKey(db: PrototypeDb, name: string, subgroup?: string, order?: string): Sortable {
  const item = db.items[name]
  const sub = subgroup ?? item?.subgroup ?? 'other'
  const group = db.itemSubgroups?.[sub]?.group ?? 'other'
  return {
    name,
    group: db.itemGroups?.[group]?.order ?? '',
    subgroup: db.itemSubgroups?.[sub]?.order ?? '',
    order: order ?? item?.order ?? ''
  }
}

function menuOrder(a: Sortable, b: Sortable): number {
  return (
    byOrder({ order: a.group, name: '' }, { order: b.group, name: '' }) ||
    byOrder({ order: a.subgroup, name: '' }, { order: b.subgroup, name: '' }) ||
    byOrder(a, b)
  )
}

function choices(
  db: PrototypeDb,
  keys: Sortable[],
  kind: Choice['kind'],
  category: NameCategory
): Choice[] {
  return keys
    .toSorted(menuOrder)
    .map((k) => ({ name: k.name, kind, label: displayName(db, category, k.name) }))
}

/** A signal type as blueprints write it: `item` (or absent), `fluid`, `virtual`. */
export type SignalType = 'item' | 'fluid' | 'virtual'

/** The picker key of a signal: the name for items, else `<type>/<name>`. */
export function signalKey(type: string | undefined, name: string): string {
  return !type || type === 'item' ? name : `${type}/${name}`
}

/** The signal a picker key stands for (see `signalKey`). */
export function signalOfKey(key: string): { type: SignalType; name: string } {
  const slash = key.indexOf('/')
  const type = key.slice(0, slash)
  if (slash > 0 && (type === 'fluid' || type === 'virtual'))
    return { type, name: key.slice(slash + 1) }
  return { type: 'item', name: key }
}

/**
 * Items, fluids and virtual signals for signal pickers, in the game's menu
 * order (fluids sit in their item group's tab, virtual signals in Signals).
 */
export function signalChoices(db: PrototypeDb): Choice[] {
  type Keyed = Sortable & { choice: Choice }
  const keyed: Keyed[] = []
  for (const [name, item] of Object.entries(db.items))
    if (!item.hidden)
      keyed.push({
        ...itemSortKey(db, name),
        choice: { name, kind: 'item', label: displayName(db, 'item', name) }
      })
  const others = [
    ['fluid', 'fluid', db.fluids, db.signals?.fluid] as const,
    ['virtual', 'virtual-signal', db.virtualSignals, db.signals?.virtual] as const
  ]
  for (const [type, kind, names, protos] of others)
    for (const name of names) {
      const proto = protos?.[name]
      if (proto?.hidden) continue
      keyed.push({
        ...itemSortKey(db, name, proto?.subgroup ?? 'other', proto?.order ?? ''),
        choice: { name, kind, label: displayName(db, kind, name), key: signalKey(type, name) }
      })
    }
  return keyed.toSorted(menuOrder).map((k) => k.choice)
}

/**
 * Recipes an entity can craft: visible recipes sharing one of its crafting
 * categories, sorted by their main product. Empty for machines without
 * crafting categories or with a fixed recipe.
 */
export function recipeChoices(db: PrototypeDb, entity: string): Choice[] {
  const stats = db.entities[entity]?.stats
  const categories = stats?.craftingCategories
  if (!categories || stats.fixedRecipe) return []
  const keys = Object.entries(db.recipes)
    .filter(
      ([, r]) =>
        !r.hidden &&
        !r.categories.includes(PARAMETER_CATEGORY) &&
        r.categories.some((c) => categories.includes(c))
    )
    .map(([name, r]) => {
      const main = r.results[0]?.type === 'item' ? r.results[0].name : undefined
      const key = main ? itemSortKey(db, main) : itemSortKey(db, name)
      return { ...key, name }
    })
  return choices(db, keys, 'recipe', 'recipe')
}

/**
 * Modules an entity accepts while it runs `recipe`: every module item that
 * breaks none of the machine's or the recipe's limits (06 § 6 `invalid-module`).
 */
export function moduleChoices(db: PrototypeDb, entity: string, recipe?: string): Choice[] {
  const stats = db.entities[entity]?.stats
  if (!stats?.moduleSlots) return []
  const recipeProto = recipe ? db.recipes[recipe] : undefined
  const keys = Object.entries(db.items)
    .filter(
      ([name, item]) =>
        item.module && !item.hidden && moduleLimits(db, stats, recipeProto, name).length === 0
    )
    .map(([name]) => itemSortKey(db, name))
  return choices(db, keys, 'item', 'item')
}

/** Every visible item, for filters. */
export function itemChoices(db: PrototypeDb): Choice[] {
  const keys = Object.entries(db.items)
    .filter(([, item]) => !item.hidden)
    .map(([name]) => itemSortKey(db, name))
  return choices(db, keys, 'item', 'item')
}

/** Visible qualities by level. */
export function qualityChoices(db: PrototypeDb): Choice[] {
  return Object.entries(db.qualities)
    .filter(([, q]) => !q.hidden)
    .toSorted(
      ([an, a], [bn, b]) =>
        a.level - b.level || byOrder({ order: '', name: an }, { order: '', name: bn })
    )
    .map(([name]) => ({ name, kind: 'quality' as const, label: displayName(db, 'quality', name) }))
}
