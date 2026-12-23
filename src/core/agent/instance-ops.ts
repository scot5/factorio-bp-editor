import { current, isDraft, type Draft } from 'immer'
import { z } from 'zod'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import {
  CommandRejected,
  detachInstances,
  placeInstance,
  syncInstances,
  transformInstances,
  type CommandOutcome,
  type EditState,
  type InstanceTransform
} from '../edit'
import { rootBlueprint } from '../edit/item'
import type { LibraryEntry, LibraryIndex } from '../library'
import type { BlueprintEntity } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { cycleMessage, type Instance, type SyncSource } from '../subbp'
import { hasOverrides } from '../subbp/overrides'
import {
  MAX_PARAMETER_NAME,
  variantRows,
  type ParameterChanges,
  type ParameterValue,
  type VariantName
} from '../variants'

/**
 * Agent ops on whole sub-blueprint instances (docs/spec/07-agent-acp.md
 * § Write tools, docs/spec/11-sub-blueprints.md § Export and other features).
 * Each runs a sub-blueprint command of `src/core/edit/subbp.ts`, as the
 * user's own placing, moving, updating, swapping and detaching do.
 */

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

const id = z
  .string()
  .min(1)
  .max(100)
  .describe('The instance id, from list_instances or a place_instance result')
const entry = z.string().min(1).max(100).describe('A library entry id from search_library')

const signal = z.object({
  name: z.string().min(1).max(200).describe('Item, fluid, virtual signal or recipe name'),
  type: z.string().min(1).max(100).optional().describe('item (default), fluid, virtual, recipe, …'),
  quality: z.string().min(1).max(100).optional()
})

const PARAMETER_CHANGE = z.object({
  index: z
    .int()
    .nonnegative()
    .describe('The parameter’s index, as search_library lists the source’s parameters'),
  value: z
    .union([signal, z.int().min(INT32_MIN).max(INT32_MAX)])
    .nullable()
    .optional()
    .describe(
      'A signal for an id parameter, a whole number for a number parameter; null: the source’s value again'
    ),
  name: z
    .string()
    .min(1)
    .max(MAX_PARAMETER_NAME)
    .nullable()
    .optional()
    .describe('The name the game asks with; null: the source’s name again')
})

export type ParameterChange = z.infer<typeof PARAMETER_CHANGE>

const parameterChanges = z.array(PARAMETER_CHANGE).min(1).max(100)

export const INSTANCE_OPS = [
  z.object({
    op: z.literal('place_instance'),
    entry,
    x: z.int().describe('Offset in whole tiles: the source’s own coordinates, turned, plus x, y'),
    y: z.int(),
    turns: z.int().min(0).max(3).optional().describe('Quarter turns clockwise (default 0)'),
    mirror: z.boolean().optional().describe('Mirror horizontally before the turns'),
    parameters: parameterChanges
      .optional()
      .describe('Parameters of this instance’s own, as for set_instance_parameters')
  }),
  z.object({ op: z.literal('move_instance'), id, dx: z.int(), dy: z.int() }),
  z.object({ op: z.literal('rotate_instance'), id, turn: z.enum(['cw', 'ccw']) }),
  z.object({ op: z.literal('mirror_instance'), id, axis: z.enum(['horizontal', 'vertical']) }),
  z.object({ op: z.literal('delete_instance'), id }),
  z.object({
    op: z.literal('swap_instance'),
    id,
    entry: entry.describe('The base or another variant of the same base, from search_library')
  }),
  z.object({ op: z.literal('update_instance'), id }),
  z.object({
    op: z.literal('set_instance_parameters'),
    id,
    parameters: parameterChanges
      .nullable()
      .describe('Changes to its own parameters; null drops them all, so it follows its source')
  }),
  z.object({ op: z.literal('detach_instance'), id })
] as const

export type InstanceOp = z.infer<(typeof INSTANCE_OPS)[number]>
export type PlaceInstanceOp = Extract<InstanceOp, { op: 'place_instance' }>

const INSTANCE_OP_NAMES: ReadonlySet<string> = new Set(INSTANCE_OPS.map((s) => s.shape.op.value))

/** Whether an op works on whole sub-blueprint instances. */
export const isInstanceOp = (op: { op: string }): op is InstanceOp => INSTANCE_OP_NAMES.has(op.op)

