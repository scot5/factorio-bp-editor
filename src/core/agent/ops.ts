import { current, isDraft, type Draft } from 'immer'
import { z } from 'zod'
import type { BlueprintEnvelope, JsonObject, JsonValue } from '../codec'
import {
  CommandRejected,
  connectWire,
  copySelection,
  pasteEntities,
  defineCommand,
  defineStateCommand,
  deleteEntities,
  disconnectWire,
  emptyHistory,
  execute,
  mirrorEntities,
  moveEntities,
  placeEntity,
  placement,
  rotateEntities,
  setEntityProperty,
  setQuality,
  setRecipe,
  setTiles,
  boxCells,
  MAX_TILES_PER_EDIT,
  nextEntityNumber,
  VARIANT_READ_ONLY,
  type Command,
  type DocumentLinks
} from '../edit'
import { NO_LINKS } from '../edit/state'
import { relinkReplaced, type RelinkChoices } from '../edit/subbp'
import { copy } from '../edit/properties'
import { sameSpot, type LockedMembers } from '../edit/replace'
import { rootNode, type Blueprint, type BlueprintEntity } from '../model'
import { rootBlueprint } from '../edit/item'
import { lockedMembers, lockProblem } from '../subbp/lock'
import type { Instance } from '../subbp'
import { parameterTitle, parameterWarnings } from '../variants'
import { canRotate, type PrototypeDb, type PrototypeLookup } from '../prototypes'
import {
  describeInstanceOp,
  INSTANCE_OPS,
  isInstanceOp,
  runInstanceOp,
  type InstanceOp,
  type InstanceOpContext,
  type OpNames
} from './instance-ops'
import {
  describeParameterOp,
  isParameterOp,
  PARAMETER_OPS,
  parameterIndexAfter,
  parameterTarget,
  runParameterOp,
  type ParameterOp,
  type ParameterOpContext
} from './parameter-ops'
import { settingStep, step, type Step } from './setting-ops'
import { usedBy } from './structures'
import {
  isVariantOp,
  pinVariantOps,
  runVariantOp,
  runVariantOps,
  VARIANT_OPS,
  type VariantOp,
  type VariantOpContext
} from './variant-ops'

/**
 * Edit operations the agent proposes (docs/spec/07-agent-acp.md § Write tools).
 * Each op maps onto the M5 edit commands, so a proposal applies exactly like
 * the user's own edits: entity_numbers instead of indexes, and the same
 * rejections and warnings.
 */

const entities = z
  .array(z.int().positive())
  .min(1)
  .max(10_000)
  .describe('entity_numbers of the entities to change')
const position = z.object({ x: z.number(), y: z.number() })
const wireEnd = z.object({
  entity: z.int().positive().describe('entity_number'),
  connector: z
    .int()
    .positive()
    .describe(
      'Wire connector id: 1 red, 2 green (input side of combinators), 3 red, 4 green output, 5 copper'
    )
})

/** At most this many entities in one place_line. */
export const MAX_LINE = 1000
/** At most this many copies in one copy op. */
export const MAX_COPIES = 100

const properties = z
  .record(z.string().min(1), z.json())
  .optional()
  .describe(
    'Other entity keys to set, as in blueprint JSON: {"type":"input"} or "output" for an underground belt, {"input_priority":"left","filter":{…}} for a splitter, control_behavior, …'
  )

