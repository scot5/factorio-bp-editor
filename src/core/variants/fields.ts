import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { isPlaceholder, type VariantSignal } from './types'

/**
 * Where a blueprint refers to an id parameter, and which numbers a number
 * parameter replaces (docs/spec/10-variants.md § Resolving).
 *
 * Settings live in the entities (minus their structural keys), the train and
 * platform schedules, and the icons. Tiles, wires, stock connections,
 * snapping and the parameter list itself are never walked.
 *
 * Number parameters: the game replaces every use of the value in settings
 * (checked in game, 2026-12-07). Settings also hold numbers that are not
 * amounts: indexes, enum modes, speaker instrument and note ids, colour
 * components. Those are skipped, so a parameter whose value is 0 or 1 does
 * not rewrite them.
 */

type Key = string | number
type Path = readonly Key[]
type Container = JsonObject | JsonValue[]
type Visit = (parent: Container, key: Key, value: JsonValue, path: Path) => void

/** Entity keys that are not settings. */
const ENTITY_STRUCTURE = new Set([
  'entity_number',
  'name',
  'position',
  'direction',
  'orientation',
  'mirror',
  'quality',
  'items',
  'tags'
])

/** Keys whose numbers are never amounts, wherever they are. */
const NOT_AMOUNTS = new Set(['index', 'locomotives', 'color', 'x', 'y', 'stack', 'inventory'])
/** Enum keys: read modes (`*_mode`), `circuit_mode_of_operation`, speaker instrument and note ids. */
const isNotAmount = (key: string): boolean =>
  NOT_AMOUNTS.has(key) ||
  key.endsWith('_mode') ||
  key.endsWith('_of_operation') ||
  key.endsWith('_id')

/** Visits every value below `value` (not `value` itself), skipping keys `skip` names. */
function walk(value: JsonValue, path: Path, visit: Visit, skip: (key: string) => boolean): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      const at = [...path, i]
      visit(value, i, item, at)
      walk(item, at, visit, skip)
    })
  } else if (isJsonObject(value)) {
    for (const key of Object.keys(value)) {
      if (skip(key)) continue
      const item = value[key]!
      const at = [...path, key]
      visit(value, key, item, at)
      walk(item, at, visit, skip)
    }
  }
}

/** Visits every settings value of a blueprint: entities, schedules and icons. */
function walkSettings(blueprint: JsonObject, visit: Visit, skip: (key: string) => boolean): void {
  const entities = blueprint['entities']
  if (Array.isArray(entities)) {
    entities.forEach((entity, i) => {
      if (!isJsonObject(entity)) return
      const settings = Object.fromEntries(
        Object.entries(entity).filter(([key]) => !ENTITY_STRUCTURE.has(key))
      )
      // Walk a view without the structural keys, but write through to the entity.
      for (const key of Object.keys(settings)) {
        if (skip(key)) continue
        const at = ['entities', i, key]
        visit(entity, key, entity[key]!, at)
        walk(entity[key]!, at, visit, skip)
      }
    })
  }
  for (const key of ['schedules', 'icons']) {
    const list = blueprint[key]
    if (list !== undefined) walk(list, [key], visit, skip)
  }
}

const isInteger = (value: JsonValue): value is number =>
  typeof value === 'number' && Number.isInteger(value)

/** Every whole-number amount in the blueprint's settings (for warnings). */
export function numberSlotValues(blueprint: JsonObject): number[] {
  const out: number[] = []
  walkSettings(
    blueprint,
    (_, __, value) => {
      if (isInteger(value)) out.push(value)
    },
    isNotAmount
  )
  return out
}

/**
 * Replaces every whole-number amount that `map` has a key for with its value,
 * in one pass, so swapped values do not chain. Returns how many were replaced.
 */
export function replaceNumbers(blueprint: JsonObject, map: ReadonlyMap<number, number>): number {
  let count = 0
  walkSettings(
    blueprint,
    (parent, key, value) => {
      if (isInteger(value) && map.has(value)) {
        const target = parent as Record<Key, JsonValue>
        target[key] = map.get(value)!
        count++
      }
    },
    isNotAmount
  )
  return count
}

