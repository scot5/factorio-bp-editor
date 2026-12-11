import { produce } from 'immer'
import { collisionsWith } from '../analysis/collision'
import type { BlueprintEnvelope, JsonObject, JsonValue } from '../codec'
import {
  boxCenter,
  mirrorPosition,
  rotatePosition,
  SpatialIndex,
  unionBoxes,
  type Box,
  type Position
} from '../geometry'
import {
  entityFootprint,
  layoutBlueprint,
  rootNode,
  layoutEntity,
  type Blueprint,
  type BlueprintEntity,
  type BlueprintLayout,
  type BlueprintTile,
  type EntityLayout
} from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { CommandRejected, defineCommand } from './command'
import {
  deleteEntities,
  mirrorEntities,
  mirrorPivot,
  rotateEntities,
  removeReferences,
  rotationPivot,
  selectionOnRailGrid,
  type EntitiesArgs,
  type MirrorAxis,
  type Turn
} from './entities'
import { nextEntityNumber, railGridOrigin } from './grid'
import {
  connectorTest,
  incomingWires,
  planReplacement,
  replaceWarnings,
  rewireReplaced,
  type EndEntity,
  type LockedMembers
} from './replace'
import { BLUEPRINT_ORDER, insertKey, wireTuple } from './wires'

/**
 * Copy, cut and paste (docs/spec/05-editing.md § Copy and paste). The
 * clipboard holds a sub-blueprint: the copied entities numbered 1..n, the
 * wires, schedules and stock connections among them, positions moved by whole
 * tiles (2 with rails) so the selection sits around the origin.
 */

/**
 * Copies of the selected entities (in blueprint order) as a new blueprint.
 * `tiles` (11 § Outside the instances) are copied too, moved with the
 * entities; the move is still worked out from the entities alone.
 */
export function copySelection(
  blueprint: Blueprint,
  indexes: readonly number[],
  lookup: PrototypeLookup,
  tiles: readonly BlueprintTile[] = []
): Blueprint {
  const entities = blueprint.entities ?? []
  const picked = [...new Set(indexes)].sort((a, b) => a - b).map((i) => entities[i])
  if (picked.includes(undefined)) throw new Error('A selected entity does not exist.')
  const list = picked as BlueprintEntity[]
  const box = unionBoxes(list.map((e) => entityFootprint(e, lookup(e.name)).box))
  const step = selectionOnRailGrid(list, lookup) ? 2 : 1
  const centre = box ? boxCenter(box) : { x: 0, y: 0 }
  const shift = {
    x: -Math.round(centre.x / step) * step + 0,
    y: -Math.round(centre.y / step) * step + 0
  }
  const numbers = new Map<number, number>()
  list.forEach((e, i) => numbers.set(e.entity_number, i + 1))
  const clip: JsonObject = {}
  clip['entities'] = list.map((e) =>
    copyEntity(e, numbers.get(e.entity_number)!, shift)
  ) as unknown as JsonValue
  const extra = remapReferences(blueprint, numbers)
  for (const [key, value] of Object.entries(extra)) clip[key] = value
  if (tiles.length)
    clip['tiles'] = tiles.map((t) => {
      const copy = clone(t) as JsonObject & { position: Position }
      copy.position = { x: t.position.x + shift.x, y: t.position.y + shift.y }
      return copy
    }) as unknown as JsonValue
  clip['item'] = 'blueprint'
  if (typeof blueprint.version === 'number') clip['version'] = blueprint.version
  return clip as Blueprint
}

/** A copy of an entity with a new number and a shifted position; key order is kept. */
function copyEntity(entity: BlueprintEntity, number: number, shift: Position): JsonObject {
  const copy = clone(entity) as JsonObject & { position: Position }
  copy['entity_number'] = number
  copy.position = { ...copy.position, x: copy.position.x + shift.x, y: copy.position.y + shift.y }
  return copy
}

/**
 * The wires, schedules and stock connections of `blueprint` among the
 * entities in `numbers` (old → new `entity_number`), renumbered. References to
 * other entities are dropped; a schedule without a locomotive left is dropped.
 */