export const AGENT_OP = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('place'),
    name: z.string().min(1).describe('Entity prototype name'),
    position: position.describe('Where the entity centre goes, in tiles; snapped to the grid'),
    direction: z
      .int()
      .min(0)
      .max(15)
      .optional()
      .describe('16-way: 0 north, 4 east, 8 south, 12 west'),
    quality: z.string().optional(),
    recipe: z.string().optional(),
    properties
  }),
  z.object({
    op: z.literal('place_line'),
    name: z
      .string()
      .min(1)
      .describe('Entity prototype name, e.g. "transport-belt", "pipe", "stone-wall"'),
    from: position.describe('Centre of the first entity'),
    to: position.describe('Centre of the last entity, in the same row or column as from'),
    direction: z
      .int()
      .min(0)
      .max(15)
      .optional()
      .describe('16-way; default: the way the line runs from → to, so belts flow from from to to'),
    quality: z.string().optional(),
    properties
  }),
  z.object({
    op: z.literal('copy'),
    entities,
    dx: z.int(),
    dy: z.int(),
    count: z
      .int()
      .min(1)
      .max(MAX_COPIES)
      .optional()
      .describe('How many copies, each dx, dy further than the last (default 1)')
  }),
  z.object({ op: z.literal('delete'), entities }),
  z.object({ op: z.literal('move'), entities, dx: z.int(), dy: z.int() }),
  z.object({ op: z.literal('rotate'), entities, turn: z.enum(['cw', 'ccw']) }),
  z.object({ op: z.literal('mirror'), entities, axis: z.enum(['horizontal', 'vertical']) }),
  z.object({
    op: z.literal('set_recipe'),
    entities,
    recipe: z.string().nullable().describe('null clears the recipe'),
    quality: z.string().optional()
  }),
  z.object({ op: z.literal('set_quality'), entities, quality: z.string() }),
  z.object({
    op: z.literal('set_modules'),
    entities,
    modules: z
      .array(z.object({ name: z.string(), quality: z.string().optional() }).nullable())
      .max(16)
      .describe('One entry per module slot; null leaves a slot empty')
  }),
  z.object({
    op: z.literal('set_property'),
    entities,
    key: z
      .string()
      .min(1)
      .describe('A top-level entity key, e.g. "bar", "filters", "control_behavior"'),
    value: z.json().nullable().describe('The new value; null removes the key')
  }),
  z.object({
    op: z.literal('set_tiles'),
    area: z
      .object({ left: z.int(), top: z.int(), right: z.int(), bottom: z.int() })
      .optional()
      .describe('Tile area: left/top inclusive, right/bottom exclusive.'),
    cells: z
      .array(z.object({ x: z.int(), y: z.int() }))
      .max(MAX_TILES_PER_EDIT)
      .optional()
      .describe('Cells by their top-left corner, in whole tiles. Give area or cells.'),
    name: z
      .string()
      .min(1)
      .nullable()
      .describe('Tile prototype name, e.g. "refined-concrete"; null removes the tiles there')
  }),
  z.object({ op: z.literal('connect_wire'), from: wireEnd, to: wireEnd }),
  z.object({ op: z.literal('disconnect_wire'), from: wireEnd, to: wireEnd }),
  ...PARAMETER_OPS,
  ...INSTANCE_OPS,
  ...VARIANT_OPS
])

export type AgentOp = z.infer<typeof AGENT_OP>

export interface OpContext extends InstanceOpContext, ParameterOpContext, VariantOpContext {
  /**
   * Members of the blueprint's sub-blueprint instances, which a place keeps
   * (05 § Replacing). `applyAgentOps` sets it from the instances at each op.
   */
  locked?: LockedMembers
}

/** An op on entities, tiles and wires: everything but the instance, parameter and variant ops. */
type EntityOp = Exclude<AgentOp, InstanceOp | ParameterOp | VariantOp>

type PlaceOp = Extract<AgentOp, { op: 'place' }>

/** Where a place op puts its entity in the blueprint as it is now. */
function placed(envelope: BlueprintEnvelope, op: PlaceOp, ctx: OpContext): BlueprintEntity {
  const node = rootNode(envelope)
  const blueprint = (node.kind === 'blueprint' ? node.payload : {}) as Blueprint
  const query = { name: op.name, point: op.position, direction: op.direction ?? 0 }
  const spot = placement(blueprint, { ...query, lookup: ctx.lookup })
  return { entity_number: 0, ...spot } as BlueprintEntity
}

/** The index of the entity a place op put (or found) at its spot, or −1. */
function placedIndex(envelope: BlueprintEnvelope, spot: BlueprintEntity): number {
  return blueprintEntities(envelope).findIndex((e) => sameSpot(e, spot))
}

/** Keys a place op sets with its own fields (or never), so not through `properties`. */
const PLACE_OWN_KEYS: ReadonlySet<string> = new Set([
  'entity_number',
  'name',
  'position',
  'direction',
  'orientation',
  'quality',
  'recipe'
])

/**
 * A place op: the entity (it replaces what it lands on), then its quality,
 * recipe and other properties on the entity at that spot afterwards, wherever it now is in the list.
 */
