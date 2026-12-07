import { original } from 'immer'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { mirrorPosition, rotatePosition, unionBoxes, type Position } from '../geometry'
import {
  entityFootprint,
  getNode,
  type Blueprint,
  type BlueprintEntity,
  type BlueprintTile,
  type BookPath
} from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { pathKey } from '../model'
import { lockedMembers, lockMessage } from '../subbp/lock'
import type { Materialised } from '../subbp/materialise'
import { place } from '../subbp/place'
import { syncInstancesIn, syncOverlaps, type SyncSource } from '../subbp/sync'
import type { Instance, Placement } from '../subbp/types'
import { CommandRejected, type Command } from './command'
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
import { defineStateCommand, type DocumentLinks, type EditState } from './state'

/**
 * Sub-blueprint commands (docs/spec/11-sub-blueprints.md § Commands). They
 * change entities and instance records together, so they skip the lock check
 * (`ownsInstances`); everything else that touches an instance is refused.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type Instances = Record<string, Instance[]>

/** The instance lists of a draft, created when missing. */
function instancesOf(draft: EditState): Instances {
  const links = draft.links as Mutable<DocumentLinks>
  links.instances ??= {}
  return links.instances
}

/** The instances of the blueprint at `path` (a draft list; empty when there are none). */
function listAt(draft: EditState, path: BookPath): Instance[] {
  return draft.links.instances?.[pathKey(path)] ?? []
}

/** Drops an emptied list, and `instances` when no list is left, so links go back to `{}`. */
function tidy(draft: EditState, path: BookPath): void {
  const links = draft.links as Mutable<DocumentLinks>
  const all = links.instances
  if (!all) return
  const key = pathKey(path)
  if (all[key]?.length === 0) delete all[key]
  if (Object.keys(all).length === 0) delete links.instances
}

function blueprintAt(envelope: BlueprintEnvelope, path: BookPath): JsonObject {
  const node = getNode(envelope, path)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  return node.payload
}

// ---------------------------------------------------------------------------
// Place

export interface PlaceInstanceArgs {
  path: BookPath
  /** The new instance's id, unique in the parent. */
  id: string
  /** The library entry id of the source. */
  source: string
  title: string
  materialised: Materialised
  placement: Placement
  lookup: PrototypeLookup
}

export const placeInstance = defineStateCommand<PlaceInstanceArgs>({
  name: 'placeInstance',
  label: (args) => `Place ${args.title}`,
  ownsInstances: true,
  run(draft, args) {
    const all = instancesOf(draft)
    const key = pathKey(args.path)
    if (all[key]?.some((i) => i.id === args.id))
      throw new CommandRejected('That sub-blueprint is already placed.')
    const { instance, warnings } = place(draft.envelope as BlueprintEnvelope, args)
    all[key] ??= []
    all[key].push(instance)
    return { warnings }
  }
})

// ---------------------------------------------------------------------------
// Update, swap, relink

export interface SyncInstancesArgs {
  path: BookPath
  /** The instances to update, each with the source it gets: its own, or another (swap, relink). */
  updates: readonly { id: string; source: string }[]
  /** Materialised sources by library entry id, each materialised once. */
  sources: Readonly<Record<string, SyncSource>>
  lookup: PrototypeLookup
  db?: PrototypeDb | null
  /** A swap or relink to another source: labelled "Swap to <title>". */
  swap?: boolean
}

function syncLabel(args: SyncInstancesArgs): string {
  const one = args.updates.length === 1
  if (!args.swap) return one ? 'Update sub-blueprint' : 'Update sub-blueprints'
  const title = one ? args.sources[args.updates[0]!.source]?.title : undefined
  return title === undefined ? 'Swap sub-blueprints' : `Swap to ${title}`
}