/** The library as instance ops see it; the tool host reads the sources before the ops run. */
export interface LibraryContext {
  index: LibraryIndex
  /** The document's own library entry id, for the cycle check (11 § Library). */
  parent?: string
  /** Sources by library entry id, read and materialised when the ops were proposed. */
  sources: Readonly<Record<string, SyncSource>>
  /** Why an entry could not be read as a source, by library entry id. */
  problems?: Readonly<Record<string, string>>
}

export interface InstanceOpContext {
  db: PrototypeDb | null
  lookup: PrototypeLookup
  library?: LibraryContext
  /** The id a `place_instance` op gives its instance; the same for the same op every time. */
  instanceId?: (op: PlaceInstanceOp) => string
}

/** A draft's current value, or the value itself when it is not a draft. */
const plain = <T>(value: T): T => (isDraft(value) ? current(value as Draft<T>) : value)

function libraryOf(ctx: InstanceOpContext): LibraryContext {
  if (!ctx.library) throw new CommandRejected('The library is not available here.')
  return ctx.library
}

function entryOf(library: LibraryContext, id: string): LibraryEntry {
  const found = library.index.entries.find((e) => e.id === id)
  if (!found) throw new CommandRejected(`No library entry ${id}. Call search_library.`)
  if (found.kind !== 'blueprint' && found.kind !== 'variant')
    throw new CommandRejected(
      `${found.title} is a ${found.kind}: only a blueprint or a variant can be placed.`
    )
  return found
}

/** The entry as a source, refusing one that would put the document inside itself. */
function sourceOf(library: LibraryContext, entry: LibraryEntry): SyncSource {
  const cycle = library.parent ? cycleMessage(library.index, library.parent, entry.id) : undefined
  if (cycle) throw new CommandRejected(cycle)
  const source = Object.hasOwn(library.sources, entry.id) ? library.sources[entry.id] : undefined
  if (source) return source
  const problem = library.problems?.[entry.id]
  throw new CommandRejected(problem ?? `${entry.title} could not be read from the library.`)
}

function instanceOf(draft: EditState, id: string): Instance {
  const found = draft.links.instances?.find((i) => i.id === id)
  if (!found) throw new CommandRejected(`No sub-blueprint instance ${id}. Call list_instances.`)
  return found
}

/** The source entry an instance comes from, refusing one that is no longer in the library. */
function instanceEntry(library: LibraryContext, instance: Instance): LibraryEntry {
  const found = library.index.entries.find((e) => e.id === instance.source)
  if (!found)
    throw new CommandRejected(
      `The source of ${instance.title} is no longer in the library: the user can relink or detach it.`
    )
  return found
}

/** An id no instance of the document has, for a place without `instanceId`. */
function freeId(list: readonly Instance[]): string {
  const taken = new Set(list.map((i) => i.id))
  let n = 1
  while (taken.has(`agent-${n}`)) n++
  return `agent-${n}`
}

/** The indexes of an instance's members in the blueprint's entities. */
function memberIndexes(draft: EditState, instance: Instance): number[] {
  const entities = (rootBlueprint(draft.envelope as BlueprintEnvelope)['entities'] ??
    []) as unknown as BlueprintEntity[]
  const members = new Set(instance.members.map((m) => m.entity))
  return entities.flatMap((e, i) => (members.has(e.entity_number) ? [i] : []))
}

const baseOf = (e: LibraryEntry): string => e.base ?? e.id

/**
 * Runs one instance op on the edit state. The sub-blueprint commands keep the
 * instance records in step with the entities themselves (11 § Commands).
 */
