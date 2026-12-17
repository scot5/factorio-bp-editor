import { isJsonObject, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { copy } from '../edit/properties'
import { fnv1a64 } from '../subbp/hash'
import { replaceIds } from './fields'
import type {
  VariantDef,
  VariantEntity,
  VariantEntityKey,
  VariantEntitySetting,
  VariantSignal
} from './types'

/**
 * Entity settings a variant has its own value for, such as a station name
 * (docs/spec/10-variants.md § Entity settings): finding their entity in the
 * base, and writing them into the resolved blueprint.
 */

type Path = readonly string[]

/** Entity keys the settings hash leaves out: what a moved or renumbered entity changes. */
const NOT_HASHED: ReadonlySet<string> = new Set(['entity_number', 'position'])

/** A blueprint's entity list; anything that is no object is undefined, so indexes stay. */
export function entitiesOf(blueprint: JsonObject): (JsonObject | undefined)[] {
  const list = blueprint['entities']
  return Array.isArray(list) ? list.map((e) => (isJsonObject(e) ? e : undefined)) : []
}

/** A JSON value as text with sorted keys, so key order does not change the hash. */
function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (!isJsonObject(value)) return JSON.stringify(value)
  const parts = Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item!)}`)
  return `{${parts.join(',')}}`
}

/** The entities of a base, looked up by what keys hold. Hashes are worked out when needed. */
export class BaseEntities {
  private readonly list: (JsonObject | undefined)[]
  private readonly names = new Map<string, number[]>()
  private readonly hashes = new Map<number, string>()

  constructor(base: JsonObject) {
    this.list = entitiesOf(base)
    this.list.forEach((entity, i) => {
      const name = entity?.['name']
      if (typeof name !== 'string') return
      const group = this.names.get(name)
      if (group) group.push(i)
      else this.names.set(name, [i])
    })
  }

  named(name: string): readonly number[] {
    return this.names.get(name) ?? []
  }

  hash(index: number): string {
    let hash = this.hashes.get(index)
    if (hash === undefined) {
      const settings = Object.entries(this.list[index] ?? {}).filter(([k]) => !NOT_HASHED.has(k))
      hash = fnv1a64(canonical(Object.fromEntries(settings)))
      this.hashes.set(index, hash)
    }
    return hash
  }

  isAt(index: number, { x, y }: VariantEntityKey['position']): boolean {
    const position = this.list[index]?.['position']
    return isJsonObject(position) && position['x'] === x && position['y'] === y
  }

  /** The key own settings of the entity at `index` get; undefined when it has no name or place. */
  key(index: number): VariantEntityKey | undefined {
    const entity = this.list[index]
    const name = entity?.['name']
    const position = entity?.['position']
    if (typeof name !== 'string' || !isJsonObject(position)) return undefined
    const { x, y } = position
    if (typeof x !== 'number' || typeof y !== 'number') return undefined
    const group = this.named(name)
    const hash = this.hash(index)
    return {
      name,
      position: { x, y },
      hash,
      ...(group.some((i) => i !== index && this.hash(i) === hash) ? { shared: true } : {}),
      ...(group.length === 1 ? { only: true } : {})
    }
  }
}

type Rule = (
  key: VariantEntityKey,
  base: BaseEntities,
  used: ReadonlySet<number>
) => number | undefined

/**
 * The matching rules, strict to loose. A base edited in the app keeps its
 * entities in place; a string exported from the game again may have shifted
 * and renumbered them all, so entity numbers are never used. Settings that
 * could belong to several entities become an orphan rather than a guess.
 */
const RULES: readonly Rule[] = [
  // The same place and settings.
  (key, base, used) =>
    base
      .named(key.name)
      .find((i) => !used.has(i) && base.isAt(i, key.position) && base.hash(i) === key.hash),
  // Moved: the only one with these settings, then and now.
  (key, base) => {
    if (key.shared) return undefined
    const same = base.named(key.name).filter((i) => base.hash(i) === key.hash)
    return same.length === 1 ? same[0] : undefined
  },
  // Its settings changed in the base.
  (key, base, used) => base.named(key.name).find((i) => !used.has(i) && base.isAt(i, key.position)),
  // Both: the only one of its prototype, then and now.
  (key, base) => {
    const group = base.named(key.name)
    return key.only && group.length === 1 ? group[0] : undefined
  }
]

/** The base entity (its index) each of `items` belongs to, by position in `items`. */
function matchItems(base: BaseEntities, items: readonly VariantEntity[]): Map<number, number> {
  return matchKeys(
    base,
    items.map((item) => item.key)
  )
}

/** The base entity (its index) each of `keys` belongs to, by position in `keys`. */
export function matchKeys(
  base: BaseEntities,
  keys: readonly VariantEntityKey[]
): Map<number, number> {
  const used = new Set<number>()
  const matched = new Map<number, number>()
  for (const rule of RULES)
    keys.forEach((key, at) => {
      if (matched.has(at)) return
      const index = rule(key, base, used)
      if (index === undefined || used.has(index)) return
      used.add(index)
      matched.set(at, index)
    })
  return matched
}

/** The value at `path`, or undefined. */
export function settingAt(entity: JsonObject | undefined, path: Path): JsonValue | undefined {
  let value: JsonValue | undefined = entity
  for (const key of path) {
    if (value === undefined || !isJsonObject(value) || !Object.hasOwn(value, key)) return undefined
    value = value[key]
  }
  return value
}

/** Writes (or with `undefined` removes) the value at `path`, making the objects on the way. */
function writeSetting(entity: JsonObject, path: Path, value: JsonValue | undefined): void {
  let object = entity
  for (const key of path.slice(0, -1)) {
    let next = object[key]
    if (next === undefined || !isJsonObject(next)) {
      if (value === undefined) return
      next = {}
      object[key] = next
    }
    object = next
  }
  const last = path.at(-1)!
  if (value === undefined) delete object[last]
  else object[last] = value
}

/**
 * A blueprint holding one setting alone, so the walks of `fields.ts` see it
 * where it is in an entity (a `recipe`, a filter list).
 */
export function settingView(path: Path, value: JsonValue | undefined): JsonObject {
  const entity: JsonObject = {}
  if (value !== undefined) writeSetting(entity, path, copy(value))
  return { entities: [entity] }
}

/** A setting's value with the references to `map`'s names replaced (`replaceIds`). */
export function replaceInSetting(
  path: Path,
  value: JsonValue | undefined,
  map: ReadonlyMap<string, VariantSignal>
): JsonValue | undefined {
  if (value === undefined || map.size === 0) return value
  const view = settingView(path, value)
  replaceIds(view, map)
  return settingAt(entitiesOf(view)[0], path)
}

/** An own setting as written, with the inherited one, for the warnings. */
export interface EntitySettingChange {
  /** The entity's title. */
  title: string
  path: Path
  /** Views (`settingView`) of the inherited and of the own value. */
  before: JsonObject
  after: JsonObject
}

/**
 * Writes the variant's own settings into `blueprint`, which is resolved but
 * for them and has the base's entities in order. `placeholders` is what the
 * variant makes of the base's placeholders: own settings follow them. Returns
 * the settings with refreshed keys, and those whose entity is gone.
 */
export function applyEntities(
  blueprint: JsonObject,
  base: JsonObject,
  items: readonly VariantEntity[],
  placeholders: ReadonlyMap<string, VariantSignal>
): { entities: VariantEntity[]; orphans: VariantEntity[]; changes: EntitySettingChange[] } {
  if (items.length === 0) return { entities: [], orphans: [], changes: [] }
  const from = new BaseEntities(base)
  const matched = matchItems(from, items)
  const entities = entitiesOf(blueprint)
  const changes: EntitySettingChange[] = []
  for (const [at, index] of matched) {
    const { key, settings } = items[at]!
    const entity = entities[index]
    if (!entity) continue
    const title = entityTitle(from.key(index) ?? key)
    for (const { path, value } of settings) {
      const own = replaceInSetting(path, value, placeholders)
      changes.push({
        title,
        path,
        before: settingView(path, settingAt(entity, path)),
        after: settingView(path, own)
      })
      writeSetting(entity, path, own === undefined ? undefined : copy(own))
    }
  }
  return {
    entities: items.map((item, at) => refreshed(from, item, matched.get(at))),
    orphans: items.filter((_, at) => !matched.has(at)),
    changes
  }
}

/** An item with its entity's current key; the same object when nothing changed. */
function refreshed(
  base: BaseEntities,
  item: VariantEntity,
  index: number | undefined
): VariantEntity {
  const key = index === undefined ? undefined : base.key(index)
  return key === undefined || JSON.stringify(key) === JSON.stringify(item.key)
    ? item
    : { ...item, key }
}

export interface EntityFinder {
  /** The position in `items` of the settings of the entity at `index`. */
  itemOf(index: number): number | undefined
  /** The key new settings of that entity get. */
  keyOf(index: number): VariantEntityKey | undefined
}

export function entityFinder(base: JsonObject, items: readonly VariantEntity[]): EntityFinder {
  const from = new BaseEntities(base)
  const byIndex = new Map([...matchItems(from, items)].map(([at, index]) => [index, at]))
  return { itemOf: (index) => byIndex.get(index), keyOf: (index) => from.key(index) }
}

/**
 * An orphan of `before` that would belong to an entity in `after`: it would
 * take the place of settings that were cleared, which must not happen unseen
 * (as `inheritBlocker` checks for parameter values).
 */
export function entityTakeover(
  base: JsonObject,
  before: readonly VariantEntity[],
  after: readonly VariantEntity[]
): VariantEntity | undefined {
  const from = new BaseEntities(base)
  const matched = matchItems(from, before)
  const orphans = new Set(before.filter((_, at) => !matched.has(at)))
  if (orphans.size === 0) return undefined
  return [...matchItems(from, after).keys()].map((at) => after[at]!).find((e) => orphans.has(e))
}

/** Own settings with an entity in the saved base but none in the next one (§ Updating the base). */
export function newEntityOrphans(
  before: BlueprintEnvelope,
  after: BlueprintEnvelope,
  variant: Pick<VariantDef, 'entities'>
): VariantEntity[] {
  const items = variant.entities ?? []
  if (items.length === 0) return []
  const matchedIn = (envelope: BlueprintEnvelope): Map<number, number> =>
    'blueprint' in envelope
      ? matchItems(new BaseEntities(envelope.blueprint), items)
      : new Map<number, number>()
  const was = matchedIn(before)
  const is = matchedIn(after)
  return items.filter((_, at) => was.has(at) && !is.has(at))
}

/**
 * Where a base entity is in the resolved blueprint once `excluded` is taken
 * out (§ Excluded entities): undefined for an excluded one.
 */
function resolvedIndexes(
  base: BaseEntities,
  excluded: readonly VariantEntityKey[]
): (index: number) => number | undefined {
  const out = [...matchKeys(base, excluded).values()].sort((a, b) => a - b)
  return (index) => {
    if (out.includes(index)) return undefined
    const before = out.findIndex((i) => i > index)
    return index - (before === -1 ? out.length : before)
  }
}

/** "train-stop at 3, 5" */
export const entityTitle = ({ name, position }: VariantEntityKey): string =>
  `${name} at ${position.x}, ${position.y}`

/** "control behavior › circuit enabled" */
export const settingLabel = (path: Path): string =>
  path.map((key) => key.replaceAll('_', ' ')).join(' › ')

/** An own value in a few words: text and numbers as they are, anything larger as "changed". */
function settingText(value: JsonValue | undefined): string {
  if (value === undefined) return 'none'
  if (value === null || typeof value !== 'object') return String(value)
  return isJsonObject(value) && typeof value['name'] === 'string' ? value['name'] : 'changed'
}

export interface EntitySettingRow {
  label: string
  /** The own value in a few words. */
  text: string
}

export interface EntityRow {
  /** Index in the definition's `entities`. */
  at: number
  /** Index in the resolved blueprint's entities; undefined when the variant excludes it. */
  index: number | undefined
  /** Index in the base's entities. */
  baseIndex: number
  title: string
  settings: EntitySettingRow[]
}

export interface EntityOrphanRow {
  /** Index in the definition's `entities`. */
  at: number
  title: string
  /** "station: Iron North, priority: 60" */
  detail: string
}

const settingRow = ({ path, value }: VariantEntitySetting): EntitySettingRow => ({
  label: settingLabel(path),
  text: settingText(value)
})

/** How the UI names own settings whose entity is gone, and what they hold. */
export function entityOrphanText({ key, settings }: VariantEntity): Omit<EntityOrphanRow, 'at'> {
  const details = settings.map(settingRow).map(({ label, text }) => `${label}: ${text}`)
  return { title: entityTitle(key), detail: details.join(', ') }
}

/** What the inspector lists: the entities with own settings in base order, and the orphans. */
export function entityRows(
  base: JsonObject,
  variant: Pick<VariantDef, 'entities' | 'excluded'>
): { rows: EntityRow[]; orphans: EntityOrphanRow[] } {
  const items = variant.entities ?? []
  if (items.length === 0) return { rows: [], orphans: [] }
  const from = new BaseEntities(base)
  const matched = matchItems(from, items)
  const resolvedIndex = resolvedIndexes(from, variant.excluded ?? [])
  const rows = [...matched].map(([at, index]): EntityRow => ({
    at,
    index: resolvedIndex(index),
    baseIndex: index,
    title: entityTitle(from.key(index) ?? items[at]!.key),
    settings: items[at]!.settings.map(settingRow)
  }))
  return {
    rows: rows.toSorted((a, b) => a.baseIndex - b.baseIndex),
    orphans: items.flatMap((item, at) =>
      matched.has(at) ? [] : [{ at, ...entityOrphanText(item) }]
    )
  }
}