const placeOp = defineCommand<{ ctx: OpContext; op: PlaceOp }>({
  name: 'placeOp',
  label: ({ op }) => `Place ${op.name}`,
  run(draft, { ctx, op }) {
    const { db, lookup } = ctx
    const own = Object.keys(op.properties ?? {}).filter((k) => PLACE_OWN_KEYS.has(k))
    if (own.length > 0)
      throw new CommandRejected(
        `Set ${own.join(', ')} with the place op's own fields, not properties.`
      )
    const spot = placed(draft, op, ctx)
    const warnings = [
      ...(placeEntity.run(draft, {
        lookup,
        db,
        name: op.name,
        point: op.position,
        direction: op.direction ?? 0,
        ...(ctx.locked ? { locked: ctx.locked } : {})
      })?.warnings ?? [])
    ]
    const index = placedIndex(draft, spot)
    if (index < 0) return { warnings }
    const target = { lookup, indexes: [index], db }
    if (op.quality)
      warnings.push(...(setQuality.run(draft, { ...target, quality: op.quality })?.warnings ?? []))
    if (op.recipe)
      warnings.push(...(setRecipe.run(draft, { ...target, recipe: op.recipe })?.warnings ?? []))
    for (const [key, value] of Object.entries(op.properties ?? {}))
      setEntityProperty.run(draft, { ...target, key, value: value as JsonValue })
    return { warnings }
  }
})

function blueprintEntities(envelope: BlueprintEnvelope): BlueprintEntity[] {
  const list = rootBlueprint(envelope)['entities']
  return Array.isArray(list) ? (list as unknown as BlueprintEntity[]) : []
}

/** entity_numbers → indexes; an unknown number rejects the op (the agent re-queries). */
function indexesOf(list: BlueprintEntity[], numbers: readonly number[]): number[] {
  return numbers.map((n) => {
    const index = list.findIndex((e) => e.entity_number === n)
    if (index < 0) {
      throw new CommandRejected(
        `No entity with entity_number ${n}. The blueprint may have changed; query again.`
      )
    }
    return index
  })
}

function stepsOf(envelope: BlueprintEnvelope, op: EntityOp, ctx: OpContext): Step[] {
  const list = blueprintEntities(envelope)
  const { db, lookup } = ctx
  const targets = (numbers: readonly number[]): { lookup: PrototypeLookup; indexes: number[] } => ({
    lookup,
    indexes: indexesOf(list, numbers)
  })
  switch (op.op) {
    case 'place':
      return [step(placeOp, { ctx, op })]
    case 'place_line':
      return linePlaces(op, lookup).map((place) => step(placeOp, { ctx, op: place }))
    case 'copy':
      return copySteps(envelope, op, ctx)
    case 'delete':
      return [step(deleteEntities, targets(op.entities))]
    case 'move':
      return [step(moveEntities, { ...targets(op.entities), dx: op.dx, dy: op.dy })]
    case 'rotate':
      return [step(rotateEntities, { ...targets(op.entities), turn: op.turn })]
    case 'mirror':
      return [step(mirrorEntities, { ...targets(op.entities), axis: op.axis })]
    case 'set_recipe':
    case 'set_quality':
    case 'set_modules':
    case 'set_property':
      return [settingStep(op, targets(op.entities), db)]
    case 'set_tiles':
      return [step(setTiles, { cells: tileCells(op, db), name: op.name })]
    case 'connect_wire':
    case 'disconnect_wire': {
      indexesOf(list, [op.from.entity, op.to.entity])
      const ends = { a: op.from, b: op.to }
      return op.op === 'connect_wire'
        ? [step(connectWire, { ...ends, db, lookup })]
        : [step(disconnectWire, ends)]
    }
  }
}

type Position = { x: number; y: number }
type LineOp = Extract<AgentOp, { op: 'place_line' }>
type CopyOp = Extract<AgentOp, { op: 'copy' }>

/** The way a line runs from `from` to `to`, as a 16-way direction (north when it has one entity). */
function lineDirection(from: Position, to: Position): number {
  if (to.x > from.x) return 4
  if (to.x < from.x) return 12
  return to.y > from.y ? 8 : 0
}

