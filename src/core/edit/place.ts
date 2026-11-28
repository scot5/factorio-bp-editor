import { collisionsWith } from '../analysis/collision'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { snapCenter, type Position } from '../geometry'
import {
  entityFootprint,
  getNode,
  layoutBlueprint,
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
  type PrototypeLookup
} from '../prototypes'
import { CommandRejected, defineCommand } from './command'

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

/**
 * The rail grid origin of a blueprint, each coordinate 0 or 1: taken from the
 * first rail-grid piece with a known offset, else from `position-relative-to-grid`
 * (absolute snapping), with rails on odd world coordinates.
 */
export function railGridOrigin(blueprint: Blueprint, lookup: PrototypeLookup): Position {
  const mod2 = (v: number): number => ((v % 2) + 2) % 2
  for (const e of blueprint.entities ?? []) {
    const info = lookup(e.name)
    const offset = info ? railGridOffset(info.type, e.direction ?? 0) : undefined
    if (offset && Number.isInteger(e.position.x) && Number.isInteger(e.position.y))
      return { x: mod2(e.position.x - offset[0]), y: mod2(e.position.y - offset[1]) }
  }
  const relative = blueprint['position-relative-to-grid']
  return { x: mod2(1 + (relative?.x ?? 0)), y: mod2(1 + (relative?.y ?? 0)) }
}

/** The next free `entity_number`: one more than the largest in use. */
export function nextEntityNumber(entities: readonly BlueprintEntity[]): number {
  let max = 0
  for (const e of entities)
    if (typeof e.entity_number === 'number') max = Math.max(max, e.entity_number)
  return max + 1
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
    const place = placement(blueprint as Blueprint, args)
    const info = args.lookup(args.name)
    const others = layoutBlueprint(blueprint as Blueprint, args.lookup).entities
    const hits = collisionsWith(placementLayout(place, info), others, args.lookup)
    const entities = (blueprint['entities'] ?? []) as BlueprintEntity[]
    const entity = { entity_number: nextEntityNumber(entities), ...place } as BlueprintEntity
    if (Array.isArray(blueprint['entities'])) entities.push(entity)
    else blueprint['entities'] = [entity] as unknown as JsonObject[keyof JsonObject]
    const warnings: string[] = []
    if (!info) warnings.push(`${args.name} is not a known prototype.`)
    if (hits.length) {
      const names = [...new Set(hits.map((h) => h.entity.name))]
      warnings.push(
        `${args.name} overlaps ${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}.`
      )
    }
    return { warnings }
  }
})

function blueprintOf(draft: BlueprintEnvelope, path: BookPath): JsonObject {
  const node = getNode(draft, path)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  return node.payload
}
