import { current, isDraft, original } from 'immer'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { mirrorPosition, rotatePosition, unionBoxes, type Box, type Position } from '../geometry'
import { entityFootprint, type Blueprint, type BlueprintEntity, type BlueprintTile } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { lockedCells, lockedMembers, lockMessage } from '../subbp/lock'
import type { Materialised } from '../subbp/materialise'
import { hasOverrides } from '../subbp/overrides'
import { dropEntries, instanceEntryKeys } from '../subbp/parameters'
import { orient, place } from '../subbp/place'
import { differsText, relinkInstances, type RelinkDiffers } from '../subbp/relink'
import { syncInstancesIn, syncOverlaps, type SyncSource } from '../subbp/sync'
import type { Instance, Member, Placement } from '../subbp/types'
import { settingSignals, type ParameterChanges } from '../variants'
import { CommandRejected, type Command } from './command'
import { rootBlueprint } from './item'
import {
  deleteEntities,
  mirrorEntities,
  mirrorPivot,
  moveEntities,
  rotateEntities,
  rotationPivot,
  selectionOnRailGrid,
  type MirrorAxis,
  type Turn
} from './entities'
import { railGridOrigin } from './place'
import { copy } from './properties'
import { sameSpot } from './replace'
import { defineStateCommand, type DocumentLinks, type EditState } from './state'

/**
 * Sub-blueprint commands (docs/spec/11-sub-blueprints.md § Commands). They
 * change entities and instance records together, so they skip the lock check
 * (`ownsInstances`); everything else that touches an instance is refused.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** The instances of the document's blueprint (a draft list; empty when there are none). */
function listAt(draft: EditState): Instance[] {
  return draft.links.instances ?? []
}

/** Gives the document's blueprint these instances. */
function setInstances(draft: EditState, list: Instance[]): void {
  ;(draft.links as Mutable<DocumentLinks>).instances = list
}

/** Drops an emptied list, so links go back to `{}`. */
function tidy(draft: EditState): void {
  const links = draft.links as Mutable<DocumentLinks>
  if (links.instances?.length === 0) delete links.instances
}

// ---------------------------------------------------------------------------
// Place

export interface PlaceInstanceArgs {
  /** The new instance's id, unique in the parent. */
  id: string
  /** The library entry id of the source. */
  source: string
  title: string
  materialised: Materialised
  placement: Placement
  lookup: PrototypeLookup
  /** For the wire connectors of entities that replace others; without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Own parameters filled in before placing (11 § Own parameters), applied in the same step. */
  overrides?: ParameterChanges
}

export const placeInstance = defineStateCommand<PlaceInstanceArgs>({
  name: 'placeInstance',
  label: (args) => `Place ${args.title}`,
  ownsInstances: true,
  run(draft, args) {
    const list = listAt(draft)
    if (list.some((i) => i.id === args.id))
      throw new CommandRejected('That sub-blueprint is already placed.')
    const otherEntries = new Set(list.flatMap((i) => instanceEntryKeys(i)))
    const { instance, warnings } = place(draft.envelope as BlueprintEnvelope, {
      ...args,
      otherEntries,
      locked: lockedMembers(list)
    })
    if (draft.links.instances) draft.links.instances.push(instance)
    else setInstances(draft, [instance])
    if (!hasOverrides(args.overrides)) return { warnings }
    // Placed as the source, then brought to its own parameters where it stands.
    const placed = listAt(draft)
    const at = placed.length - 1
    const parent = rootBlueprint(draft.envelope as BlueprintEnvelope)
    const outcome = syncInstancesIn(
      parent,
      [
        {
          instance: { ...instance, overrides: args.overrides },
          sourceId: args.source,
          source: { title: args.title, materialised: args.materialised }
        }
      ],
      {
        lookup: args.lookup,
        db: args.db,
        otherEntries,
        takenCells: new Set(lockedCells(placed.slice(0, at)).keys()),
        locked: lockedMembers(placed),
        keepPlacement: true
      }
    )
    placed[at] = outcome.instances[0]!
    return { warnings: [...warnings, ...outcome.warnings] }
  }
})

// ---------------------------------------------------------------------------
// Update, swap, relink

export interface InstanceUpdate {
  id: string
  source: string
  /** Its new own parameters (11 § Own parameters); `null` drops them, absent keeps them. */
  overrides?: ParameterChanges | null
}