/** The place ops of a line: one entity per footprint along the row or column. */
function linePlaces(op: LineOp, lookup: PrototypeLookup): PlaceOp[] {
  const { from, to } = op
  if (from.x !== to.x && from.y !== to.y)
    throw new CommandRejected(
      'A line runs along one row or column: give from and to the same x or the same y.'
    )
  const direction = op.direction ?? lineDirection(from, to)
  const info = lookup(op.name)
  // The footprint turns only as placement turns it: never for a prototype that cannot rotate.
  const sideways = canRotate(info) && direction % 8 === 4
  const size = info ?? { width: 1, height: 1 }
  const width = sideways ? size.height : size.width
  const height = sideways ? size.width : size.height
  const along = from.x === to.x ? height : width
  const distance = Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
  const count = Math.floor(distance / along + 1e-9) + 1
  if (count > MAX_LINE) throw new CommandRejected(`At most ${MAX_LINE} entities in one line.`)
  const ux = Math.sign(to.x - from.x)
  const uy = Math.sign(to.y - from.y)
  return Array.from({ length: count }, (_, i) => ({
    op: 'place' as const,
    name: op.name,
    position: { x: from.x + ux * along * i, y: from.y + uy * along * i },
    direction,
    ...(op.quality ? { quality: op.quality } : {}),
    ...(op.properties ? { properties: op.properties } : {})
  }))
}

/** A copy op: the entities (with the wires among them) pasted count times, dx, dy apart. */
function copySteps(envelope: BlueprintEnvelope, op: CopyOp, ctx: OpContext): Step[] {
  if (op.dx === 0 && op.dy === 0) throw new CommandRejected('Copy by a non-zero dx or dy.')
  const list = blueprintEntities(envelope)
  const indexes = indexesOf(list, op.entities)
  const blueprint = rootBlueprint(envelope) as unknown as Blueprint
  const clip = copySelection(blueprint, indexes, ctx.lookup)
  // copySelection centres the clip; undo that shift so offset 0 is where they stand.
  const first = list[Math.min(...indexes)]!.position
  const moved = clip.entities![0]!.position
  const base = { x: first.x - moved.x, y: first.y - moved.y }
  return Array.from({ length: op.count ?? 1 }, (_, i): Step => [
    pasteEntities as Command<never>,
    {
      clip,
      offset: { x: base.x + op.dx * (i + 1), y: base.y + op.dy * (i + 1) },
      lookup: ctx.lookup,
      db: ctx.db,
      ...(ctx.locked ? { locked: ctx.locked } : {})
    }
  ])
}

type SetTilesOp = Extract<AgentOp, { op: 'set_tiles' }>

/** The cells a `set_tiles` op covers; refuses an unknown tile when game data is loaded. */
function tileCells(op: SetTilesOp, db: PrototypeDb | null): { x: number; y: number }[] {
  if ((op.area === undefined) === (op.cells === undefined))
    throw new CommandRejected('Give area or cells (one of them).')
  if (op.name !== null && db && !db.tiles.includes(op.name))
    throw new CommandRejected(`Unknown tile ${op.name}.`)
  if (op.cells) return op.cells
  const { left, top, right, bottom } = op.area!
  if (right <= left || bottom <= top) throw new CommandRejected('The area is empty.')
  if ((right - left) * (bottom - top) > MAX_TILES_PER_EDIT)
    throw new CommandRejected(`At most ${MAX_TILES_PER_EDIT.toLocaleString('en')} tiles at once.`)
  return boxCells({ left, top, right, bottom })
}

export interface ApplyOpsArgs extends OpContext {
  ops: readonly AgentOp[]
  /** Undo menu text. */
  label: string
}

/**
 * All ops as one command, so accepting a proposal is one undo step (05 § Undo
 * history). It runs on the whole edit state, since instance ops change the
 * links too. Instance ops run the sub-blueprint commands; every other op
 * (the parameter commands too, which look at the links) is
 * checked against the lock here, as `execute` checks other commands (11 §
 * Locking), with the instances as they are at that op.
 */