/** What kind of reference an id was found in, for the wrong-kind warning. */
export type IdUse = 'signal' | 'recipe' | 'item' | 'other'

/**
 * The kind of a reference at `path`: inserter, loader, wagon and request
 * filters (and a splitter's `filter`) hold items; constant combinator sections
 * (under `control_behavior`) and conditions hold signals of any kind.
 */
function referenceKind(path: Path): IdUse {
  const keys = path.filter((k): k is string => typeof k === 'string')
  const owner = keys.at(-1)
  if (owner === 'filter') return 'item'
  if (owner === 'filters' && !keys.includes('control_behavior')) return 'item'
  return 'signal'
}

/**
 * Replaces references to the names in `map` with their new signals, in one
 * pass. A placeholder (`parameter-N`) only renames: the reference keeps its
 * type and tag kind. Otherwise an object whose `name` is replaced is a signal
 * or a filter: its `type` follows the new signal (left out for items, as the
 * game writes it). Either way a signal with a quality sets the reference's
 * quality, also over one it had (asked by the user on 2026-12-08: the station
 * strings write `quality: 'normal'` on every reference); a signal without one
 * leaves it. A plain string equal to a name (`recipe`, `ingredient-of`)
 * becomes the new name. `onUse` hears of every replaced reference, with the
 * index of the entity it is in (undefined in schedules and icons).
 */
export function replaceIds(
  blueprint: JsonObject,
  map: ReadonlyMap<string, VariantSignal>,
  onUse: (name: string, use: IdUse, entity: number | undefined) => void = () => {}
): void {
  walkSettings(
    blueprint,
    (parent, key, value, path) => {
      const entity = path[0] === 'entities' && typeof path[1] === 'number' ? path[1] : undefined
      const heard = (name: string, use: IdUse): void => onUse(name, use, entity)
      if (typeof value === 'string') replaceString(parent, key, value, map, heard)
      else if (isJsonObject(value)) replaceSignal(value, path, map, heard)
    },
    () => false
  )
}

/** A plain string equal to a replaced id (`recipe`), or rich text holding one. */
function replaceString(
  parent: Container,
  key: Key,
  value: string,
  map: ReadonlyMap<string, VariantSignal>,
  onUse: (name: string, use: IdUse) => void
): void {
  if (typeof key !== 'string' || key === 'name' || key === 'type') return
  const signal = map.get(value)
  const target = parent as JsonObject
  if (signal) {
    target[key] = signal.name
    onUse(value, key === 'recipe' ? 'recipe' : 'other')
  } else if (value.includes('[')) {
    const text = replaceRichText(value, map, (name) => onUse(name, 'other'))
    if (text !== value) target[key] = text
  }
}

/** A signal or filter object whose `name` is replaced. */
function replaceSignal(
  value: JsonObject,
  path: Path,
  map: ReadonlyMap<string, VariantSignal>,
  onUse: (name: string, use: IdUse) => void
): void {
  const name = value['name']
  // A schedule interrupt's `name` is its title, not a signal.
  if (typeof name !== 'string' || path.at(-2) === 'interrupts') return
  const signal = map.get(name)
  if (!signal) return
  onUse(name, referenceKind(path))
  // A placeholder renames the reference: its type stays.
  if (isPlaceholder(signal.name)) {
    value['name'] = signal.name
    if (signal.quality !== undefined) setQuality(value, signal.quality)
  } else renameSignal(value, signal)
}

/** Sets a signal's quality where it is, or right after its `name`. */
function setQuality(object: JsonObject, quality: string): void {
  if ('quality' in object) {
    object['quality'] = quality
    return
  }
  const entries = Object.entries(object)
  for (const key of Object.keys(object)) delete object[key]
  for (const [key, value] of entries) {
    object[key] = value
    if (key === 'name') object['quality'] = quality
  }
  if (!('quality' in object)) object['quality'] = quality
}