export interface SyncInstancesArgs {
  /** The instances to update, each with the source it gets: its own, or another (swap, relink). */
  updates: readonly InstanceUpdate[]
  /** Materialised sources by library entry id, each materialised once. */
  sources: Readonly<Record<string, SyncSource>>
  lookup: PrototypeLookup
  db?: PrototypeDb | null
  /** A swap or relink to another source: labelled "Swap to <title>". */
  swap?: boolean
  /** Keep the placements, without aligning (`SyncContext.keepPlacement`). */
  keepPlacement?: boolean
  /** Refuse instead of replacing what stands in the way (`SyncContext.refuseBlocked`). */
  refuseBlocked?: boolean
  /** The undo label of an own parameter change ("Set Train Limit"). */
  label?: string
  /** Own parameter changes with the same key, shortly after each other, are one step. */
  mergeKey?: string
}

function syncLabel(args: SyncInstancesArgs): string {
  if (args.label !== undefined) return args.label
  const one = args.updates.length === 1
  if (!args.swap) return one ? 'Update sub-blueprint' : 'Update sub-blueprints'
  const title = one ? args.sources[args.updates[0]!.source]?.title : undefined
  return title === undefined ? 'Swap sub-blueprints' : `Swap to ${title}`
}

/** Brings instances up to date, or swaps them to another source, as one step. */
export const syncInstances = defineStateCommand<SyncInstancesArgs>({
  name: 'syncInstances',
  label: syncLabel,
  mergeKey: (args) => args.mergeKey,
  ownsInstances: true,
  run(draft, args) {
    const list = listAt(draft)
    const parent = rootBlueprint(draft.envelope as BlueprintEnvelope)
    const ids = new Set(args.updates.map((u) => u.id))
    if (ids.size !== args.updates.length)
      throw new CommandRejected('A sub-blueprint is listed twice in one update.')
    const at = args.updates.map((update) => {
      const i = list.findIndex((instance) => instance.id === update.id)
      if (i < 0) throw new CommandRejected('That sub-blueprint no longer exists.')
      return i
    })
    const jobs = args.updates.map((update, n) => {
      const source = Object.hasOwn(args.sources, update.source)
        ? args.sources[update.source]
        : undefined
      if (!source) throw new CommandRejected('The source of that sub-blueprint is not loaded.')
      const record = list[at[n]!]!
      // Records written earlier in the same draft are plain objects, not drafts.
      const instance = isDraft(record) ? (original(record) ?? record) : record
      const { overrides } = update
      return {
        instance:
          overrides === undefined ? instance : { ...instance, overrides: overrides ?? undefined },
        sourceId: update.source,
        source
      }
    })
    const others = list.filter((i) => !ids.has(i.id))
    const takenCells = new Set(lockedCells(others).keys())
    const otherEntries = new Set(others.flatMap((i) => instanceEntryKeys(i)))
    const locked = lockedMembers(list)
    const outcome = syncInstancesIn(parent, jobs, { ...args, takenCells, otherEntries, locked })
    outcome.instances.forEach((instance, n) => replaceRecord(list, at[n]!, instance))
    const warnings = [...outcome.warnings]
    const overlaps = syncOverlaps(
      parent as Blueprint,
      outcome.changed,
      lockedMembers(list),
      args.lookup
    )
    if (overlaps) {
      const what = overlaps === 1 ? '1 entity overlaps' : `${overlaps} entities overlap`
      warnings.push(`${what} what is already there.`)
    }
    return { warnings }
  }
})

/** Writes a record only where it differs, so an unchanged update leaves no patch. */
function replaceRecord(list: Instance[], at: number, next: Instance): void {
  if (JSON.stringify(list[at]) !== JSON.stringify(next)) list[at] = next
}

// ---------------------------------------------------------------------------
// Replacing the parent (11 § Replacing the parent)

/** What becomes of an instance whose parts were removed or changed in the game. */
export type ReplaceChoice = 'unmark' | 'restore'

export interface RelinkChoices {
  /** By instance id. An instance that differs and has no choice is unmarked, with a warning. */
  choices?: Readonly<Record<string, ReplaceChoice>>
  /** Materialised sources by library entry id, for the instances to re-add. */
  sources?: Readonly<Record<string, SyncSource>>
  lookup?: PrototypeLookup
  db?: PrototypeDb | null
}

