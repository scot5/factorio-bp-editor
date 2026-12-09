import type { BlueprintEnvelope, JsonObject } from '../codec'
import { snapCenter, type Position } from '../geometry'
import {
  entityFootprint,
  getNode,
  layoutEntity,
  type Blueprint,
  type BlueprintEntity,
  type BookPath,
  type EntityLayout
} from '../model'
import {
  canRotate,
  normalizeDirection,
  railGridOffset,
  ROLLING_STOCK_TYPES,
  type EntityPrototypeInfo,
  type PrototypeDb,
  type PrototypeLookup
} from '../prototypes'
import { pasteInto } from './clipboard'
import { CommandRejected, defineCommand } from './command'
import { railGridOrigin } from './grid'
import { sameSpot, type LockedMembers } from './replace'
import { autoConnectPole } from './wires'

export { nextEntityNumber, railGridOrigin } from './grid'

/**
 * Placing entities (docs/spec/05-editing.md § Entity commands, § Place).
 * `placement` is shared by the command and the canvas ghost, so the ghost
 * shows exactly what a click places.
 */

export interface PlacementQuery {
  /** Entity prototype name. */
  name: string
  /** The point under the cursor, in tiles; snapped to the grid. */
  point: Position
  /** 16-way direction; turned into the form the game writes. */
  direction: number
  lookup: PrototypeLookup
}

export interface PlaceArgs extends PlacementQuery {
  /** Book path of the blueprint. */
  path: BookPath
  /**
   * Placements made in one drag share a stroke id and merge into one undo
   * step (05 § Undo history). Omitted for a single click.
   */
  stroke?: number
  /** For the wire connectors of the entity, when it replaces others; without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Members of the blueprint's sub-blueprint instances: kept, never replaced (`lockedMembers`). */
  locked?: LockedMembers
  /**
   * Wire a new electric pole to the poles in reach, as building one in the
   * game does (`autoConnectPole`; needs `db`). The place tool sets it.
   */
  connect?: boolean
}

/** The fields of a new entity, without its `entity_number`. */
export interface Placement {
  name: string
  position: Position
  direction?: number
  orientation?: number
}

/**
 * Where an entity of `name` lands for a cursor at `point`: its centre on the
 * tile grid for its oriented size, rail-grid pieces on their cell of the 2×2
 * rail grid (`railGridOrigin`). Directions the prototype does not have are
 * dropped; rolling stock gets an `orientation` instead.
 */
export function placement(blueprint: Blueprint, query: PlacementQuery): Placement {
  const info = query.lookup(query.name)
  if (info && ROLLING_STOCK_TYPES.has(info.type)) {
    const orientation = (((Math.round(query.direction) % 16) + 16) % 16) / 16
    const { size } = entityFootprint(
      { position: query.point as BlueprintEntity['position'], orientation },
      info
    )
    return { name: query.name, position: snapCenter(query.point, size), orientation }
  }
  const d = canRotate(info) ? normalizeDirection(info?.type, Math.round(query.direction)) : 0
  const direction = d === 0 ? {} : { direction: d }
  const offset = info ? railGridOffset(info.type, d) : undefined
  if (offset) {
    const origin = railGridOrigin(blueprint, query.lookup)
    const snap = (v: number, base: number): number => base + 2 * Math.round((v - base) / 2) + 0
    const position = {
      x: snap(query.point.x, origin.x + offset[0]),
      y: snap(query.point.y, origin.y + offset[1])
    }
    return { name: query.name, position, ...direction }
  }
  const { size } = entityFootprint(
    { position: query.point as BlueprintEntity['position'], ...direction },
    info
  )
  const snapped = snapCenter(query.point, size)
  return { name: query.name, position: { x: snapped.x + 0, y: snapped.y + 0 }, ...direction }
}

/** A placement as an `EntityLayout`, for the ghost and collision checks (index −1). */
export function placementLayout(
  place: Placement,
  info: EntityPrototypeInfo | undefined
): EntityLayout {
  return layoutEntity({ entity_number: 0, ...place } as BlueprintEntity, -1, info)
}

export const placeEntity = defineCommand<PlaceArgs>({
  name: 'placeEntity',
  label: (args) => `Place ${args.name}`,
  mergeKey: (args) => (args.stroke === undefined ? undefined : `place:${args.stroke}`),
  run(draft, args) {
    const blueprint = blueprintOf(draft, args.path)
    const entity = {
      entity_number: 1,
      ...placement(blueprint as Blueprint, args)
    } as BlueprintEntity
    // The same entity already there: nothing to build, as in the game.
    if (((blueprint['entities'] ?? []) as BlueprintEntity[]).some((e) => sameSpot(e, entity)))
      return { warnings: [] }
    const { warnings } = pasteInto(blueprint, {
      clip: { entities: [entity] } as Blueprint,
      offset: { x: 0, y: 0 },
      lookup: args.lookup,
      ...(args.db === undefined ? {} : { db: args.db }),
      ...(args.locked ? { locked: args.locked } : {})
    })
    if (!args.lookup(args.name)) warnings.unshift(`${args.name} is not a known prototype.`)
    if (args.connect && args.db) {
      const placed = ((blueprint['entities'] ?? []) as BlueprintEntity[]).find((e) =>
        sameSpot(e, entity)
      )
      if (placed) autoConnectPole(blueprint, placed.entity_number, args.db, args.lookup)
    }
    return { warnings }
  }
})

function blueprintOf(draft: BlueprintEnvelope, path: BookPath): JsonObject {
  const node = getNode(draft, path)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  return node.payload
}
