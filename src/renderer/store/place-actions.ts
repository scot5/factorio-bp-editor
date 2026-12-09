import { ROOT_PATH } from '@core/model'
import { collisionsWith } from '@core/analysis/collision'
import { placeEntity, placement, placementLayout, sameSpot, type LockedMembers } from '@core/edit'
import type { Position } from '@core/geometry'
import type { Blueprint, BlueprintEntity, BlueprintLayout, EntityLayout } from '@core/model'
import { ROLLING_STOCK_TYPES, type PrototypeDb, type PrototypeLookup } from '@core/prototypes'
import type { Ghost, GhostOverlap, SpriteSource } from '../canvas/scene'
import { useAssets } from './assets'
import { useDocuments, type CommandResult } from './documents'
import { lockedIn } from './subbp'
import { useTool } from './tool'

/**
 * The place tool's actions (docs/spec/05-editing.md § Place): the ghost for a
 * cursor position, placing it through `placeEntity`, and the pipette.
 */

export interface GhostContext {
  blueprint: Blueprint
  layout: BlueprintLayout
  lookup: PrototypeLookup
  spriteSource: SpriteSource | null
  icon: (name: string) => string | null
  /** The blueprint's sub-blueprint members (`lockedIn`), which a click keeps. */
  locked: LockedMembers
}

/** What a click at `world` would place, and whether it overlaps an entity. */
export function ghostAt(
  context: GhostContext,
  entity: string,
  direction: number,
  world: Position
): Ghost {
  const { blueprint, layout, lookup } = context
  const place = placement(blueprint, { name: entity, point: world, direction, lookup })
  const ghost = placementLayout(place, lookup(entity))
  // The same entity already there: a click changes nothing (`placeEntity`).
  const same = layout.entities.some((e) => sameSpot(e.entity, ghost.entity))
  return {
    layout: ghost,
    layers: context.spriteSource?.entity(ghost) ?? null,
    icon: context.icon(entity),
    overlap: same
      ? 'none'
      : overlapOf(collisionsWith(ghost, layout.entities, lookup), context.locked)
  }
}

/** What the ghost lands on: a sub-blueprint member keeps its place (05 § Replacing). */
function overlapOf(hits: readonly EntityLayout[], locked: LockedMembers): GhostOverlap {
  if (!hits.length) return 'none'
  return hits.some((h) => locked.has(h.entity.entity_number)) ? 'kept' : 'replaces'
}

/** Places the ghost's entity in the active blueprint (one undo step per drag `stroke`). */
export function placeGhost(ghost: Ghost, stroke: number | undefined): CommandResult {
  const { documents, activeId } = useDocuments.getState()
  const doc = documents.find((d) => d.id === activeId)
  if (!doc) return { ok: true, warnings: [] }
  const { entity } = ghost.layout
  return useDocuments.getState().runCommand(placeEntity, {
    path: ROOT_PATH,
    name: entity.name,
    point: entity.position,
    direction: useTool.getState().direction,
    lookup: useAssets.getState().lookup,
    db: useAssets.getState().db,
    locked: lockedIn(doc, ROOT_PATH),
    connect: true,
    ...(stroke === undefined ? {} : { stroke })
  })
}

/**
 * Pipette (Q): the hovered entity's type and direction go into the place tool;
 * with nothing hovered, the tool goes back to select (as in the game).
 */
export function pipette(entity: BlueprintEntity | undefined): void {
  const tool = useTool.getState()
  if (!entity) {
    tool.setPlace(null)
    return
  }
  const { db, lookup } = useAssets.getState()
  const rolling = ROLLING_STOCK_TYPES.has(lookup(entity.name)?.type ?? '')
  const direction =
    rolling && typeof entity.orientation === 'number'
      ? Math.round(entity.orientation * 16) % 16
      : (entity.direction ?? 0)
  tool.setPlace({ item: placingItem(db, entity.name), entity: entity.name }, direction)
}

/** The item that places an entity (the first in item order), or the entity's own name. */
export function placingItem(db: PrototypeDb | null, entity: string): string {
  if (!db) return entity
  let best: { name: string; order: string } | undefined
  for (const [name, item] of Object.entries(db.items)) {
    if (item.placeResult !== entity) continue
    const order = item.order ?? ''
    if (!best || order < best.order || (order === best.order && name < best.name))
      best = { name, order }
  }
  return best?.name ?? entity
}