/**
 * Keeps the instances of the document's blueprint after it was replaced (it
 * was `before`, with `instances`): those still in it are relinked; one whose
 * parts were removed or changed is unmarked (detached) or re-added in full
 * from its source at its placement, refused when something stands where it
 * builds. Returns how many instances were dropped, and the warnings.
 */
export function relinkReplaced(
  draft: EditState,
  before: Blueprint,
  instances: readonly Instance[],
  opts: RelinkChoices
): { dropped: number; warnings: string[] } {
  const parent = rootBlueprint(draft.envelope as BlueprintEnvelope)
  const after = (isDraft(parent) ? current(parent) : parent) as unknown as Blueprint
  const relinked = relinkInstances(before, after, instances, opts.lookup)
  setInstances(draft, relinked.instances)
  const choice = (d: RelinkDiffers): ReplaceChoice | undefined => opts.choices?.[d.id]
  const unmark = relinked.differs.filter((d) => choice(d) !== 'restore')
  const restore = relinked.differs.filter((d) => choice(d) === 'restore')
  const warnings: string[] = []
  if (unmark.length) detachInstances.run(draft, { ids: unmark.map((d) => d.id) })
  for (const d of unmark)
    if (!choice(d)) warnings.push(`Unmarked ${d.title}: ${differsText(d)} in the game.`)
  if (restore.length) {
    if (!opts.lookup) throw new CommandRejected('Load the sub-blueprints before re-adding them.')
    const sources = opts.sources ?? {}
    takeOverShared(draft, after, new Set(restore.map((d) => d.id)), sources, opts.lookup)
    const outcome = syncInstances.run(draft, {
      updates: restore.map((d) => ({ id: d.id, source: d.source })),
      sources,
      lookup: opts.lookup,
      db: opts.db ?? null,
      keepPlacement: true,
      refuseBlocked: true
    })
    warnings.push(...(outcome?.warnings ?? []))
  }
  tidy(draft)
  return { dropped: relinked.dropped, warnings }
}

/**
 * Entities an instance to re-add shared with one that is unmarked now are the
 * parent's own, and would stand in its way. Where such an entity is the one
 * its source builds there, the instance gets it as a member. It keeps its
 * number, so other instances that share it still do; when several are
 * re-added, the first in the list gets it.
 */
function takeOverShared(
  draft: EditState,
  parent: Blueprint,
  ids: ReadonlySet<string>,
  sources: Readonly<Record<string, SyncSource>>,
  lookup: PrototypeLookup
): void {
  const list = listAt(draft)
  const held = new Set(list.flatMap((i) => i.members.map((m) => m.entity)))
  const entities = new Map((parent.entities ?? []).map((e) => [e.entity_number, e]))
  const next = list.map((instance): Instance => {
    const source = sources[instance.source]?.materialised.blueprint
    const orphans = (instance.shared ?? []).filter((s) => !held.has(s.entity))
    if (!ids.has(instance.id) || !source || !orphans.length) return instance
    const { offset } = instance.placement
    const built = new Map(
      (orient(copy(source), instance.placement, lookup).entities ?? []).map((e) => [
        e.entity_number,
        { ...e, position: { x: e.position.x + offset.x, y: e.position.y + offset.y } }
      ])
    )
    const at = new Map((source.entities ?? []).map((e) => [e.entity_number, e.position]))
    const taken = orphans.flatMap(({ src, entity }): Member[] => {
      const now = entities.get(entity)
      const wanted = built.get(src)
      if (!now || !wanted || !sameSpot(now, wanted)) return []
      held.add(entity)
      const { x, y } = at.get(src)!
      return [{ entity, src, name: now.name, at: { x, y } }]
    })
    if (!taken.length) return instance
    const moved = new Set(taken.map((m) => m.src))
    const { shared = [], ...rest } = instance
    const left = shared.filter((s) => !moved.has(s.src))
    return {
      ...rest,
      members: [...instance.members, ...taken],
      ...(left.length ? { shared: left } : {})
    }
  })
  setInstances(draft, next)
}

// ---------------------------------------------------------------------------
// Detach

export interface DetachInstancesArgs {
  ids: readonly string[]
}

