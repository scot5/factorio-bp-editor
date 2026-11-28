import { boxesOverlap, isCardinal, type Box, type Direction } from '../geometry'
import type { EntityLayout } from '../model/layout'
import { ROLLING_STOCK_TYPES, type EntityPrototypeInfo } from '../prototypes'

/**
 * Collision between entities, shared by the `overlap` validation (06 § 6) and
 * the place tool (05 § Entity commands), so a ghost turns red exactly when the
 * placed entity would be reported as overlapping.
 */

export interface Collider {
  e: EntityLayout
  box: Box
  /** Null without game data: collides with everything. */
  layers: readonly string[] | null
  notSelf: boolean
}

/**
 * Entities left out of the overlap check: rail pieces and signals (the game
 * lets rails cross and overlap, and their real collision shapes are not boxes),
 * rolling stock (placed on rails by orientation) and anything not facing a
 * cardinal direction (its box is rotated).
 */
export function skipsOverlap(e: EntityLayout, type: string | undefined): boolean {
  if (type === undefined) return true
  if (e.category === 'rail' && type !== 'train-stop') return true
  return ROLLING_STOCK_TYPES.has(type) || !isCardinal(e.direction)
}

/** A collision box placed at the entity, rotated to its cardinal direction, shrunk against float noise. */
export function collisionBoxAt(
  box: NonNullable<EntityPrototypeInfo['collisionBox']>,
  position: { x: number; y: number },
  direction: Direction
): Box {
  let [[l, t], [r, b]] = box
  for (let turn = 0; turn < direction / 4; turn++) [l, t, r, b] = [-b, l, -t, r]
  const eps = 1e-4
  return {
    left: position.x + l + eps,
    top: position.y + t + eps,
    right: position.x + r - eps,
    bottom: position.y + b - eps
  }
}

/**
 * The collider of an entity. With game data (`gameData`), `info` is its
 * prototype; without, the footprint shrunk by a tenth of a tile collides with
 * everything.
 */
export function colliderOf(
  e: EntityLayout,
  info: EntityPrototypeInfo | undefined,
  gameData: boolean
): Collider {
  const shrink = 0.1
  const proto = gameData ? info : undefined
  const box = proto?.collisionBox
    ? collisionBoxAt(proto.collisionBox, e.entity.position, e.direction)
    : {
        left: e.box.left + shrink,
        top: e.box.top + shrink,
        right: e.box.right - shrink,
        bottom: e.box.bottom - shrink
      }
  return {
    e,
    box,
    layers: proto ? (proto.collisionLayers ?? ['object']) : null,
    notSelf: proto?.notCollidingWithItself === true
  }
}

export function collides(a: Collider, b: Collider): boolean {
  if (a.notSelf && a.e.entity.name === b.e.entity.name) return false
  if (a.layers === null || b.layers === null) return true
  return a.layers.some((l) => b.layers!.includes(l))
}

/**
 * The entities among `near` that `candidate` would collide with (none when the
 * candidate itself is left out of the check, like rails). The prototype info
 * decides about game data: an entry with collision fields is a DB prototype.
 */
export function collisionsWith(
  candidate: EntityLayout,
  near: readonly EntityLayout[],
  lookup: (name: string) => EntityPrototypeInfo | undefined
): EntityLayout[] {
  const colliderFor = (e: EntityLayout, info: EntityPrototypeInfo | undefined): Collider =>
    colliderOf(e, info, info?.collisionBox !== undefined || info?.collisionLayers !== undefined)
  const info = lookup(candidate.entity.name)
  if (skipsOverlap(candidate, info?.type)) return []
  const a = colliderFor(candidate, info)
  return near.filter((e) => {
    if (e === candidate || !boxesOverlap(e.box, candidate.box)) return false
    const other = lookup(e.entity.name)
    if (skipsOverlap(e, other?.type)) return false
    const b = colliderFor(e, other)
    return boxesOverlap(a.box, b.box) && collides(a, b)
  })
}
