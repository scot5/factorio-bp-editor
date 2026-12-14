import { type BlueprintEnvelope, type JsonObject, type JsonValue } from '../codec'
import { mirrorClip, pasteInto, rotateClip, unknownWarnings } from '../edit/clipboard'
import { CommandRejected } from '../edit/command'
import { selectionOnRailGrid } from '../edit/entities'
import { railGridOrigin } from '../edit/grid'
import { copy } from '../edit/properties'
import type { LockedMembers } from '../edit/replace'
import { BLUEPRINT_ORDER, insertKey } from '../edit/wires'
import { mirrorPosition, rotatePosition, type Position } from '../geometry'
import { rootNode, type Blueprint } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import type { Materialised } from './materialise'
import { entryKey, mergeEntries, type MergedEntries } from './parameters'
import type { Instance, Member, Placement } from './types'

/**
 * Placing a materialised source in a parent (docs/spec/11-sub-blueprints.md
 * § Materialising): mirrored and turned with the paste rules, moved by the
 * placement's offset, numbered on from the parent's largest entity number.
 * Its placeholders keep their names, so they are the parent's (§ Parameters).
 */

const ORIGIN: Position = { x: 0, y: 0 }

/** Where a source point goes under a placement's mirror and turns (no offset). */
export function orientPoint(p: Position, placement: Pick<Placement, 'turns' | 'mirror'>): Position {
  const mirrored = placement.mirror ? mirrorPosition(p, ORIGIN, 'horizontal') : p
  const turned = rotatePosition(mirrored, ORIGIN, placement.turns)
  return { x: turned.x + 0, y: turned.y + 0 }
}

/**
 * A source mirrored and turned around its origin, with the rules of
 * `mirrorClip` and `rotateClip` (directions, rail pieces). Those turn around
 * the clip's centre, so the result is moved back by the whole tiles between
 * the two, and a placement means the same for any source.
 */
export function orient(
  clip: Blueprint,
  placement: Pick<Placement, 'turns' | 'mirror'>,
  lookup: PrototypeLookup
): Blueprint {
  let out = clip
  if (placement.mirror) out = mirrorClip(out, 'horizontal', lookup)
  for (let i = 0; i < placement.turns; i++) out = rotateClip(out, 'cw', lookup)
  if (out === clip) return clip
  const shift = commonShift(clip, out, placement)
  if (shift.x === 0 && shift.y === 0) return out
  const moved = copy(out as unknown as JsonObject) as unknown as Blueprint
  for (const e of moved.entities ?? []) {
    e.position.x -= shift.x
    e.position.y -= shift.y
  }
  for (const t of moved.tiles ?? []) {
    t.position.x -= shift.x
    t.position.y -= shift.y
  }
  return moved
}

/**
 * How far the clip transforms moved things beyond turning around the origin:
 * the most common difference over the entities (or tile centres).
 */
function commonShift(
  before: Blueprint,
  after: Blueprint,
  placement: Pick<Placement, 'turns' | 'mirror'>
): Position {
  const pairs: [Position, Position][] = []
  const entities = after.entities ?? []
  ;(before.entities ?? []).forEach((e, i) => {
    const moved = entities[i]
    if (moved) pairs.push([e.position, moved.position])
  })
  if (!pairs.length) {
    const tiles = after.tiles ?? []
    ;(before.tiles ?? []).forEach((t, i) => {
      const moved = tiles[i]
      const centre = (p: Position): Position => ({ x: p.x + 0.5, y: p.y + 0.5 })
      if (moved) pairs.push([centre(t.position), centre(moved.position)])
    })
  }
  const counts = new Map<string, { shift: Position; n: number }>()
  let best: { shift: Position; n: number } = { shift: ORIGIN, n: 0 }
  for (const [from, to] of pairs) {
    const expected = orientPoint(from, placement)
    const shift = { x: to.x - expected.x + 0, y: to.y - expected.y + 0 }
    const key = `${shift.x},${shift.y}`
    const entry = counts.get(key) ?? { shift, n: 0 }
    entry.n++
    counts.set(key, entry)
    if (entry.n > best.n) best = entry
  }
  return best.shift
}