/** Brings instances up to date, or swaps them to another source, as one step. */
export const syncInstances = defineStateCommand<SyncInstancesArgs>({
  name: 'syncInstances',
  label: syncLabel,
  ownsInstances: true,
  run(draft, args) {
    const list = listAt(draft, args.path)
    const parent = blueprintAt(draft.envelope as BlueprintEnvelope, args.path)
    const at = args.updates.map((update) => {
      const i = list.findIndex((instance) => instance.id === update.id)
      if (i < 0) throw new CommandRejected('That sub-blueprint no longer exists.')
      return i
    })
    const jobs = args.updates.map((update, n) => {
      const source = args.sources[update.source]
      if (!source) throw new CommandRejected('The source of that sub-blueprint is not loaded.')
      return { instance: original(list[at[n]!]!) ?? list[at[n]!]!, sourceId: update.source, source }
    })
    const outcome = syncInstancesIn(parent, jobs, args)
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
// Detach

export interface DetachInstancesArgs {
  path: BookPath
  ids: readonly string[]
}

export const detachInstances = defineStateCommand<DetachInstancesArgs>({
  name: 'detachInstances',
  label: (args) => (args.ids.length === 1 ? 'Detach sub-blueprint' : 'Detach sub-blueprints'),
  ownsInstances: true,
  run(draft, args) {
    const list = listAt(draft, args.path)
    const ids = new Set(args.ids)
    if (!list.some((i) => ids.has(i.id)))
      throw new CommandRejected('That sub-blueprint no longer exists.')
    const kept = list.filter((i) => !ids.has(i.id))
    instancesOf(draft)[pathKey(args.path)] = kept
    tidy(draft, args.path)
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
  path: BookPath
  /** Indexes into the blueprint's `entities`: whole instances and any of the parent's own entities. */
  indexes: readonly number[]
  lookup: PrototypeLookup
  transform: InstanceTransform
}

type PointMap = (p: Position) => Position

/** The entity command a transform runs, with its arguments. */
function entityStep(args: TransformInstancesArgs): [Command<never>, unknown] {
  const { path, indexes, lookup, transform: t } = args
  const base = { path, indexes, lookup }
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
    const [command, stepArgs] = entityStep(args)
    return command.label(stepArgs as never)
  },
  ownsInstances: true,
  run(draft, args) {
    const envelope = draft.envelope as BlueprintEnvelope
    const parent = blueprintAt(envelope, args.path)
    const list = listAt(draft, args.path)
    const selected = selectedEntities(parent, args.indexes)
    const touched = wholeInstances(list, selected)
    const pointMap = transformPoint(args, selected)
    const [command, stepArgs] = entityStep(args)
    const outcome = command.run(envelope, stepArgs as never)
    if (!touched.length) return outcome
    if (args.transform.kind === 'delete') {
      const gone = new Set(touched)
      clearTiles(parent, touched)
      instancesOf(draft)[pathKey(args.path)] = list.filter((i) => !gone.has(i))
      tidy(draft, args.path)
      return outcome
    }
    moveTiles(parent, touched, pointMap)
    for (const instance of touched) {
      instance.placement = composed(instance.placement, args.transform, pointMap)
      instance.tiles = instance.tiles.map((t) => cellAfter(t, pointMap))
    }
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

/** The instances the selection holds, refusing one that is only partly selected. */
function wholeInstances(list: Instance[], selected: readonly BlueprintEntity[]): Instance[] {
  const members = lockedMembers(list)
  const numbers = new Set(selected.map((e) => e.entity_number))
  const touched = new Set<Instance>()
  for (const e of selected) {
    const instance = members.get(e.entity_number)
    if (instance) touched.add(instance)
  }
  for (const instance of touched)
    if (!instance.members.every((m) => numbers.has(m.entity)))
      throw new CommandRejected(lockMessage(instance))
  return [...touched]
}

/** Where a point goes under the transform, with the pivot the entity command uses. */
function transformPoint(
  args: TransformInstancesArgs,
  selected: readonly BlueprintEntity[]
): PointMap {
  const t = args.transform
  if (t.kind === 'move') return (p) => ({ x: p.x + t.dx, y: p.y + t.dy })
  if (t.kind === 'delete') return (p) => p
  const box = unionBoxes(selected.map((e) => entityFootprint(e, args.lookup(e.name)).box))
  const rail = selectionOnRailGrid(selected, args.lookup)
  if (!box) return (p) => p
  if (t.kind === 'rotate') {
    const pivot = rotationPivot(box, t.turn, rail)
    return (p) => rotatePosition(p, pivot, t.turn === 'cw' ? 1 : -1)
  }
  const pivot = mirrorPivot(box, rail)
  return (p) => mirrorPosition(p, pivot, t.axis)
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
