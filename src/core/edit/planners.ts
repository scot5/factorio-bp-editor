import { isJsonObject, type JsonObject, type JsonValue } from '../codec/json'
import { getNode, type BookPath, type EnvelopeNode } from '../model'
import { comparatorOf, withKey } from './circuit'
import { CommandRejected, defineCommand } from './command'
import { setItemKey } from './book'
import { insertKey } from './wires'

/**
 * Deconstruction and upgrade planner settings (docs/spec/05-editing.md §
 * Planners). The forms build new values with the helpers below and write them
 * with one generic command, as the circuit forms do.
 */

export type PlannerKind = 'deconstruction_planner' | 'upgrade_planner'

/** Key order of `settings` per planner (corpus survey, M5 step 8b). */
export const SETTINGS_ORDER: Record<PlannerKind, readonly string[]> = {
  deconstruction_planner: [
    'entity_filters',
    'entity_filter_mode',
    'trees_and_rocks_only',
    'tile_filter_mode',
    'tile_selection_mode',
    'tile_filters',
    'icons'
  ],
  upgrade_planner: ['mappers', 'icons']
}

export function isPlanner(node: EnvelopeNode): node is EnvelopeNode & { kind: PlannerKind } {
  return node.kind === 'deconstruction_planner' || node.kind === 'upgrade_planner'
}

/** A planner's `settings` object (empty when absent). */
export function settingsOf(node: EnvelopeNode): JsonObject {
  const settings = node.payload['settings']
  return isJsonObject(settings) ? settings : {}
}

export interface SetPlannerSettingsArgs {
  path: BookPath
  /** `settings` keys to set; `undefined` removes one. */
  values: Readonly<Record<string, JsonValue | undefined>>
  /** Undo label. */
  label: string
}

/**
 * Sets keys of a planner's `settings`. An existing key keeps its place; a new
 * one goes where the game writes it (`SETTINGS_ORDER`).
 */
export const setPlannerSettings = defineCommand<SetPlannerSettingsArgs>({
  name: 'setPlannerSettings',
  label: (args) => args.label,
  run(draft, args) {
    const node = getNode(draft, args.path)
    if (!node) throw new CommandRejected('That book slot no longer exists.')
    if (!isPlanner(node)) throw new CommandRejected('That item is not a planner.')
    let settings = node.payload['settings']
    if (!isJsonObject(settings)) {
      if (Object.values(args.values).every((v) => v === undefined)) return
      setItemKey(node, 'settings', {})
      settings = node.payload['settings'] as JsonObject
    }
    const order = SETTINGS_ORDER[node.kind]
    for (const [key, value] of Object.entries(args.values)) {
      if (value === undefined) delete settings[key]
      else if (key in settings) settings[key] = value
      else insertKey(settings, key, value, order)
    }
  }
})

// ---------------------------------------------------------------------------
// Slot lists: `entity_filters`, `tile_filters`, `mappers` ({ …, index }, 0-based, sparse)

/** The entries of a slot list with a numeric `index`, in index order. */
export function slotsOf(list: JsonValue | undefined): JsonObject[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((e): e is JsonObject => isJsonObject(e) && typeof e['index'] === 'number')
    .toSorted((a, b) => (a['index'] as number) - (b['index'] as number))
}

/** The first index at or after `from` that no entry uses. */
export function firstFreeIndex(list: JsonValue | undefined, from = 0): number {
  const used = new Set(slotsOf(list).map((e) => e['index'] as number))
  let index = Math.max(0, from)
  while (used.has(index)) index++
  return index
}

/**
 * A copy of the list with the entry at `index` replaced by `entry` (`index`
 * written last, as the game does), or removed for `undefined`. Other entries
 * keep their JSON and the list stays in index order. An empty list is
 * `undefined`, as the game omits it.
 */
export function withSlot(
  list: JsonValue | undefined,
  index: number,
  entry: JsonObject | undefined
): JsonValue[] | undefined {
  const old = Array.isArray(list) ? list : []
  const kept = old.filter((e) => !(isJsonObject(e) && e['index'] === index))
  if (entry) {
    const slot: JsonObject = { ...entry }
    delete slot['index']
    slot['index'] = index
    const at = kept.findIndex((e) => isJsonObject(e) && (e['index'] as number) > index)
    if (at < 0) kept.push(slot)
    else kept.splice(at, 0, slot)
  }
  return kept.length ? kept : undefined
}

// ---------------------------------------------------------------------------
// Quality filters (`quality` + `comparator`; no quality = any quality)

/** Quality comparators the game offers on filters, in its menu order. */
export const QUALITY_COMPARATORS = ['=', '≠', '>', '<', '≥', '≤'] as const

export interface QualityFilter {
  /** `undefined`: any quality. */
  quality?: string
  /** Defaults to `=` when a quality is set. */
  comparator?: string
}

/** The quality filter of a filter or mapper source. */
export function qualityFilterOf(obj: JsonValue | undefined): QualityFilter {
  if (!isJsonObject(obj) || typeof obj['quality'] !== 'string') return {}
  const comparator = typeof obj['comparator'] === 'string' ? comparatorOf(obj) : '='
  return { quality: obj['quality'], comparator }
}

/** New filters and sources match normal quality only (`=`), as the game writes most of them. */
export const DEFAULT_QUALITY_FILTER: Required<QualityFilter> = {
  quality: 'normal',
  comparator: '='
}