/** Rich text tag kinds by signal type (`[item=iron-plate]`, `[virtual-signal=signal-P]`). */
const TAG_OF_TYPE: Record<string, string> = {
  item: 'item',
  fluid: 'fluid',
  virtual: 'virtual-signal',
  recipe: 'recipe',
  entity: 'entity'
}
const TAG = /\[(item|fluid|virtual-signal|recipe|entity)=([^,\]]+)((?:,[^\]]*)?)\]/g

/** A tag's `,quality=…` part. */
const TAG_QUALITY = /,quality=[^,\]]*/

/**
 * Replaces signal tags in rich text (a station name such as
 * `[item=parameter-0]`), which the game fills in on placement too. The tag
 * kind follows the new signal (a placeholder keeps it); the signal's quality,
 * when it has one, replaces the tag's.
 */
export function replaceRichText(
  text: string,
  map: ReadonlyMap<string, VariantSignal>,
  onUse: (name: string) => void = () => {}
): string {
  return text.replaceAll(TAG, (tag, tagKind: string, name: string, rest: string) => {
    const signal = map.get(name)
    if (!signal) return tag
    onUse(name)
    const kind = isPlaceholder(signal.name)
      ? tagKind
      : (TAG_OF_TYPE[signal.type ?? 'item'] ?? 'item')
    return `[${kind}=${signal.name}${withTagQuality(rest, signal.quality)}]`
  })
}

/** A tag's parameters with `quality` set, in place of the one it had. */
function withTagQuality(rest: string, quality: string | undefined): string {
  if (quality === undefined) return rest
  return TAG_QUALITY.test(rest)
    ? rest.replace(TAG_QUALITY, `,quality=${quality}`)
    : `${rest},quality=${quality}`
}

/** Signal types by rich text tag kind (the reverse of `TAG_OF_TYPE`). */
const TYPE_OF_TAG: Record<string, string> = {
  item: 'item',
  fluid: 'fluid',
  'virtual-signal': 'virtual',
  recipe: 'recipe',
  entity: 'entity'
}

/**
 * The signals, items, fluids and recipes the settings refer to, by name, with
 * the type they are first seen as (docs/spec/10-variants.md § Settings
 * values): objects with a `name` (signals, filters), `recipe` strings and
 * rich text tags. A schedule interrupt's `name` is its title, not a signal.
 */
export function settingSignals(blueprint: JsonObject): Map<string, string> {
  const found = new Map<string, string>()
  const add = (name: string, type: string): void => {
    if (name && !found.has(name)) found.set(name, type)
  }
  walkSettings(
    blueprint,
    (_, key, value, path) => {
      if (typeof value === 'string') {
        if (key === 'recipe') add(value, 'recipe')
        // Rich text in a `name` (an interrupt's title) is never replaced (`replaceString`).
        if (key !== 'name' && key !== 'type' && value.includes('['))
          for (const m of value.matchAll(TAG)) add(m[2]!, TYPE_OF_TAG[m[1]!] ?? 'item')
        return
      }
      if (!isJsonObject(value) || typeof value['name'] !== 'string') return
      if (path.at(-2) === 'interrupts') return
      add(value['name'], typeof value['type'] === 'string' ? value['type'] : 'item')
    },
    () => false
  )
  return found
}

/** A formula's game variables (`p0_s`, `p1_i2`): the `pN` part, N being the placeholder's number. */
const FORMULA_PLACEHOLDER = /\bp(\d+)(?=_(?:s|t|r|i[1-6])\b)/g

/**
 * Points a formula's game variables at renamed placeholders, in one pass
 * (`parameter-0` → `parameter-1` makes `8*p0_s` read `8*p1_s`), so two
 * placeholders can swap (docs/spec/10-variants.md § Resolving step 2).
 */