export function runInstanceOp(
  draft: EditState,
  op: InstanceOp,
  ctx: InstanceOpContext
): CommandOutcome | void {
  const { db, lookup } = ctx
  switch (op.op) {
    case 'place_instance':
      return placeOp(draft, op, ctx)
    case 'move_instance':
      return transform(draft, op.id, { kind: 'move', dx: op.dx, dy: op.dy }, lookup)
    case 'rotate_instance':
      return transform(draft, op.id, { kind: 'rotate', turn: op.turn }, lookup)
    case 'mirror_instance':
      return transform(draft, op.id, { kind: 'mirror', axis: op.axis }, lookup)
    case 'delete_instance':
      return transform(draft, op.id, { kind: 'delete' }, lookup)
    case 'swap_instance': {
      const library = libraryOf(ctx)
      const instance = instanceOf(draft, op.id)
      const from = instanceEntry(library, instance)
      const to = entryOf(library, op.entry)
      if (baseOf(from) !== baseOf(to))
        throw new CommandRejected(
          `${to.title} is not ${from.title}’s base or a variant of it: swap only between a base and its variants.`
        )
      const source = sourceOf(library, to)
      return syncInstances.run(draft, {
        updates: [{ id: instance.id, source: to.id }],
        sources: { [to.id]: source },
        lookup,
        db,
        swap: true
      })
    }
    case 'update_instance': {
      const library = libraryOf(ctx)
      const instance = instanceOf(draft, op.id)
      const source = sourceOf(library, instanceEntry(library, instance))
      return syncInstances.run(draft, {
        updates: [{ id: instance.id, source: instance.source }],
        sources: { [instance.source]: source },
        lookup,
        db
      })
    }
    case 'set_instance_parameters': {
      const library = libraryOf(ctx)
      const instance = instanceOf(draft, op.id)
      const source = sourceOf(library, instanceEntry(library, instance))
      const overrides =
        op.parameters === null
          ? null
          : ownParameters(source, plain(instance.overrides), op.parameters)
      return syncInstances.run(draft, {
        updates: [{ id: instance.id, source: instance.source, overrides }],
        sources: { [instance.source]: source },
        lookup,
        db,
        label: 'Set parameters'
      })
    }
    case 'detach_instance':
      instanceOf(draft, op.id)
      return detachInstances.run(draft, { ids: [op.id] })
  }
}

function placeOp(
  draft: EditState,
  op: PlaceInstanceOp,
  ctx: InstanceOpContext
): CommandOutcome | void {
  if (draft.links.variant)
    throw new CommandRejected('A variant cannot hold sub-blueprints: the user edits its base.')
  const library = libraryOf(ctx)
  const entry = entryOf(library, op.entry)
  const source = sourceOf(library, entry)
  const overrides = op.parameters ? ownParameters(source, undefined, op.parameters) : null
  return placeInstance.run(draft, {
    id: ctx.instanceId?.(op) ?? freeId(draft.links.instances ?? []),
    source: entry.id,
    title: entry.title,
    materialised: source.materialised,
    placement: {
      turns: (op.turns ?? 0) as 0 | 1 | 2 | 3,
      mirror: op.mirror ?? false,
      offset: { x: op.x, y: op.y }
    },
    lookup: ctx.lookup,
    db: ctx.db,
    ...(overrides ? { overrides } : {})
  })
}