export const detachInstances = defineStateCommand<DetachInstancesArgs>({
  name: 'detachInstances',
  label: (args) => (args.ids.length === 1 ? 'Detach sub-blueprint' : 'Detach sub-blueprints'),
  ownsInstances: true,
  run(draft, args) {
    const list = listAt(draft)
    const ids = new Set(args.ids)
    if (!list.some((i) => ids.has(i.id)))
      throw new CommandRejected('That sub-blueprint no longer exists.')
    const kept = list.filter((i) => !ids.has(i.id))
    releaseEntries(
      list.filter((i) => ids.has(i.id)),
      kept
    )
    setInstances(draft, kept)
    tidy(draft)
  }
})

// ---------------------------------------------------------------------------
// Move, turn, mirror and delete whole instances

export type InstanceTransform =
  | { kind: 'move'; dx: number; dy: number }
  | { kind: 'rotate'; turn: Turn }
  | { kind: 'mirror'; axis: MirrorAxis }
  | { kind: 'delete' }

export interface TransformInstancesArgs {
  /** Indexes into the blueprint's `entities`: whole instances and any of the parent's own entities. */
  indexes: readonly number[]
  /** Instances taken along by id, for those without entities (tiles only). */
  ids?: readonly string[]
  lookup: PrototypeLookup
  transform: InstanceTransform
}

type PointMap = (p: Position) => Position

/** The entity command a transform runs, with its arguments. */
function entityStep(args: TransformInstancesArgs): [Command<never>, unknown] {
  const { indexes, lookup, transform: t } = args
  const base = { indexes, lookup }
  switch (t.kind) {
    case 'move':
      return [moveEntities as Command<never>, { ...base, dx: t.dx, dy: t.dy }]
    case 'rotate':
      return [rotateEntities as Command<never>, { ...base, turn: t.turn }]
    case 'mirror':
      return [mirrorEntities as Command<never>, { ...base, axis: t.axis }]
    case 'delete':
      return [deleteEntities as Command<never>, base]
  }
}

/**
 * Runs an entity command on a selection that may hold instances (11 §
 * Locking): each instance in it must be whole. Moved, turned and mirrored
 * instances get the transform composed into their placement and take their
 * tiles along; deleted ones lose their record and their tiles.
 */
export const transformInstances = defineStateCommand<TransformInstancesArgs>({
  name: 'transformInstances',
  label: (args) => {
    if (!args.indexes.length) return `${VERBS[args.transform.kind]} sub-blueprint`
    const [command, stepArgs] = entityStep(args)
    return command.label(stepArgs as never)
  },
  ownsInstances: true,
  run(draft, args) {
    const envelope = draft.envelope as BlueprintEnvelope
    const parent = rootBlueprint(envelope)
    const list = listAt(draft)
    const selected = selectedEntities(parent, args.indexes)
    const touched = wholeInstances(list, selected, args.ids ?? [])
    const { pointMap, shift } = transformPoint(args, selected, touched)
    const [command, stepArgs] = entityStep(args)
    const outcome = command.run(envelope, stepArgs as never)
    const t = args.transform
    if (!touched.length || (t.kind === 'move' && t.dx === 0 && t.dy === 0)) return outcome
    if (shift.x || shift.y)
      for (const e of selected) {
        e.position.x += shift.x
        e.position.y += shift.y
      }
    if (t.kind === 'delete') {
      const gone = new Set(touched)
      clearTiles(parent, touched)
      const kept = list.filter((i) => !gone.has(i))
      dropInstanceEntries(parent, touched, kept)
      setInstances(draft, kept)
      tidy(draft)
      return outcome
    }
    checkTileTargets(list, touched, pointMap)
    moveTiles(parent, touched, pointMap)
    for (const instance of touched) {
      instance.placement = composed(instance.placement, t, pointMap)
      instance.tiles = instance.tiles.map((cell) => cellAfter(cell, pointMap))
    }
    for (const instance of touched) checkPlacement(parent, instance, args.lookup)
    return outcome
  }
})

function selectedEntities(parent: JsonObject, indexes: readonly number[]): BlueprintEntity[] {
  const entities = (parent['entities'] ?? []) as unknown as BlueprintEntity[]
  return [...new Set(indexes)].map((i) => {
    const e = entities[i]
    if (!e) throw new CommandRejected('A selected entity no longer exists.')
    return e
  })
}

const VERBS: Record<InstanceTransform['kind'], string> = {
  move: 'Move',
  rotate: 'Rotate',
  mirror: 'Mirror',
  delete: 'Delete'
}

