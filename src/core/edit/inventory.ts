import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { withItem, withKey } from './circuit'
import type { ItemFilter } from './properties'

/**
 * Inventory settings (docs/spec/05-editing.md § Inspector editing): cargo
 * wagon slot filters and limit (`inventory`, `BlueprintInventoryWithFilters`),
 * infinity chest filters (`infinity_settings`, `BlueprintInfinityInventorySettings`)
 * and the infinity pipe's fluid (`infinity_settings`, `InfinityPipeFilter`).
 */

const objects = (v: JsonValue | undefined): JsonObject[] =>
  Array.isArray(v) ? v.filter(isJsonObject) : []

/** The slot filters and limit of a wagon's `inventory`. */
export function inventoryOf(v: JsonValue | undefined): { filters: ItemFilter[]; bar?: number } {
  if (!isJsonObject(v)) return { filters: [] }
  const filters = objects(v['filters']).filter(
    (f) => typeof f['index'] === 'number'
  ) as unknown[] as ItemFilter[]
  return typeof v['bar'] === 'number' ? { filters, bar: v['bar'] } : { filters }
}

const INVENTORY_ORDER = ['filters', 'bar']

/**
 * A wagon `inventory` with its filters or limit replaced (`undefined` removes
 * one). An inventory with neither is `null`, as the game writes it.
 */
export function withInventory(
  inventory: JsonValue | undefined,
  patch: { filters?: readonly ItemFilter[]; bar?: number }
): JsonObject | null {
  let out: JsonObject = isJsonObject(inventory) ? inventory : {}
  if ('filters' in patch)
    out = withKey(
      out,
      'filters',
      patch.filters?.length ? (patch.filters as unknown as JsonValue) : undefined,
      INVENTORY_ORDER
    )
  if ('bar' in patch) out = withKey(out, 'bar', patch.bar, INVENTORY_ORDER)
  return Object.keys(out).length ? out : null
}

/** The first slot (1-based) without a filter, up to `size`; undefined when all are set. */
export function freeSlot(
  filters: readonly ItemFilter[],
  size: number | undefined
): number | undefined {
  const used = new Set(filters.map((f) => f.index))
  for (let i = 1; size === undefined || i <= size; i++) if (!used.has(i)) return i
  return undefined
}

/** Infinity chest filter modes, as the game writes them (`at-least` is the default). */
export const INFINITY_MODES = ['at-least', 'at-most', 'exactly'] as const

/** Infinity pipe modes (`at-least` is the default). */
export const INFINITY_PIPE_MODES = ['at-least', 'at-most', 'exactly', 'add', 'remove'] as const

/** The filters of an infinity chest's `infinity_settings`. */
export function infinityFiltersOf(settings: JsonValue | undefined): JsonObject[] {
  return isJsonObject(settings) ? objects(settings['filters']) : []
}

const SETTINGS_ORDER = ['remove_unfiltered_items', 'filters']
const INFINITY_FILTER_ORDER = ['name', 'quality', 'count', 'mode', 'index']

export interface InfinityFilterPatch {
  item?: { name: string; quality?: string }
  count?: number
  mode?: string
}

/** An infinity filter with `patch` applied (`index`: for a new filter). */
function patchedInfinityFilter(
  filter: JsonObject | undefined,
  index: number,
  patch: InfinityFilterPatch,
  count: number
): JsonObject {
  let f: JsonObject = filter ?? { index }
  const set = (key: string, value: JsonValue | undefined): void => {
    f = withKey(f, key, value, INFINITY_FILTER_ORDER)
  }
  if (patch.item) {
    const q = patch.item.quality
    set('name', patch.item.name)
    set('quality', q && q !== 'normal' ? q : undefined)
    if (!('count' in f)) set('count', count)
    if (!('mode' in f)) set('mode', 'at-least')
  }
  if (patch.count !== undefined) set('count', patch.count)
  if (patch.mode !== undefined) set('mode', patch.mode)
  return f
}

/**
 * `infinity_settings` with filter `i` changed (the list's length adds one) or
 * removed with `null`. New filters are `{ name, count, mode: 'at-least', index }`
 * with the next free `index` and `count` (one stack); `quality` is written
 * when not normal. Undefined when nothing is left.
 */
export function withInfinityFilter(
  settings: JsonValue | undefined,
  i: number,
  patch: InfinityFilterPatch | null,
  count = 1
): JsonObject | undefined {
  const filters = infinityFiltersOf(settings)
  const next =
    Math.max(0, ...filters.map((f) => (typeof f['index'] === 'number' ? f['index'] : 0))) + 1
  const list = withItem(filters, i, patch && patchedInfinityFilter(filters[i], next, patch, count))
  const base = isJsonObject(settings) ? settings : {}
  const out = withKey(base, 'filters', list.length ? list : undefined, SETTINGS_ORDER)
  return Object.keys(out).length ? out : undefined
}

/** `infinity_settings` with `remove_unfiltered_items` set (false, the default, removes it). */
export function withRemoveUnfiltered(
  settings: JsonValue | undefined,
  on: boolean
): JsonObject | undefined {
  const out = withKey(
    isJsonObject(settings) ? settings : {},
    'remove_unfiltered_items',
    on || undefined,
    SETTINGS_ORDER
  )
  return Object.keys(out).length ? out : undefined
}

const PIPE_ORDER = ['name', 'percentage', 'temperature', 'mode']

export interface InfinityPipePatch {
  /** The fluid; `null` removes the setting. */
  fluid?: string | null
  /** Fill, 1 = 100 %. */
  percentage?: number
  /** `undefined` with the key present: the fluid's default temperature. */
  temperature?: number
  mode?: string
}

/**
 * An infinity pipe's `infinity_settings` with `patch` applied. A new setting
 * is `{ name, percentage: 1, mode: 'at-least' }`; removing the fluid removes it.
 */
export function withInfinityPipe(
  settings: JsonValue | undefined,
  patch: InfinityPipePatch
): JsonObject | undefined {
  if (patch.fluid === null) return undefined
  let out: JsonObject = isJsonObject(settings) ? settings : {}
  const set = (key: string, value: JsonValue | undefined): void => {
    out = withKey(out, key, value, PIPE_ORDER)
  }
  if (patch.fluid !== undefined) {
    set('name', patch.fluid)
    if (!('percentage' in out)) set('percentage', 1)
    if (!('mode' in out)) set('mode', 'at-least')
  }
  if (typeof out['name'] !== 'string') return undefined
  if (patch.percentage !== undefined) set('percentage', patch.percentage)
  if ('temperature' in patch) set('temperature', patch.temperature)
  if (patch.mode !== undefined) set('mode', patch.mode)
  return out
}