export const applyAgentOps = defineStateCommand<ApplyOpsArgs>({
  name: 'applyAgentOps',
  label: (args) => args.label,
  ownsInstances: true,
  run(draft, args) {
    const warnings: string[] = []
    const variant = draft.links.variant && plain(draft.links.variant)
    if (variant && args.base) {
      // Only the definition changes; the store resolves the blueprint again (10 § Agent access).
      const pins = pinVariantOps(args.base, variant, args.ops)
      for (const op of args.ops) {
        const pin = args.pinned?.(op) ?? pins.get(op)
        warnings.push(...(runVariantOp(draft, op, args, pin).warnings ?? []))
      }
      return { warnings }
    }
    for (const op of args.ops) {
      if (isVariantOp(op)) throw new CommandRejected('This document is not a variant.')
      if (variant && !isInstanceOp(op)) throw new CommandRejected(VARIANT_READ_ONLY)
      if (isInstanceOp(op)) {
        warnings.push(...(runInstanceOp(draft, op, args)?.warnings ?? []))
        continue
      }
      const instances = plain(draft.links.instances ?? [])
      const envelope = draft.envelope as BlueprintEnvelope
      const before = instances.length ? plain(envelope) : undefined
      if (isParameterOp(op)) {
        warnings.push(...(runParameterOp(draft, op, args)?.warnings ?? []))
      } else {
        const ctx = { ...args, locked: lockedMembers(instances) }
        for (const [command, stepArgs] of stepsOf(envelope, op, ctx)) {
          warnings.push(...(command.run(envelope, stepArgs as never)?.warnings ?? []))
        }
      }
      const problem = before && lockProblem(before, plain(envelope), instances)
      if (problem) throw new CommandRejected(problem)
    }
    return { warnings }
  }
})

export interface OpResult {
  ok: boolean
  /** The id of the instance a `place_instance` op placed. */
  instance?: string
  /** Why the op was refused (it is left out of the draft). */
  error?: string
  warnings?: string[]
  /** entity_number of the entity a `place` op created. */
  created?: number
  /** entity_numbers a `place_line`, `copy` or `place_instance` op created, in order. */
  created_entities?: number[]
  /** Parameter ops: the title the entry had when the op ran, also on a refused op. */
  parameter?: string
  /** Parameter ops: the entry's index after the op; absent when it was removed. */
  parameter_index?: number
  /** Parameter ops: entity_numbers whose settings used the entry when the op ran. */
  used_by?: number[]
  /**
   * On a variant, for ops on entities: the entity_numbers they have in the
   * whole draft, which excluding entities numbers again.
   */
  entities?: number[]
  /** On a variant, for a `delete`: the numbers in the base of the entities it excluded. */
  excluded?: number[]
}

/**
 * Applies the ops one by one: refused ops are skipped and reported, the rest
 * build the draft, the envelope and the links (07 § Write tools). Never
 * throws for a refused op. With the document's links, an op that changes the
 * inside of a sub-blueprint is refused (11 § Locking).
 */
export function runOps(
  envelope: BlueprintEnvelope,
  ops: readonly AgentOp[],
  ctx: OpContext,
  links: DocumentLinks = NO_LINKS
): { envelope: BlueprintEnvelope; links: DocumentLinks; results: OpResult[] } {
  const { variant } = links
  if (variant && ctx.base)
    return runVariantOps(envelope, ops, { ...ctx, base: ctx.base }, { ...links, variant })
  let current = envelope
  let currentLinks = links
  // Warnings about the parameters list that each parameter op brought (05 § Parameters).
  const brought: BroughtWarnings[] = []
  const results = ops.map((op): OpResult => {
    const spot = op.op === 'place' ? placed(current, op, ctx) : undefined
    const bulk = op.op === 'place_line' || op.op === 'copy'
    const firstNew = bulk ? nextEntityNumber(blueprintEntities(current)) : 0
    const before = op.op === 'place_instance' ? new Set(instanceIds(currentLinks)) : undefined
    const parameter = isParameterOp(op) ? parameterState(current, op, ctx) : undefined
    const args = { ...ctx, ops: [op], label: '' }
    const result = execute(current, emptyHistory(), applyAgentOps, args, { links: currentLinks })
    if (!result.ok) return { ok: false, error: result.message, ...parameter?.title }
    current = result.envelope
    currentLinks = result.links
    const out: OpResult = { ok: true }
    if (before) {
      const made = currentLinks.instances?.find((i) => !before.has(i.id))
      if (made) {
        out.instance = made.id
        out.created_entities = made.members.map((m) => m.entity)
      }
    }
    if (result.warnings.length > 0) out.warnings = result.warnings
    if (parameter) brought.push(parameter.finish(current, out))
    if (spot) {
      const created = blueprintEntities(current)[placedIndex(current, spot)]
      if (created) out.created = created.entity_number
    }
    if (bulk) {
      out.created_entities = blueprintEntities(current)
        .map((e) => e.entity_number)
        .filter((n) => n >= firstNew)
    }
    return out
  })
  addBroughtWarnings(current, brought)
  return { envelope: current, links: currentLinks, results }
}