function transform(
  draft: EditState,
  id: string,
  t: InstanceTransform,
  lookup: PrototypeLookup
): CommandOutcome | void {
  const instance = instanceOf(draft, id)
  return transformInstances.run(draft, {
    indexes: memberIndexes(draft, instance),
    ids: [id],
    lookup,
    transform: t
  })
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/**
 * An instance's own parameters after the changes (11 § Own parameters):
 * values and names set on the source's parameters by index, as the
 * inspector's Parameters rows set them. Null when none are left.
 */
export function ownParameters(
  source: SyncSource,
  overrides: ParameterChanges | undefined,
  changes: readonly ParameterChange[]
): ParameterChanges | null {
  const next: Mutable<ParameterChanges> = {
    ...overrides,
    values: [...(overrides?.values ?? [])],
    names: [...(overrides?.names ?? [])]
  }
  const { rows } = variantRows(source.materialised.source as JsonObject, next)
  const dropValues = new Set<number>()
  const dropNames = new Set<number>()
  if (new Set(changes.map((c) => c.index)).size !== changes.length)
    throw new CommandRejected('Each parameter index once per op.')
  for (const change of changes) {
    const row = rows.find((r) => r.parameter.index === change.index)
    if (!row)
      throw new CommandRejected(
        `${source.title} has no parameter ${change.index}: search_library lists its parameters.`
      )
    setValue(next.values, dropValues, row, change, source.title)
    setName(next.names!, dropNames, row, change)
  }
  next.values = next.values.filter((_, i) => !dropValues.has(i))
  next.names = next.names!.filter((_, i) => !dropNames.has(i))
  if (!next.names.length) delete next.names
  checkCleared(source, next, changes)
  return hasOverrides(next) ? next : null
}

/**
 * Refuses a clear that would not bring back the source's value or name: an
 * orphan that matches the parameter once its own value is gone would take
 * over (10 § Matching), as the inspector's Inherit refuses (`inheritBlocker`).
 */
function checkCleared(
  source: SyncSource,
  next: ParameterChanges,
  changes: readonly ParameterChange[]
): void {
  const { rows } = variantRows(source.materialised.source as JsonObject, next)
  for (const change of changes) {
    const row = rows.find((r) => r.parameter.index === change.index)
    if (!row) continue
    const value = change.value === null && row.at !== undefined
    const name = change.name === null && row.nameAt !== undefined
    if (value || name)
      throw new CommandRejected(
        `Clearing parameter ${change.index} of ${source.title} would let another of the instance’s ${value ? 'values' : 'names'} (one whose parameter the source no longer has) take its place: set it instead.`
      )
  }
}

type ParameterRow = ReturnType<typeof variantRows>['rows'][number]

/** Applies a change's value to the own values: null drops it, undefined leaves it. */
function setValue(
  values: ParameterValue[],
  drop: Set<number>,
  row: ParameterRow,
  change: ParameterChange,
  title: string
): void {
  if (change.value === undefined) return
  if (change.value === null) {
    if (row.at !== undefined) drop.add(row.at)
    return
  }
  const value = parameterValue(row.key, row.parameter.type, change.value, title, change.index)
  if (row.at === undefined) values.push(value)
  else values[row.at] = value
}

/** Applies a change's name to the own names: null drops it, undefined leaves it. */
function setName(
  names: VariantName[],
  drop: Set<number>,
  row: ParameterRow,
  change: ParameterChange
): void {
  if (change.name === undefined) return
  if (change.name === null) {
    if (row.nameAt !== undefined) drop.add(row.nameAt)
    return
  }
  const name: VariantName = { key: row.key, type: row.parameter.type, name: change.name.trim() }
  if (!name.name) throw new CommandRejected('A name cannot be empty.')
  if (row.nameAt === undefined) names.push(name)
  else names[row.nameAt] = name
}

function parameterValue(
  key: ParameterValue['key'],
  type: 'id' | 'number',
  value: Exclude<ParameterChange['value'], null | undefined>,
  title: string,
  index: number
): ParameterValue {
  if (type === 'number') {
    if (typeof value !== 'number')
      throw new CommandRejected(`Parameter ${index} of ${title} is a number: give a whole number.`)
    return { key, type, value }
  }
  if (typeof value === 'number')
    throw new CommandRejected(`Parameter ${index} of ${title} is a signal: give { name, type? }.`)
  return { key, type, value: { ...value } }
}

/** The instances an op names (by id), for highlighting and labels; none for a place. */
export function instanceIdOf(op: InstanceOp): string | undefined {
  return op.op === 'place_instance' ? undefined : op.id
}

/** Names for the proposal card: library entries and instances by id. */
export interface OpNames {
  entry?(id: string): string | undefined
  instance?(id: string): string | undefined
}

/** A short description of an instance op for the proposal list. */
export function describeInstanceOp(op: InstanceOp, names: OpNames = {}): string {
  const entryTitle = (id: string): string => {
    const title = names.entry?.(id)
    return title === undefined ? `library entry ${id}` : JSON.stringify(title)
  }
  const sub = (id: string): string => {
    const title = names.instance?.(id)
    return title === undefined ? `sub-blueprint ${id}` : `sub-blueprint ${JSON.stringify(title)}`
  }
  switch (op.op) {
    case 'place_instance': {
      const turns = op.turns ? `, turned ${op.turns * 90}°` : ''
      const mirror = op.mirror ? ', mirrored' : ''
      return `Place ${entryTitle(op.entry)} at ${op.x}, ${op.y}${mirror}${turns}`
    }
    case 'move_instance':
      return `Move ${sub(op.id)} by ${op.dx}, ${op.dy}`
    case 'rotate_instance':
      return `Rotate ${sub(op.id)} ${op.turn === 'cw' ? 'clockwise' : 'anticlockwise'}`
    case 'mirror_instance':
      return `Mirror ${sub(op.id)} ${op.axis}ly`
    case 'delete_instance':
      return `Delete ${sub(op.id)}`
    case 'swap_instance':
      return `Swap ${sub(op.id)} to ${entryTitle(op.entry)}`
    case 'update_instance':
      return `Update ${sub(op.id)}`
    case 'set_instance_parameters':
      return op.parameters === null
        ? `Reset the parameters of ${sub(op.id)}`
        : `Set parameters of ${sub(op.id)}`
    case 'detach_instance':
      return `Detach ${sub(op.id)}`
  }
}