export function remapReferences(
  blueprint: Blueprint,
  numbers: ReadonlyMap<number, number>
): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {}
  const map = (n: unknown): number | undefined =>
    typeof n === 'number' ? numbers.get(n) : undefined
  const schedules = (blueprint['schedules'] as unknown[] | undefined)?.flatMap((s) => {
    if (!isObject(s) || !Array.isArray(s['locomotives'])) return []
    const locomotives = s['locomotives'].map(map).filter((n) => n !== undefined)
    return locomotives.length ? [{ ...clone(s), locomotives }] : []
  })
  if (schedules?.length) out['schedules'] = schedules as JsonValue
  const stock = (blueprint['stock_connections'] as unknown[] | undefined)?.flatMap((c) => {
    if (!isObject(c) || map(c['stock']) === undefined) return []
    const copy = clone(c) as JsonObject
    copy['stock'] = map(c['stock'])!
    for (const end of ['front', 'back'] as const) {
      if (!(end in copy)) continue
      const n = map(c[end])
      if (n === undefined) delete copy[end]
      else copy[end] = n
    }
    return [copy]
  })
  if (stock?.length) out['stock_connections'] = stock as JsonValue
  const wires = (blueprint.wires ?? []).flatMap((w) => {
    const a = map(w[0])
    const b = map(w[2])
    if (a === undefined || b === undefined) return []
    return [wireTuple({ entity: a, connector: w[1] }, { entity: b, connector: w[3] })]
  })
  if (wires.length) out['wires'] = wires
  return out
}

// ---------------------------------------------------------------------------
// Turning and flipping the clipboard while it is in hand

/**
 * The clipboard turned a quarter, with the rules of `rotateEntities`. Tiles
 * turn around the same point.
 */
export function rotateClip(clip: Blueprint, turn: Turn, lookup: PrototypeLookup): Blueprint {
  return transformClip(clip, lookup, (box, rail) => {
    const pivot = rotationPivot(box, turn, rail)
    return [
      (draft, indexes) => rotateEntities.run(draft, { indexes, lookup, turn }),
      (p) => rotatePosition(p, pivot, turn === 'cw' ? 1 : -1)
    ]
  })
}

/** The clipboard mirrored, with the rules of `mirrorEntities`. */
export function mirrorClip(clip: Blueprint, axis: MirrorAxis, lookup: PrototypeLookup): Blueprint {
  return transformClip(clip, lookup, (box, rail) => {
    const pivot = mirrorPivot(box, rail)
    return [
      (draft, indexes) => mirrorEntities.run(draft, { indexes, lookup, axis }),
      (p) => mirrorPosition(p, pivot, axis)
    ]
  })
}

type EntityTransform = (draft: BlueprintEnvelope, indexes: number[]) => unknown
type PointTransform = (p: Position) => Position

function transformClip(
  clip: Blueprint,
  lookup: PrototypeLookup,
  make: (box: Box, railGrid: boolean) => [EntityTransform, PointTransform]
): Blueprint {
  const entities = clip.entities ?? []
  const tiles = clip.tiles ?? []
  const box =
    unionBoxes(entities.map((e) => entityFootprint(e, lookup(e.name)).box)) ??
    unionBoxes(tiles.map(tileBox))
  if (!box) return clip
  const [onEntities, onPoint] = make(box, selectionOnRailGrid(entities, lookup))
  const envelope = produce({ blueprint: clip } as unknown as BlueprintEnvelope, (draft) => {
    if (entities.length)
      onEntities(
        draft,
        entities.map((_, i) => i)
      )
    const payload = (draft as unknown as { blueprint: Blueprint }).blueprint
    for (const tile of payload.tiles ?? []) {
      const c = onPoint({ x: tile.position.x + 0.5, y: tile.position.y + 0.5 })
      tile.position.x = c.x - 0.5 + 0
      tile.position.y = c.y - 0.5 + 0
    }
  })
  return (envelope as unknown as { blueprint: Blueprint }).blueprint
}

function tileBox(t: BlueprintTile): Box {
  const { x, y } = t.position
  return { left: x, top: y, right: x + 1, bottom: y + 1 }
}