/** The instances the selection holds (and those named), refusing one that is only partly selected. */
function wholeInstances(
  list: Instance[],
  selected: readonly BlueprintEntity[],
  ids: readonly string[]
): Instance[] {
  const members = lockedMembers(list)
  const numbers = new Set(selected.map((e) => e.entity_number))
  const named = new Set(ids)
  const touched = new Set<Instance>(list.filter((i) => named.has(i.id)))
  for (const e of selected) {
    const instance = members.get(e.entity_number)
    if (instance) touched.add(instance)
  }
  for (const instance of touched)
    if (!instance.members.every((m) => numbers.has(m.entity)))
      throw new CommandRejected(lockMessage(instance))
  return [...touched]
}

/** Where a point goes under a transform about a pivot. */
function pointMapAbout(t: InstanceTransform, pivot: Position): PointMap {
  if (t.kind === 'rotate') return (p) => rotatePosition(p, pivot, t.turn === 'cw' ? 1 : -1)
  if (t.kind === 'mirror') return (p) => mirrorPosition(p, pivot, t.axis)
  return (p) => p
}

/**
 * Where a point goes under the transform, and the shift that takes the entity
 * command's result there. The entity command turns around its selection's
 * box; a box off the tile grid (rolling stock, an entity the size table gets
 * wrong) would put the instances off the grid, so whole instances turn
 * around the box rounded out to whole tiles instead. Turning about another
 * point is the same turn plus a shift.
 */
function transformPoint(
  args: TransformInstancesArgs,
  selected: readonly BlueprintEntity[],
  touched: readonly Instance[]
): { pointMap: PointMap; shift: Position } {
  const t = args.transform
  const none = { x: 0, y: 0 }
  if (t.kind === 'move') return { pointMap: (p) => ({ x: p.x + t.dx, y: p.y + t.dy }), shift: none }
  const own = unionBoxes(selected.map((e) => entityFootprint(e, args.lookup(e.name)).box))
  const box =
    own ??
    unionBoxes(
      touched.flatMap((i) =>
        i.tiles.map((c) => ({ left: c.x, top: c.y, right: c.x + 1, bottom: c.y + 1 }))
      )
    )
  if (t.kind === 'delete' || !box) return { pointMap: (p) => p, shift: none }
  const rail = selectionOnRailGrid(selected, args.lookup)
  const whole = {
    left: Math.floor(box.left),
    top: Math.floor(box.top),
    right: Math.ceil(box.right),
    bottom: Math.ceil(box.bottom)
  }
  const pivotOf = (b: Box): Position =>
    t.kind === 'rotate' ? rotationPivot(b, t.turn, rail) : mirrorPivot(b, rail)
  const pointMap = pointMapAbout(t, pivotOf(whole))
  if (!own) return { pointMap, shift: none }
  const used = pointMapAbout(t, pivotOf(own))(none)
  const wanted = pointMap(none)
  return { pointMap, shift: { x: wanted.x - used.x + 0, y: wanted.y - used.y + 0 } }
}

/**
 * A placement followed by the transform. The mirror and the turns compose as
 * rotations and reflections about the origin (a mirror reverses the turns; a
 * vertical mirror is a horizontal one and half a turn); the offset goes where
 * the transform takes it.
 */
export function composed(
  placement: Placement,
  transform: InstanceTransform,
  pointMap: PointMap
): Placement {
  const moved = pointMap(placement.offset)
  const offset = { x: moved.x + 0, y: moved.y + 0 }
  const quarter = (n: number): Placement['turns'] => (((n % 4) + 4) % 4) as Placement['turns']
  switch (transform.kind) {
    case 'rotate':
      return {
        turns: quarter(placement.turns + (transform.turn === 'cw' ? 1 : -1)),
        mirror: placement.mirror,
        offset
      }
    case 'mirror':
      return {
        turns: quarter((transform.axis === 'horizontal' ? 0 : 2) - placement.turns),
        mirror: !placement.mirror,
        offset
      }
    default:
      return { ...placement, offset }
  }
}

const cellAfter = (cell: Position, pointMap: PointMap): Position => {
  const c = pointMap({ x: cell.x + 0.5, y: cell.y + 0.5 })
  return { x: c.x - 0.5 + 0, y: c.y - 0.5 + 0 }
}

const cellKey = (p: Position): string => `${p.x},${p.y}`

