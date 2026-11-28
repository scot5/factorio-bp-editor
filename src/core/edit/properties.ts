import { isJsonObject, type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { MODULE_INVENTORY, moduleLimits } from '../analysis/effects'
import {
  EntitySchema,
  formatIssuePath,
  getNode,
  type BlueprintEntity,
  type BookPath,
  type InsertPlan
} from '../model'
import { displayName, type PrototypeDb } from '../prototypes'
import { CommandRejected, defineCommand } from './command'
import type { EntitiesArgs } from './entities'

/**
 * Inspector commands: entity properties, quality, recipe, modules and raw JSON
 * (docs/spec/05-editing.md § Entity commands, § Inspector editing).
 */

/** Keys that other commands own: move changes `position`, replace changes `name`. */
const OWNED_KEYS: ReadonlySet<string> = new Set(['entity_number', 'name', 'position'])

/** Crafting machine types whose recipe is set in the blueprint (furnaces pick theirs). */
const RECIPE_TYPES: ReadonlySet<string> = new Set(['assembling-machine', 'rocket-silo'])

export interface SetPropertyArgs extends EntitiesArgs {
  /** A top-level entity key, e.g. `bar`, `filters`, `station`. */
  key: string
  /** The new value; `undefined` removes the key. */
  value: JsonValue | undefined
  /** Undo menu text; defaults to "Set <key>". */
  label?: string
}

export interface SetQualityArgs extends EntitiesArgs {
  /** `normal` (or empty) removes the key, as the game omits it. */
  quality: string
  db: PrototypeDb | null
}

export interface SetRecipeArgs extends EntitiesArgs {
  /** `undefined` clears the recipe. */
  recipe: string | undefined
  /** Recipe quality; keeps the current one (else `normal`) when omitted. */
  quality?: string
  db: PrototypeDb | null
}

export interface ModuleRef {
  name: string
  quality?: string
}

export interface SetModulesArgs extends EntitiesArgs {
  /** One entry per module slot, in slot order; `null` is an empty slot. */
  modules: readonly (ModuleRef | null)[]
  db: PrototypeDb | null
}

export interface ReplaceEntityArgs {
  path: BookPath
  index: number
  /** The edited entity JSON (the inspector's Raw JSON tab). */
  entity: unknown
}

export const json = (v: unknown): string => JSON.stringify(v) ?? 'undefined'

/**
 * A deep copy of a JSON value (drafts included), so entities never share objects.
 * Not `structuredClone`: core has only the ES2023 lib, and it throws on Immer
 * drafts (Proxies), which `JSON.stringify` reads like plain objects.
 */
export const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T // NOSONAR: see above

/** Sets or removes one key; an existing key keeps its position. No-op when equal. */
export function setKey(obj: JsonObject, key: string, value: JsonValue | undefined): void {
  if (value === undefined) {
    if (key in obj) delete obj[key]
  } else if (json(obj[key]) !== json(value)) {
    obj[key] = copy(value)
  }
}

function entitiesOf(draft: BlueprintEnvelope, path: BookPath): BlueprintEntity[] {
  const node = getNode(draft, path)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  return (node.payload['entities'] ?? []) as BlueprintEntity[]
}

export function selected(draft: BlueprintEnvelope, args: EntitiesArgs): BlueprintEntity[] {
  const entities = entitiesOf(draft, args.path)
  return [...new Set(args.indexes)].map((i) => {
    const entity = entities[i]
    if (!entity) throw new CommandRejected('A selected entity no longer exists.')
    return entity
  })
}

export const indexKey = (args: EntitiesArgs): string =>
  `${args.path.join('/')}:${[...new Set(args.indexes)].sort((a, b) => a - b).join(',')}`

const entityName = (db: PrototypeDb | null, name: string): string => displayName(db, 'entity', name)

/** Unique, in first-seen order. */
export const unique = (list: string[]): string[] => [...new Set(list)]

export const setEntityProperty = defineCommand<SetPropertyArgs>({
  name: 'setEntityProperty',
  label: (args) => args.label ?? `Set ${args.key}`,
  mergeKey: (args) => `setEntityProperty:${indexKey(args)}:${args.key}`,
  run(draft, args) {
    if (OWNED_KEYS.has(args.key))
      throw new CommandRejected(`Use the Raw JSON tab to change ${args.key}.`)
    for (const entity of selected(draft, args)) setKey(entity as JsonObject, args.key, args.value)
  }
})

export const setQuality = defineCommand<SetQualityArgs>({
  name: 'setQuality',
  label: () => 'Set quality',
  run(draft, args) {
    const quality = args.quality === 'normal' ? '' : args.quality
    for (const entity of selected(draft, args))
      setKey(entity as JsonObject, 'quality', quality || undefined)
    const warnings: string[] = []
    if (quality && args.db && !args.db.qualities[quality])
      warnings.push(`${quality} is not a quality in the loaded game data.`)
    return { warnings }
  }
})

export const setRecipe = defineCommand<SetRecipeArgs>({
  name: 'setRecipe',
  label: (args) => (args.recipe ? 'Set recipe' : 'Clear recipe'),
  run(draft, args) {
    const warnings: string[] = []
    for (const entity of selected(draft, args)) {
      warnings.push(...checkRecipe(args, entity))
      const raw = entity as JsonObject
      if (args.recipe === undefined) {
        setKey(raw, 'recipe', undefined)
        setKey(raw, 'recipe_quality', undefined)
        continue
      }
      const quality = args.quality ?? entity.recipe_quality ?? 'normal'
      setKey(raw, 'recipe', args.recipe)
      setKey(raw, 'recipe_quality', quality)
    }
    return { warnings: unique(warnings) }
  }
})

/** Rejects machines without a settable recipe; warns about recipes the machine cannot craft. */
function checkRecipe(args: SetRecipeArgs, entity: BlueprintEntity): string[] {
  const info = args.lookup(entity.name)
  const proto = args.db?.entities[entity.name]
  const name = entityName(args.db, entity.name)
  if (info && !RECIPE_TYPES.has(info.type)) throw new CommandRejected(`${name} has no recipe.`)
  const fixed = proto?.stats?.fixedRecipe
  if (fixed && args.recipe !== fixed)
    throw new CommandRejected(`${name} always crafts ${displayName(args.db, 'recipe', fixed)}.`)
  if (!args.recipe || !args.db) return []
  const recipe = args.db.recipes[args.recipe]
  if (!recipe) return [`${args.recipe} is not a recipe in the loaded game data.`]
  const categories = proto?.stats?.craftingCategories
  if (categories && !recipe.categories.some((c) => categories.includes(c)))
    return [`${name} cannot craft ${displayName(args.db, 'recipe', args.recipe)}.`]
  return []
}

export const setModules = defineCommand<SetModulesArgs>({
  name: 'setModules',
  label: () => 'Set modules',
  run(draft, args) {
    const warnings: string[] = []
    for (const entity of selected(draft, args)) {
      const info = args.lookup(entity.name)
      const inventory = info ? MODULE_INVENTORY[info.type] : undefined
      const name = entityName(args.db, entity.name)
      if (inventory === undefined) throw new CommandRejected(`${name} has no module slots.`)
      if (entity.items !== undefined && !Array.isArray(entity.items))
        throw new CommandRejected(`${name} has 1.1 item requests; migrate the blueprint first.`)
      const plans = withModules(copy(entity.items ?? []), inventory, args.modules)
      setKey(entity as JsonObject, 'items', plans.length ? (plans as JsonValue) : undefined)
      warnings.push(...checkModules(args, entity))
    }
    return { warnings: unique(warnings) }
  }
})

/**
 * The module in each of `slots` slots of an entity's module inventory, from
 * its insert plans (`null` for an empty slot). Stacks beyond `slots` are
 * dropped; a slot named twice keeps the first plan's module.
 */
export function modulesBySlot(
  items: BlueprintEntity['items'],
  inventory: number,
  slots: number
): (ModuleRef | null)[] {
  const out: (ModuleRef | null)[] = Array.from({ length: slots }, () => null)
  if (!Array.isArray(items)) return out
  for (const plan of items) {
    const ref: ModuleRef = {
      name: plan.id.name,
      ...(plan.id.quality ? { quality: plan.id.quality } : {})
    }
    for (const s of plan.items.in_inventory ?? [])
      if (s.inventory === inventory && s.stack < slots && !out[s.stack]) out[s.stack] = ref
  }
  return out
}

/**
 * Insert plans with the module inventory replaced by `modules` (one per slot).
 * Plans for other inventories (fuel, ammo) stay where they are; the module
 * plans take the place of the first plan that held modules, else go last.
 */
export function withModules(
  plans: InsertPlan[],
  inventory: number,
  modules: readonly (ModuleRef | null)[]
): InsertPlan[] {
  const out: InsertPlan[] = []
  let at = -1
  for (const plan of plans) {
    const slots = plan.items.in_inventory
    if (!slots?.some((s) => s.inventory === inventory)) {
      out.push(plan)
      continue
    }
    if (at < 0) at = out.length
    const rest = slots.filter((s) => s.inventory !== inventory)
    if (rest.length) {
      out.push({ ...plan, items: { ...plan.items, in_inventory: rest } })
      continue
    }
    const items = { ...plan.items }
    delete items.in_inventory
    if (Object.keys(items).length) out.push({ ...plan, items })
  }
  const added = new Map<string, InsertPlan>()
  modules.forEach((m, stack) => {
    if (!m) return
    const quality = m.quality && m.quality !== 'normal' ? m.quality : undefined
    const key = JSON.stringify([m.name, quality ?? ''])
    let plan = added.get(key)
    if (!plan) {
      plan = { id: { name: m.name, ...(quality ? { quality } : {}) }, items: { in_inventory: [] } }
      added.set(key, plan)
    }
    plan.items.in_inventory!.push({ inventory, stack })
  })
  out.splice(at < 0 ? out.length : at, 0, ...added.values())
  return out
}

function checkModules(args: SetModulesArgs, entity: BlueprintEntity): string[] {
  const db = args.db
  const proto = db?.entities[entity.name]
  if (!db || !proto) return []
  const name = entityName(db, entity.name)
  const out: string[] = []
  const count = args.modules.filter((m) => m !== null).length
  const slots = proto.stats?.moduleSlots ?? 0
  if (count > slots) out.push(`${name} has ${slots} module slots, not ${count}.`)
  const recipeName = proto.stats?.fixedRecipe ?? entity.recipe
  const recipe = recipeName ? db.recipes[recipeName] : undefined
  for (const m of args.modules) {
    if (!m) continue
    const module = displayName(db, 'item', m.name)
    for (const limit of moduleLimits(db, proto.stats, recipe, m.name)) {
      const by = limit.by === 'recipe' && recipeName ? displayName(db, 'recipe', recipeName) : name
      out.push(
        limit.detail === 'category'
          ? `${module} does not fit ${by}.`
          : `${by} does not allow ${limit.detail} (${module}).`
      )
    }
  }
  return out
}

export const replaceEntity = defineCommand<ReplaceEntityArgs>({
  name: 'replaceEntity',
  label: () => 'Edit entity',
  run(draft, args) {
    const entities = entitiesOf(draft, args.path)
    const current = entities[args.index]
    if (!current) throw new CommandRejected('That entity no longer exists.')
    if (!isJsonObject(args.entity)) throw new CommandRejected('An entity must be a JSON object.')
    const parsed = EntitySchema.safeParse(args.entity)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      const where = issue.path.length
        ? `${formatIssuePath(issue.path.map((k) => (typeof k === 'symbol' ? String(k) : k)))}: `
        : ''
      throw new CommandRejected(`${where}${issue.message}`)
    }
    if (args.entity['entity_number'] !== current.entity_number)
      throw new CommandRejected('The entity number cannot change: wires refer to it.')
    if (json(args.entity) !== json(current))
      entities[args.index] = copy(args.entity) as BlueprintEntity
  }
})

/** One filter slot of an inserter, splitter or wagon filter list (1-based `index`). */
export interface ItemFilter {
  index: number
  name?: string
  quality?: string
  comparator?: string
  [key: string]: JsonValue | undefined
}

/**
 * A filter list with slot `index` set (or cleared with `null`), sorted by
 * index; `undefined` when the list ends up empty, as the game omits it.
 * Other fields of the slot (comparator) are kept.
 */
export function withFilter(
  filters: readonly ItemFilter[] | undefined,
  index: number,
  filter: { name: string; quality?: string } | null
): ItemFilter[] | undefined {
  const old = filters?.find((f) => f.index === index)
  const rest = (filters ?? []).filter((f) => f.index !== index)
  if (filter) {
    const slot: ItemFilter = {
      index,
      name: filter.name,
      quality: filter.quality ?? old?.quality ?? 'normal',
      comparator: old?.comparator ?? '='
    }
    rest.push(slot)
  }
  rest.sort((a, b) => a.index - b.index)
  return rest.length ? rest : undefined
}
