import { wireLength, wireReach } from '@core/analysis/validation'
import {
  connectPoles,
  connectWire,
  disconnectWire,
  hasWire,
  pickConnector,
  removeWires
} from '@core/edit'
import type { Position } from '@core/geometry'
import {
  ROOT_PATH,
  type Blueprint,
  type BlueprintLayout,
  type BookPath,
  type EntityLayout,
  type WireColor,
  type WireEnd
} from '@core/model'
import type { PrototypeDb, PrototypeLookup, WireVec } from '@core/prototypes'
import {
  entitiesByNumber,
  poleVariations,
  wireEndpoint,
  type WirePointContext
} from '@core/sprites'
import type { WireDraft } from '../canvas/scene'
import { useDocuments, type CommandResult } from './documents'
import { useTool } from './tool'

/**
 * The wire tool's actions (docs/spec/05-editing.md § Tools, § Wire commands):
 * the wire in hand follows the cursor from the first end; a click on a second
 * entity connects them, or disconnects them when they are already wired.
 */

export interface WireContext {
  blueprint: Blueprint
  layout: BlueprintLayout
  db: PrototypeDb | null
  lookup: PrototypeLookup
}

interface LayoutCache {
  byNumber: Map<number, EntityLayout>
  variations: Map<number, number>
}

const caches = new WeakMap<BlueprintLayout, LayoutCache>()

/** entity_number lookup and pole variations of a layout, computed once per layout. */
function cacheOf(context: WireContext): LayoutCache {
  let cache = caches.get(context.layout)
  if (!cache) {
    const byNumber = entitiesByNumber(context.layout)
    const variations = context.db
      ? poleVariations(context.db, context.layout, byNumber)
      : new Map<number, number>()
    cache = { byNumber, variations }
    caches.set(context.layout, cache)
  }
  return cache
}

function pointCtx(context: WireContext, e: EntityLayout): WirePointContext {
  return { variation: cacheOf(context).variations.get(e.index) ?? 0 }
}

function endPoint(
  context: WireContext,
  e: EntityLayout,
  connector: number,
  color: WireColor
): WireVec {
  return wireEndpoint(context.db, e, connector, color, pointCtx(context, e))
}

/** The end a click on `hit` at `world` means, or null when it has no connector of the colour. */
function endAt(
  context: WireContext,
  hit: EntityLayout,
  color: WireColor,
  world: Position
): WireEnd | null {
  const connector = pickConnector(
    context.db,
    context.lookup,
    hit,
    color,
    world,
    pointCtx(context, hit)
  )
  return connector === null ? null : { entity: hit.entity.entity_number, connector }
}

/** Whether a wire from `from` to `to` (or to the cursor) is longer than the reach; false without game data. */
function tooLong(
  context: WireContext,
  from: EntityLayout,
  to: EntityLayout | null,
  cursor: Position
): boolean {
  const { db } = context
  if (!db) return false
  const ra = wireReach(db, from)
  if (ra === undefined) return false
  if (!to)
    return Math.hypot(cursor.x - from.entity.position.x, cursor.y - from.entity.position.y) > ra
  if (to === from) return false
  const rb = wireReach(db, to)
  return rb !== undefined && wireLength(db, from, to) > Math.min(ra, rb) + 1e-6
}

/**
 * What the canvas shows for the cursor: the wire in hand from its first end
 * to the hovered connector (or the cursor), and the entity it would attach to.
 */
export function wireDraft(
  context: WireContext,
  world: Position,
  hit: EntityLayout | undefined
): WireDraft | null {
  const tool = useTool.getState().wire
  if (!tool) return null
  const { color } = tool
  const target = hit ? endAt(context, hit, color, world) : null
  const targetEntity = target && hit ? hit : null
  const from = tool.from ? cacheOf(context).byNumber.get(tool.from.entity) : undefined
  const to = hit && target ? endPoint(context, hit, target.connector, color) : null
  const start = from && tool.from ? endPoint(context, from, tool.from.connector, color) : null
  return {
    color,
    from: start,
    to: to ?? [world.x, world.y],
    target: targetEntity?.index ?? null,
    tooLong: from ? tooLong(context, from, targetEntity, world) : false,
    state: draftState(tool.from, target, color)
  }
}

const endText = (end: WireEnd | null): string => (end ? `${end.entity}/${end.connector}` : '-')

/** For tests (`data-wire-draft`): "red 3/1>7/1" (from > target, - for none). */
function draftState(from: WireEnd | null, target: WireEnd | null, color: WireColor): string {
  return `${color} ${endText(from)}>${endText(target)}`
}

/** The shown document's item, or null when none is open. */
function activePath(): BookPath | null {
  const { documents, activeId } = useDocuments.getState()
  return documents.some((d) => d.id === activeId) ? ROOT_PATH : null
}

const OK: CommandResult = { ok: true, warnings: [] }

/**
 * A click with the wire tool. On empty space it drops the wire's first end.
 * The first click on an entity picks the end; the next one connects the two
 * (or disconnects them when already wired) and keeps the wire in hand from
 * the second end, as the game does. Clicking the first end again drops it.
 * Shift+click removes the entity's wires of the colour.
 */
export function wireClick(
  context: WireContext,
  world: Position,
  hit: EntityLayout | undefined,
  shift: boolean
): CommandResult {
  const tool = useTool.getState()
  const wire = tool.wire
  const path = activePath()
  if (!wire || !path) return OK
  if (!hit) {
    tool.setWireFrom(null)
    return OK
  }
  const run = useDocuments.getState().runCommand
  const { color } = wire
  if (shift) {
    tool.setWireFrom(null)
    return run(removeWires, { path, entities: [hit.entity.entity_number], color })
  }
  const end = endAt(context, hit, color, world)
  if (!end) return { ok: false, message: `${hit.entity.name} takes no ${color} wire.` }
  const from = wire.from
  if (!from || !cacheOf(context).byNumber.has(from.entity)) {
    tool.setWireFrom(end)
    return OK
  }
  if (from.entity === end.entity && from.connector === end.connector) {
    tool.setWireFrom(null)
    return OK
  }
  const result = hasWire(context.blueprint, from, end)
    ? run(disconnectWire, { path, a: from, b: end })
    : run(connectWire, { path, a: from, b: end, db: context.db, lookup: context.lookup })
  if (result.ok) tool.setWireFrom(end)
  return result
}

/** Connects the selected electric poles (toolbar). */
export function connectSelectedPoles(
  db: PrototypeDb | null,
  lookup: PrototypeLookup
): CommandResult {
  const { selection } = useDocuments.getState()
  const path = activePath()
  if (!path || selection.length === 0) return OK
  return useDocuments.getState().runCommand(connectPoles, { path, indexes: selection, db, lookup })
}