export interface PlaceArgs {
  materialised: Materialised
  placement: Placement
  lookup: PrototypeLookup
  /** For the wire connectors of entities that replace others; without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Members of the parent's other instances: kept, never replaced (`lockedMembers`). */
  locked?: LockedMembers
  /** The new instance's id, unique in the parent. */
  id: string
  /** Parent entries (`entryKey`) the parent's other instances hold (§ Parameters). */
  otherEntries?: ReadonlySet<string>
  /** The source's library entry id. */
  source: string
  title: string
}

export interface PlaceResult {
  instance: Instance
  warnings: string[]
}

/**
 * Adds a materialised source to the blueprint of an envelope draft,
 * and returns the instance record. It replaces the entities it lands on,
 * except members of other instances, which are kept (05 § Replacing).
 */
export function place(draft: BlueprintEnvelope, args: PlaceArgs): PlaceResult {
  const { materialised, placement, lookup } = args
  const node = rootNode(draft)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  const parent = node.payload

  const source = materialised.blueprint
  if (!source.entities?.length && !source.tiles?.length)
    throw new CommandRejected('Nothing to paste.')
  const clip = copy(source as unknown as JsonObject)
  const oriented = orient(clip as unknown as Blueprint, placement, lookup)
  checkRailGrid(parent as Blueprint, oriented, placement, lookup)

  const outcome = pasteInto(parent, {
    clip: oriented,
    offset: placement.offset,
    lookup,
    ...(args.db === undefined ? {} : { db: args.db }),
    ...(args.locked ? { locked: args.locked } : {})
  })
  const members: Member[] = (materialised.blueprint.entities ?? []).flatMap((e) =>
    outcome.kept.has(e.entity_number)
      ? []
      : [
          {
            entity: outcome.numbers.get(e.entity_number)!,
            src: e.entity_number,
            name: e.name,
            at: { x: e.position.x, y: e.position.y }
          }
        ]
  )
  const shared = [...outcome.kept].map((src) => ({ src, entity: outcome.numbers.get(src)! }))
  const tiles = (oriented.tiles ?? []).map((t) => ({
    x: t.position.x + placement.offset.x,
    y: t.position.y + placement.offset.y
  }))
  const others = args.otherEntries ?? new Set<string>()
  const merged = addParameters(parent, args.title, materialised, others)

  const warnings = [
    ...materialised.warnings,
    ...outcome.warnings,
    ...unknownWarnings(oriented, lookup),
    ...merged.warnings
  ]
  return {
    instance: {
      id: args.id,
      source: args.source,
      title: args.title,
      placement: copy(placement as unknown as JsonObject) as unknown as Placement,
      members,
      ...(shared.length ? { shared } : {}),
      tiles,
      parameters: [],
      entries: entryKeys(materialised.parameters).filter((k) => !merged.parents.has(k)),
      hash: materialised.hash
    },
    warnings
  }
}

/** Rails must land on the parent's rail grid: the offset moves the source's grid onto it. */
export function checkRailGrid(
  parent: Blueprint,
  oriented: Blueprint,
  placement: Placement,
  lookup: PrototypeLookup
): void {
  const { offset } = placement
  if (!Number.isInteger(offset.x) || !Number.isInteger(offset.y))
    throw new CommandRejected('Sub-blueprints move by whole tiles.')
  if (!selectionOnRailGrid(oriented.entities ?? [], lookup)) return
  const own = railGridOrigin(oriented, lookup)
  const target = railGridOrigin(parent, lookup)
  const even = (v: number): boolean => v % 2 === 0
  if (!even(own.x + offset.x - target.x) || !even(own.y + offset.y - target.y))
    throw new CommandRejected('That would put the rails off the rail grid.')
}

/** The keys of a source's entries, once each. */
export const entryKeys = (entries: readonly JsonObject[]): string[] => [
  ...new Set(entries.flatMap((e) => entryKey(e) ?? []))
]

/** Merges the source's entries into the parent's list (§ Parameters). */
function addParameters(
  parent: JsonObject,
  title: string,
  { parameters, source }: Pick<Materialised, 'parameters' | 'source'>,
  others: ReadonlySet<string>
): MergedEntries {
  const current = parent['parameters']
  const list: JsonValue[] = Array.isArray(current) ? current : []
  const added = [{ title, entries: parameters, source: source['parameters'] ?? null }]
  const merged = mergeEntries(list, added, new Set(), others)
  if (merged.list === list) return merged
  if (Array.isArray(current)) parent['parameters'] = merged.list
  else insertKey(parent, 'parameters', merged.list, BLUEPRINT_ORDER)
  return merged
}