// ---------------------------------------------------------------------------
// Pasting

/** What the paste ghost needs of a clipboard, computed once per clipboard. */
export interface ClipInfo {
  clip: Blueprint
  /** The point that follows the cursor: the centre of the clipboard's footprint. */
  centre: Position
  /** Rails in the clipboard: it moves in steps of 2, onto the target's rail grid. */
  railGrid: boolean
  /** The clipboard's own rail grid origin (each coordinate 0 or 1). */
  railOrigin: Position
  /** The clipboard laid out where its entities are in the clipboard. */
  layout: BlueprintLayout
  /**
   * Whole tiles between copies when a paste is dragged along a line
   * (`pasteLine`): the footprint's size, rounded up (to even with rails).
   */
  step: Position
}

export function clipInfo(clip: Blueprint, lookup: PrototypeLookup): ClipInfo {
  const layout = layoutBlueprint(clip, lookup)
  const box =
    unionBoxes(layout.entities.map((e) => e.box)) ?? unionBoxes((clip.tiles ?? []).map(tileBox))
  const railGrid = selectionOnRailGrid(clip.entities ?? [], lookup)
  const span = (low: number, high: number): number => {
    const tiles = Math.max(Math.ceil(high - 1e-9) - Math.floor(low + 1e-9), 1)
    return railGrid ? tiles + (tiles % 2) : tiles
  }
  return {
    clip,
    centre: box ? boxCenter(box) : { x: 0, y: 0 },
    railGrid,
    railOrigin: railGridOrigin(clip, lookup),
    layout,
    step: box ? { x: span(box.left, box.right), y: span(box.top, box.bottom) } : { x: 1, y: 1 }
  }
}

/**
 * Dragging a paste lays copies along a line, as in the game: the offsets from
 * the press (`start`, not included) towards the cursor's offset `at`, spaced
 * by `step` along whichever axis the drag went further on (in copies).
 */
export function pasteLine(start: Position, at: Position, step: Position): Position[] {
  const kx = Math.round((at.x - start.x) / step.x)
  const ky = Math.round((at.y - start.y) / step.y)
  const alongX = Math.abs(kx) >= Math.abs(ky)
  const k = alongX ? kx : ky
  const out: Position[] = []
  for (let i = 1; i <= Math.abs(k); i++) {
    const d = Math.sign(k) * i
    out.push(
      alongX ? { x: start.x + d * step.x, y: start.y } : { x: start.x, y: start.y + d * step.y }
    )
  }
  return out
}

/**
 * The whole-tile offset that puts the clipboard's centre at the cursor. With
 * rails it lands the clipboard's rail grid on the target blueprint's.
 */
export function pasteOffset(
  target: Blueprint,
  info: ClipInfo,
  point: Position,
  lookup: PrototypeLookup
): Position {
  const raw = { x: point.x - info.centre.x, y: point.y - info.centre.y }
  if (!info.railGrid) return { x: Math.round(raw.x) + 0, y: Math.round(raw.y) + 0 }
  const origin = railGridOrigin(target, lookup)
  const mod2 = (v: number): number => ((v % 2) + 2) % 2
  const snap = (v: number, base: number): number => base + 2 * Math.round((v - base) / 2) + 0
  return {
    x: snap(raw.x, mod2(origin.x - info.railOrigin.x)),
    y: snap(raw.y, mod2(origin.y - info.railOrigin.y))
  }
}

/** A clipboard entity moved by `offset` (for the ghost and the overlap check). */
export function shiftedLayout(e: EntityLayout, offset: Position): EntityLayout {
  const { x, y } = e.entity.position
  return {
    ...e,
    entity: { ...e.entity, position: { ...e.entity.position, x: x + offset.x, y: y + offset.y } },
    box: {
      left: e.box.left + offset.x,
      top: e.box.top + offset.y,
      right: e.box.right + offset.x,
      bottom: e.box.bottom + offset.y
    }
  }
}

