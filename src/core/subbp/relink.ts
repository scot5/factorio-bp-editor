import {
  alignmentOffset,
  changedEntityKeys,
  matchEntities,
  posKey,
  type Positioned
} from '../analysis/match'
import type { JsonValue } from '../codec'
import type { Position } from '../geometry'
import type { Blueprint, BlueprintEntity } from '../model'
import type { PrototypeLookup } from '../prototypes'
import { entryKey } from './parameters'
import type { Instance } from './types'

/**
 * Keeping a blueprint's sub-blueprint links when it is replaced with a new
 * string, such as the same blueprint re-exported from the game
 * (docs/spec/11-sub-blueprints.md § Replacing the parent). The game re-centres
 * and renumbers a blueprint on export, so the old blueprint is aligned to the
 * new one (by its entities and tiles) and its entities are matched with the
 * diff's passes at the shifted position (06 § 7); each member then points at
 * the entity it matched. What was removed or changed in the game is counted
 * per instance, for the user to unmark or re-add it (§ Replacing the parent).
 */

/** An instance whose parts were removed or changed in the game. */
export interface RelinkDiffers {
  id: string
  title: string
  source: string
  /** Members and tiles with nothing left at their spot. */
  gone: number
  /** Members and tiles still there, but other than before (settings, another prototype). */
  changed: number
}

export interface RelinkResult {
  /** The instances that still have entities or tiles in the new blueprint. */
  instances: Instance[]
  /** How many instances were dropped because nothing of them is left. */
  dropped: number
  /** The kept instances whose parts were removed or changed, in list order. */
  differs: RelinkDiffers[]
}

const count = (n: number): string => `${n} ${n === 1 ? 'part' : 'parts'}`

/** "2 parts removed and 1 part changed": what differs, for messages. */
export function differsText(d: Pick<RelinkDiffers, 'gone' | 'changed'>): string {
  const parts = [
    d.gone ? `${count(d.gone)} removed` : '',
    d.changed ? `${count(d.changed)} changed` : ''
  ]
  return parts.filter(Boolean).join(' and ')
}

/** Entities and tiles for the alignment, so a parent of tiles only aligns too. */
const alignable = (blueprint: Blueprint): Positioned[] => [
  ...(blueprint.entities ?? []),
  ...(blueprint.tiles ?? []).map((t) => ({ name: `tile:${t.name}`, position: t.position }))
]

const tileNames = (blueprint: Blueprint): Map<string, string> =>
  new Map((blueprint.tiles ?? []).map((t) => [posKey(t.position.x, t.position.y), t.name]))

/**
 * The instances of `before` relinked to `after`. Without `lookup`, an entity
 * replaced by another prototype of the same type is not matched (it counts
 * as gone rather than changed).
 */
export function relinkInstances(
  before: Blueprint,
  after: Blueprint,
  instances: readonly Instance[],
  lookup: PrototypeLookup = () => undefined
): RelinkResult {
  const old = before.entities ?? []
  const next = after.entities ?? []
  const shift = alignmentOffset(alignable(before), alignable(after))
  if (!Number.isInteger(shift.x) || !Number.isInteger(shift.y))
    return { instances: [], dropped: instances.length, differs: [] }

  // Old entity_number → the new entity it matched.
  const matched = new Map<number, BlueprintEntity>()
  for (const [i, j] of matchEntities(old, next, shift, lookup))
    matched.set(old[i]!.entity_number, next[j]!)
  const ctx: RelinkContext = {
    shift,
    lookup,
    matched,
    oldByNumber: new Map(old.map((e) => [e.entity_number, e])),
    oldTiles: tileNames(before),
    newTiles: tileNames(after),
    entryKeys: new Set(
      (after.parameters ?? []).map((p) => entryKey(p as JsonValue)).filter((k) => k !== undefined)
    )
  }

  const kept: Instance[] = []
  const differs: RelinkDiffers[] = []
  for (const instance of instances) {
    const result = relinkOne(instance, ctx)
    if (!result) continue
    kept.push(result.instance)
    if (result.gone || result.changed) {
      const { id, title, source } = instance
      differs.push({ id, title, source, gone: result.gone, changed: result.changed })
    }
  }
  return { instances: kept, dropped: instances.length - kept.length, differs }
}

interface RelinkContext {
  shift: Position
  lookup: PrototypeLookup
  matched: ReadonlyMap<number, BlueprintEntity>
  oldByNumber: ReadonlyMap<number, BlueprintEntity>
  oldTiles: ReadonlyMap<string, string>
  newTiles: ReadonlyMap<string, string>
  entryKeys: ReadonlySet<string | undefined>
}

function relinkOne(
  instance: Instance,
  ctx: RelinkContext
): { instance: Instance; gone: number; changed: number } | null {
  const { shift, matched, oldByNumber } = ctx
  let changed = 0
  const members = instance.members.flatMap((m) => {
    const now = matched.get(m.entity)
    if (!now) return []
    const was = oldByNumber.get(m.entity)!
    if (was.name !== now.name || changedEntityKeys(was, now, ctx.lookup).length) changed++
    return [{ ...m, entity: now.entity_number }]
  })
  const tiles = instance.tiles.flatMap((t) => {
    const at = { x: t.x + shift.x, y: t.y + shift.y }
    const name = ctx.newTiles.get(posKey(at.x, at.y))
    if (name === undefined) return []
    if (name !== ctx.oldTiles.get(posKey(t.x, t.y))) changed++
    return [at]
  })
  if (!members.length && !tiles.length) return null

  const relinked: Instance = {
    ...instance,
    placement: {
      ...instance.placement,
      offset: { x: instance.placement.offset.x + shift.x, y: instance.placement.offset.y + shift.y }
    },
    members,
    tiles
  }
  if (instance.shared) {
    relinked.shared = instance.shared.flatMap((s) => {
      const now = matched.get(s.entity)
      return now ? [{ ...s, entity: now.entity_number }] : []
    })
  }
  if (instance.entries) relinked.entries = instance.entries.filter((k) => ctx.entryKeys.has(k))
  const gone = instance.members.length - members.length + instance.tiles.length - tiles.length
  return { instance: relinked, gone, changed }
}