/** Refuses a transform that would put an instance's tile on a cell of another instance. */
function checkTileTargets(
  list: readonly Instance[],
  touched: readonly Instance[],
  pointMap: PointMap
): void {
  const moving = new Set(touched)
  const owned = lockedCells(list.filter((i) => !moving.has(i)))
  for (const instance of touched)
    for (const cell of instance.tiles) {
      const owner = owned.get(cellKey(cellAfter(cell, pointMap)))
      if (owner) throw new CommandRejected(lockMessage(owner))
    }
}

/**
 * Refuses a placement an update could not use: an offset that is not whole
 * tiles, or rails no longer on the parent's rail grid (the pivot keeps a rail
 * grid with an even coordinate sum, not every one).
 */
function checkPlacement(parent: JsonObject, instance: Instance, lookup: PrototypeLookup): void {
  const { offset } = instance.placement
  if (!Number.isInteger(offset.x) || !Number.isInteger(offset.y))
    throw new CommandRejected('Sub-blueprints move by whole tiles.')
  const numbers = new Set(instance.members.map((m) => m.entity))
  const entities = (parent['entities'] ?? []) as unknown as BlueprintEntity[]
  const members = entities.filter((e) => numbers.has(e.entity_number))
  if (!selectionOnRailGrid(members, lookup)) return
  const own = railGridOrigin({ entities: members } as Blueprint, lookup)
  const target = railGridOrigin(parent as Blueprint, lookup)
  if (own.x !== target.x || own.y !== target.y)
    throw new CommandRejected('That would put the rails off the rail grid.')
}

/** Takes the instances' tiles to their new cells (overwriting what is there). */
function moveTiles(parent: JsonObject, instances: readonly Instance[], pointMap: PointMap): void {
  const tiles = parent['tiles']
  if (!Array.isArray(tiles)) return
  const cells = new Set(instances.flatMap((i) => i.tiles.map(cellKey)))
  if (!cells.size) return
  const list = tiles as unknown as BlueprintTile[]
  const moving = list.filter((t) => cells.has(cellKey(t.position)))
  const target = new Map(
    moving.map((t) => {
      const to = cellAfter(t.position, pointMap)
      return [cellKey(to), { ...t, position: { ...t.position, x: to.x, y: to.y } }]
    })
  )
  const rest = list.filter(
    (t) => !cells.has(cellKey(t.position)) && !target.has(cellKey(t.position))
  )
  parent['tiles'] = [...rest, ...target.values()] as unknown as JsonObject[]
}

/**
 * The detached instances' entries become the parent's own (11 § Parameters):
 * the instances that shared them no longer hold them, so neither their
 * updates nor deleting them can change or remove what the detached entities
 * use.
 */
function releaseEntries(detached: readonly Instance[], kept: Instance[]): void {
  const released = new Set(detached.flatMap((i) => instanceEntryKeys(i)))
  if (!released.size) return
  for (const instance of kept) {
    const keys = instanceEntryKeys(instance)
    const left = keys.filter((k) => !released.has(k))
    if (left.length !== keys.length) instance.entries = left
  }
}

/**
 * Removes the entries only deleted instances held (11 § Parameters), keeping
 * those the parent still uses. Detaching keeps them: the entities stay, and
 * their entries become the parent's own.
 */
function dropInstanceEntries(
  parent: JsonObject,
  deleted: readonly Instance[],
  kept: readonly Instance[]
): void {
  const list = parent['parameters']
  if (!Array.isArray(list)) return
  let used: ReadonlySet<string> | undefined
  const left = dropEntries(
    list,
    new Set(deleted.flatMap((i) => instanceEntryKeys(i))),
    new Set(kept.flatMap((i) => instanceEntryKeys(i))),
    // Read from a snapshot: scanning a large draft is slow (one proxy per element).
    () => (used ??= new Set(settingSignals(current(parent)).keys()))
  )
  if (left === list) return
  if (left.length) parent['parameters'] = left
  else delete parent['parameters']
}

/** Removes the tiles of deleted instances. */
function clearTiles(parent: JsonObject, instances: readonly Instance[]): void {
  const tiles = parent['tiles']
  if (!Array.isArray(tiles)) return
  const cells = new Set(instances.flatMap((i) => i.tiles.map(cellKey)))
  const left = (tiles as unknown as BlueprintTile[]).filter((t) => !cells.has(cellKey(t.position)))
  if (left.length === tiles.length) return
  if (left.length) parent['tiles'] = left as unknown as JsonObject[]
  else delete parent['tiles']
}