const FILTER_ORDER = ['type', 'name', 'quality', 'comparator', 'module_filter', 'index']

/** A copy of a filter or mapper source with its quality filter set. */
export function withQualityFilter(obj: JsonObject, filter: QualityFilter): JsonObject {
  if (!filter.quality)
    return withKey(
      withKey(obj, 'quality', undefined, FILTER_ORDER),
      'comparator',
      undefined,
      FILTER_ORDER
    )
  const out = withKey(obj, 'quality', filter.quality, FILTER_ORDER)
  return withKey(out, 'comparator', filter.comparator ?? '=', FILTER_ORDER)
}

// ---------------------------------------------------------------------------
// Deconstruction planner

/** `entity_filter_mode` / `tile_filter_mode`: absent (0) whitelist, 1 blacklist. */
export type FilterMode = 'whitelist' | 'blacklist'

export function filterModeOf(value: JsonValue | undefined): FilterMode {
  return value === 1 ? 'blacklist' : 'whitelist'
}

/** The value to write for a filter mode (`undefined` removes the key, the default). */
export function filterModeValue(mode: FilterMode): number | undefined {
  return mode === 'blacklist' ? 1 : undefined
}

/** `tile_selection_mode` values (`defines.deconstruction_item.tile_selection_mode`). */
export const TILE_SELECTION_MODES = [
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Always' },
  { value: 2, label: 'Never' },
  { value: 3, label: 'Only tiles' }
] as const

export function tileSelectionModeOf(value: JsonValue | undefined): number {
  return typeof value === 'number' && value >= 0 && value <= 3 ? value : 0
}

/** A new entity filter: `{ name, quality, comparator }` (the index is added by `withSlot`). */
export function newEntityFilter(name: string): JsonObject {
  return { name, ...DEFAULT_QUALITY_FILTER }
}

/** A copy of a filter with another prototype name; other keys are kept. */
export function withFilterName(filter: JsonObject, name: string): JsonObject {
  return withKey(filter, 'name', name, FILTER_ORDER)
}

// ---------------------------------------------------------------------------
// Upgrade planner

/** One side of a mapper: `{ type: 'entity' | 'item', name }`. */
export interface MapperTarget {
  type: 'entity' | 'item'
  name: string
}

/** The picker key of a mapper side: `entity/<name>` or `item/<name>`. */
export function mapperKey(target: MapperTarget): string {
  return `${target.type}/${target.name}`
}

export function mapperOfKey(key: string): MapperTarget {
  const slash = key.indexOf('/')
  const type = key.slice(0, slash)
  return { type: type === 'item' ? 'item' : 'entity', name: key.slice(slash + 1) }
}

/** The target of a mapper's `from` or `to`, or undefined when unset. */
export function mapperTargetOf(side: JsonValue | undefined): MapperTarget | undefined {
  if (!isJsonObject(side) || typeof side['name'] !== 'string' || !side['name']) return undefined
  return { type: side['type'] === 'item' ? 'item' : 'entity', name: side['name'] }
}

const DESTINATION_ORDER = ['type', 'name', 'quality', 'module_limit', 'module_slots']

/** Keys that only make sense for one target type; dropped when the type changes. */
const TYPE_KEYS: Readonly<Record<MapperTarget['type'], readonly string[]>> = {
  entity: ['module_slots'],
  item: ['module_limit', 'module_filter']
}

/**
 * A copy of a mapper side pointing at `target`. Quality keys are kept; keys of
 * the other target type (`module_slots`, `module_limit`, `module_filter`) are
 * dropped when the type changes. A new source gets the default quality filter.
 */
export function withMapperTarget(
  side: JsonValue | undefined,
  target: MapperTarget,
  role: 'from' | 'to'
): JsonObject {
  const order = role === 'from' ? FILTER_ORDER : DESTINATION_ORDER
  if (!isJsonObject(side))
    return role === 'from'
      ? { type: target.type, name: target.name, ...DEFAULT_QUALITY_FILTER }
      : { type: target.type, name: target.name }
  let out = side
  if (side['type'] !== target.type) {
    out = { ...side }
    for (const key of TYPE_KEYS[target.type === 'item' ? 'entity' : 'item']) delete out[key]
  }
  return withKey(withKey(out, 'type', target.type, order), 'name', target.name, order)
}

/** A copy of a mapper destination with its quality (normal is written as no quality). */
export function withDestinationQuality(side: JsonObject, quality: string | undefined): JsonObject {
  return withKey(
    side,
    'quality',
    quality && quality !== 'normal' ? quality : undefined,
    DESTINATION_ORDER
  )
}

/** A copy of an item destination with its `module_limit` (0 or `undefined`: no limit). */
export function withModuleLimit(side: JsonObject, limit: number | undefined): JsonObject {
  return withKey(side, 'module_limit', limit ? limit : undefined, DESTINATION_ORDER)
}

const MAPPER_ORDER = ['from', 'to', 'index']

/** A copy of a mapper with one side set (`undefined` clears it). */
export function withMapperSide(
  mapper: JsonObject | undefined,
  role: 'from' | 'to',
  side: JsonObject | undefined
): JsonObject {
  return withKey(mapper, role, side, MAPPER_ORDER)
}

/** True when a mapper has neither side left: the slot should go. */
export function isEmptyMapper(mapper: JsonObject): boolean {
  return !isJsonObject(mapper['from']) && !isJsonObject(mapper['to'])
}