export function renameFormulaPlaceholders(
  formula: string,
  map: ReadonlyMap<string, string>
): string {
  if (!map.size) return formula
  return formula.replaceAll(FORMULA_PLACEHOLDER, (variable, n: string) => {
    const to = map.get(`parameter-${n}`)
    return to === undefined ? variable : `p${to.slice('parameter-'.length)}`
  })
}

/** A formula's names: game variables and the entries' variables, not a function's (`min(`). */
const FORMULA_NAME = /\b[A-Za-z_]\w*\b(?!\s*\()/g

/**
 * Points a formula at renamed variables, in one pass, so two variables can
 * swap (`stack` → `iron_stack` makes `stack*40` read `iron_stack*40`,
 * docs/spec/10-variants.md § Renaming).
 */
export function renameFormulaVariables(formula: string, map: ReadonlyMap<string, string>): string {
  if (!map.size) return formula
  return formula.replaceAll(FORMULA_NAME, (name) => map.get(name) ?? name)
}

type Entry = [string, JsonValue]

/** Points a signal or filter object at another signal, keeping its key order. */
function renameSignal(object: JsonObject, signal: VariantSignal): void {
  const type = signal.type && signal.type !== 'item' ? signal.type : undefined
  const out = Object.entries(object).flatMap(([key, value]): Entry[] => {
    // An existing `type` stays where it is; an item's is left out.
    if (key === 'type') return type === undefined ? [] : [['type', type]]
    if (key === 'name') return renamedName(object, signal, type)
    // The signal's quality replaces the reference's.
    if (key === 'quality' && signal.quality !== undefined) return [['quality', signal.quality]]
    return [[key, value]]
  })
  for (const key of Object.keys(object)) delete object[key]
  for (const [key, value] of out) object[key] = value
}

/** What takes the place of `name`: a new `type` before it, a new `quality` after it. */
function renamedName(object: JsonObject, signal: VariantSignal, type: string | undefined): Entry[] {
  const before: Entry[] = type !== undefined && !('type' in object) ? [['type', type]] : []
  const after: Entry[] =
    signal.quality !== undefined && !('quality' in object) ? [['quality', signal.quality]] : []
  return [...before, ['name', signal.name], ...after]
}

/** Where a blueprint's settings use one value: entity indexes, and whether schedules or icons do. */
export interface ValueUses {
  entities: number[]
  schedules: boolean
  icons: boolean
}

function recordUse(uses: ValueUses, path: Path): void {
  const [top, index] = path
  if (top === 'entities' && typeof index === 'number') {
    if (uses.entities.at(-1) !== index) uses.entities.push(index)
  } else if (top === 'schedules') uses.schedules = true
  else if (top === 'icons') uses.icons = true
}

const usesIn = (): ValueUses => ({ entities: [], schedules: false, icons: false })

/** Whether rich text holds a signal tag naming `id` (`[item=parameter-0,quality=rare]`). */
const tagNames = (text: string, id: string): boolean =>
  text.includes('[') && [...text.matchAll(TAG)].some((m) => m[2] === id)

/**
 * Where an id is used in the settings: a value equal to it (`recipe`, a
 * signal's `name`), or rich text that names it (`[item=parameter-0]`). A
 * schedule interrupt's `name` is its title, not a use; its conditions are.
 */
export function idUses(blueprint: JsonObject, id: string): ValueUses {
  const uses = usesIn()
  walkSettings(
    blueprint,
    (_, key, value, path) => {
      if (typeof value !== 'string') return
      if (key === 'name' && path.at(-3) === 'interrupts') return
      if (value === id || tagNames(value, id)) recordUse(uses, path)
    },
    () => false
  )
  return uses
}

/** Where a whole-number amount is used in the settings (what a number parameter replaces). */
export function amountUses(blueprint: JsonObject, amount: number): ValueUses {
  const uses = usesIn()
  walkSettings(
    blueprint,
    (_, __, value, path) => {
      if (isInteger(value) && value === amount) recordUse(uses, path)
    },
    isNotAmount
  )
  return uses
}