/** An op's result, and the warnings about the parameters list that the op brought. */
interface BroughtWarnings {
  out: OpResult
  warnings: string[]
}

/** What a parameter op is about before it runs; `finish` adds it to the op's result afterwards. */
function parameterState(
  envelope: BlueprintEnvelope,
  op: ParameterOp,
  ctx: OpContext
): {
  title: Pick<OpResult, 'parameter'>
  finish(after: BlueprintEnvelope, out: OpResult): BroughtWarnings
} {
  const before = rootBlueprint(envelope)
  const target = parameterTarget(before, op, ctx)
  const title = target ? { parameter: parameterTitle(target) } : {}
  return {
    title,
    finish(envelopeAfter, out) {
      const after = rootBlueprint(envelopeAfter)
      const old = new Set(parameterWarnings(before))
      const index = target && parameterIndexAfter(op, target, after)
      Object.assign(out, title)
      if (index !== undefined) out.parameter_index = index
      if (target) out.used_by = usedBy(before, target)
      return { out, warnings: parameterWarnings(after).filter((w) => !old.has(w)) }
    }
  }
}

/** Adds the brought warnings that still hold in the whole draft: a later op may put one right. */
function addBroughtWarnings(draft: BlueprintEnvelope, brought: readonly BroughtWarnings[]): void {
  if (!brought.some((b) => b.warnings.length > 0)) return
  const left = new Set(parameterWarnings(rootBlueprint(draft)))
  for (const { out, warnings } of brought) {
    const kept = warnings.filter((w) => left.has(w))
    if (kept.length > 0) out.warnings = [...(out.warnings ?? []), ...kept]
  }
}

const instanceIds = (links: DocumentLinks): string[] => (links.instances ?? []).map((i) => i.id)

/**
 * The entity_numbers an op touches in the draft, for highlighting it on the
 * canvas (07 § Proposal review): the entity a `place` created, both ends of a
 * wire, the members of the instance an instance op placed or changed (in the
 * draft's `instances`), the entities whose settings use a parameter, the
 * listed entities otherwise. Nothing for a refused op, a delete (deleted
 * entities are not in the draft) or a detach (its entities are no instance's
 * any more).
 */
export function opEntities(
  op: AgentOp,
  result: OpResult | undefined,
  instances: readonly Instance[] = []
): number[] {
  if (!result?.ok) return []
  switch (op.op) {
    case 'place':
      return result.created === undefined ? [] : [result.created]
    case 'place_line':
    case 'copy':
      return result.created_entities ?? []
    case 'place_instance': {
      // Its members now: a later op (a swap to the base) may have changed them.
      const instance = instances.find((i) => i.id === result.instance)
      return instance ? instance.members.map((m) => m.entity) : (result.created_entities ?? [])
    }
    case 'delete':
    case 'set_tiles':
    case 'set_variant_meta':
    case 'delete_instance':
    case 'detach_instance':
      return []
    case 'move_instance':
    case 'rotate_instance':
    case 'mirror_instance':
    case 'swap_instance':
    case 'update_instance':
    case 'set_instance_parameters': {
      const instance = instances.find((i) => i.id === op.id)
      return instance ? instance.members.map((m) => m.entity) : []
    }
    case 'connect_wire':
    case 'disconnect_wire':
      return [op.from.entity, op.to.entity]
    case 'set_parameter':
    case 'add_parameter':
    case 'remove_parameter':
    case 'move_parameter':
    case 'clear_parameter':
      return result.used_by ?? []
    case 'include_entities':
      return result.entities ?? []
    default:
      return result.entities ?? op.entities
  }
}

/**
 * A short description of an op for the proposal list; `names` gives titles for
 * instance ops and says whether the document is a variant, the op's result in
 * the draft gives the title of a parameter.
 */