/** A spatial index of a blueprint's entities, for overlap checks of many entities at once. */
export function entityIndex(entities: readonly EntityLayout[]): SpatialIndex<EntityLayout> {
  const index = new SpatialIndex<EntityLayout>()
  for (const e of entities) index.insert(e.box, e)
  return index
}

/** The clipboard entities a paste at an offset would land on something with (05 § Replacing). */
export interface PasteCollisions {
  /** Indexes of those that replace what they land on. */
  replaces: number[]
  /** Indexes of those that land on a sub-blueprint member: they are left out. */
  kept: number[]
}

/** Which clipboard entities would overlap an entity of the target at `offset`, and how. */
export function pasteCollisions(
  info: ClipInfo,
  offset: Position,
  index: SpatialIndex<EntityLayout>,
  lookup: PrototypeLookup,
  locked: LockedMembers = new Map()
): PasteCollisions {
  const out: PasteCollisions = { replaces: [], kept: [] }
  info.layout.entities.forEach((e, i) => {
    const moved = shiftedLayout(e, offset)
    const hits = collisionsWith(moved, index.query(moved.box), lookup)
    if (!hits.length) return
    if (hits.some((h) => locked.has(h.entity.entity_number))) out.kept.push(i)
    else out.replaces.push(i)
  })
  return out
}

export interface PasteArgs {
  /** The clipboard, a blueprint (`copySelection`, or a pasted string). */
  clip: Blueprint
  /** Whole tiles added to every clipboard position (`pasteOffset`). */
  offset: Position
  lookup: PrototypeLookup
  /** For the wire connectors of entities that replace others; without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Members of the blueprint's sub-blueprint instances: kept, never replaced (`lockedMembers`). */
  locked?: LockedMembers
  /** Pastes made in one drag share a stroke id and merge into one undo step. */
  stroke?: number
}

const count = (n: number): string => (n === 1 ? '1 entity' : `${n} entities`)

/**
 * Pastes the clipboard's entities after the blueprint's, numbered on from its
 * largest `entity_number`, with the wires, schedules and stock connections
 * among them. They replace the entities they land on (§ Replacing). Tiles
 * replace the tile at their position.
 */
export const pasteEntities = defineCommand<PasteArgs>({
  name: 'pasteEntities',
  label: (args) => {
    const n = args.clip.entities?.length ?? 0
    return n ? `Paste ${count(n)}` : 'Paste tiles'
  },
  mergeKey: (args) => (args.stroke === undefined ? undefined : `paste:${args.stroke}`),
  run(draft, args) {
    const { offset, clip } = args
    if (!Number.isInteger(offset.x) || !Number.isInteger(offset.y))
      throw new CommandRejected('Pasting moves by whole tiles.')
    if (!clip.entities?.length && !clip.tiles?.length)
      throw new CommandRejected('Nothing to paste.')
    const node = rootNode(draft)
    if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
    const { warnings } = pasteInto(node.payload, args)
    return { warnings: [...warnings, ...unknownWarnings(clip, args.lookup)] }
  }
})

export interface PasteOutcome {
  /** Clipboard `entity_number` → parent `entity_number`: a new one, or that of the member kept in its place. */
  numbers: Map<number, number>
  /** Clipboard `entity_number`s left out for a sub-blueprint member already there. */
  kept: Set<number>
  warnings: string[]
}

/** The paste itself, shared with placing a sub-blueprint (11 § Materialising). */
export function pasteInto(blueprint: JsonObject, args: Omit<PasteArgs, 'path'>): PasteOutcome {
  const { clip, offset, lookup } = args
  const locked = args.locked ?? new Map<number, never>()
  const clipEntities = clip.entities ?? []
  const entities = (blueprint['entities'] ?? []) as BlueprintEntity[]
  const incoming = clipEntities.map((e, i) =>
    layoutEntity(copyEntity(e, e.entity_number, offset) as BlueprintEntity, i, lookup(e.name))
  )
  const parent = layoutBlueprint(blueprint as Blueprint, lookup).entities
  const plan = planReplacement(parent, incoming, lookup, locked)

  const names = new Map(entities.map((e) => [e.entity_number, e.name]))
  let next = nextEntityNumber(entities)
  const numbers = new Map<number, number>()
  const keptEnds = new Map<number, EndEntity & { instance: string }>()
  clipEntities.forEach((e, i) => {
    const member = plan.kept.get(i)
    if (member === undefined) {
      numbers.set(e.entity_number, next++)
      return
    }
    numbers.set(e.entity_number, member)
    keptEnds.set(e.entity_number, {
      entity: member,
      name: names.get(member) ?? '',
      instance: locked.get(member)?.id ?? ''
    })
  })

  const has = connectorTest(args)
  const successor = (n: number): EndEntity => {
    const e = clipEntities[plan.successors.get(n)!]!
    return { entity: numbers.get(e.entity_number)!, name: e.name }
  }
  const dropped = rewireReplaced(blueprint, plan, successor, has)
  const added = clipEntities
    .filter((e) => !keptEnds.has(e.entity_number))
    .map((e) => copyEntity(e, numbers.get(e.entity_number)!, offset))
  if (plan.removed.size) {
    const left = entities.filter((e) => !plan.removed.has(e.entity_number))
    if (left.length || added.length) blueprint['entities'] = left as unknown as JsonValue
    else delete blueprint['entities']
    removeReferences(blueprint, plan.removed)
  }
  if (added.length) appendList(blueprint, 'entities', added)

  const placed = new Map([...numbers].filter(([n]) => !keptEnds.has(n)))
  for (const [key, value] of Object.entries(remapReferences(clip, placed)))
    if (key !== 'wires') appendList(blueprint, key, value as JsonValue[])
  const existing = blueprint['wires']
  const wires = incomingWires(clip, numbers, keptEnds, Array.isArray(existing) ? existing : [], has)
  if (wires.wires.length) appendList(blueprint, 'wires', wires.wires)
  if (clip.tiles?.length) pasteTiles(blueprint, clip.tiles, offset)

  const warnings = replaceWarnings(
    [...plan.kept.values()].map((n) => locked.get(n) ?? { title: '' }),
    dropped + wires.dropped
  )
  return { numbers, kept: new Set(keptEnds.keys()), warnings }
}

/** The warning for clipboard entities of prototypes the game data does not have. */
export function unknownWarnings(clip: Blueprint, lookup: PrototypeLookup): string[] {
  const unknown = new Set((clip.entities ?? []).filter((e) => !lookup(e.name)).map((e) => e.name))
  if (!unknown.size) return []
  const names = [...unknown].slice(0, 3).join(', ')
  return [`Unknown prototypes: ${names}${unknown.size > 3 ? ', …' : ''}.`]
}

/** Appends to a list of the blueprint, creating it where the game puts it. */
export function appendList(blueprint: JsonObject, key: string, items: readonly JsonValue[]): void {
  const list = blueprint[key]
  if (Array.isArray(list)) list.push(...items)
  else insertKey(blueprint, key, [...items], BLUEPRINT_ORDER)
}

export function pasteTiles(
  blueprint: JsonObject,
  tiles: readonly BlueprintTile[],
  offset: Position
): void {
  const existing = blueprint['tiles']
  const list = (Array.isArray(existing) ? existing : []) as BlueprintTile[]
  const at = new Map(list.map((t, i) => [`${t.position.x},${t.position.y}`, i]))
  const added: JsonValue[] = []
  for (const tile of tiles) {
    const copy = clone(tile) as BlueprintTile
    copy.position = {
      ...copy.position,
      x: copy.position.x + offset.x,
      y: copy.position.y + offset.y
    }
    const i = at.get(`${copy.position.x},${copy.position.y}`)
    if (i === undefined) added.push(copy as unknown as JsonValue)
    else if (list[i]!.name !== copy.name) list[i]!.name = copy.name
  }
  if (added.length) appendList(blueprint, 'tiles', added)
}

/** Cut: the delete half (the copy goes to the clipboard first), labelled as a cut. */
export const cutEntities = defineCommand<EntitiesArgs>({
  name: 'cutEntities',
  label: (args) => `Cut ${count(new Set(args.indexes).size)}`,
  run: (draft, args) => deleteEntities.run(draft, args)
})

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