export function describeOp(
  op: AgentOp,
  names?: OpNames & { variant?: boolean },
  result?: Pick<OpResult, 'parameter'>
): string {
  if (isInstanceOp(op)) return describeInstanceOp(op, names)
  if (isParameterOp(op)) return describeParameterOp(op, result?.parameter)
  const n = (list: readonly number[]): string =>
    list.length === 1 ? `entity ${list[0]}` : `${list.length} entities`
  switch (op.op) {
    case 'place': {
      const recipe = op.recipe ? ` (${op.recipe})` : ''
      return `Place ${op.name} at ${op.position.x}, ${op.position.y}${recipe}`
    }
    case 'place_line':
      return `Place ${op.name} from ${op.from.x}, ${op.from.y} to ${op.to.x}, ${op.to.y}`
    case 'copy': {
      const times = op.count && op.count > 1 ? ` ${op.count} times` : ''
      return `Copy ${n(op.entities)}${times} by ${op.dx}, ${op.dy}`
    }
    case 'delete':
      // On a variant, as its command's label (10 § Excluded entities).
      return `${names?.variant ? 'Exclude' : 'Delete'} ${n(op.entities)}`
    case 'include_entities':
      return `Include ${n(op.entities)} of the base`
    case 'clear_variant_entity':
      return `Inherit the settings of ${n(op.entities)}`
    case 'set_variant_meta':
      return `${op.value === null ? 'Inherit' : 'Set'} ${op.field}`
    case 'move':
      return `Move ${n(op.entities)} by ${op.dx}, ${op.dy}`
    case 'rotate':
      return `Rotate ${n(op.entities)} ${op.turn === 'cw' ? 'clockwise' : 'anticlockwise'}`
    case 'mirror':
      return `Mirror ${n(op.entities)} ${op.axis}ly`
    case 'set_recipe':
      return op.recipe
        ? `Set recipe ${op.recipe} on ${n(op.entities)}`
        : `Clear recipe of ${n(op.entities)}`
    case 'set_quality':
      return `Set quality ${op.quality} on ${n(op.entities)}`
    case 'set_modules':
      return `Set modules of ${n(op.entities)}`
    case 'set_property':
      return `Set ${op.key} on ${n(op.entities)}`
    case 'set_tiles':
      return tilesText(op)
    case 'connect_wire':
      return `Connect entity ${op.from.entity} to ${op.to.entity}`
    case 'disconnect_wire':
      return `Disconnect entity ${op.from.entity} from ${op.to.entity}`
  }
}

function tilesText(op: SetTilesOp): string {
  const a = op.area
  const cells = op.cells?.length ?? 0
  const cellText = cells === 1 ? '1 cell' : `${cells} cells`
  const where = a ? `${a.right - a.left}×${a.bottom - a.top} at ${a.left}, ${a.top}` : cellText
  return op.name === null ? `Remove tiles on ${where}` : `Lay ${op.name} on ${where}`
}

/** A draft's current value, or the value itself when it is not a draft. */
const plain = <T>(value: T): T => (isDraft(value) ? current(value as Draft<T>) : value)

/**
 * Replaces the document's item with another of the same kind (`propose_import`,
 * Replace from string). A blueprint replaced with a blueprint keeps the
 * sub-blueprint links whose entities or tiles are still in the new one, and
 * unmarks or re-adds those changed in the game as `choices` say
 * (`relinkReplaced`); the others go (11 § Replacing the parent).
 */
export const replaceItem = defineStateCommand<{ item: JsonObject; label: string } & RelinkChoices>({
  name: 'replaceItem',
  label: (args) => args.label,
  ownsInstances: true,
  run(draft, args) {
    const node = rootNode(draft.envelope as BlueprintEnvelope)
    const instances = draft.links.instances
    const old = instances?.length ? plain(instances) : undefined
    const before =
      old && node.kind === 'blueprint' && args.item.item === 'blueprint'
        ? (plain(node.payload) as Blueprint)
        : undefined
    for (const k of Object.keys(node.payload)) delete node.payload[k]
    Object.assign(node.payload, copy(args.item))
    let dropped = old?.length ?? 0
    delete (draft.links as { instances?: unknown }).instances
    const warnings: string[] = []
    if (before && old) {
      const relinked = relinkReplaced(draft, before, old, args)
      dropped += relinked.dropped - old.length
      warnings.push(...relinked.warnings)
    }
    if (dropped) {
      const what = dropped === 1 ? '1 sub-blueprint link' : `${dropped} sub-blueprint links`
      warnings.unshift(`Removed ${what}; the new blueprint has no link to them.`)
    }
    return warnings.length ? { warnings } : undefined
  }
})
