import {
  alignmentOffset,
  changedKeys,
  IGNORED_ENTITY_KEYS,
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
 * new one (by its entities and tiles) and its entities are matched by name at
 * the shifted position (06 § 7); each member then points at the entity it
 * matched. A member upgraded in the game to another prototype is not matched:
 * an Update aligns members by name, and a renamed one would mislead it.
 */

export interface RelinkResult {
  /** The instances that still have entities or tiles in the new blueprint. */
  instances: Instance[]
  /** How many instances were dropped because nothing of them is left. */
  dropped: number
  warnings: string[]
}

/** No prototype types: only the identical and same-name passes of `matchEntities` match. */
const noLookup: PrototypeLookup = () => undefined

/** Entities and tiles for the alignment, so a parent of tiles only aligns too. */
const alignable = (blueprint: Blueprint): Positioned[] => [
  ...(blueprint.entities ?? []),
  ...(blueprint.tiles ?? []).map((t) => ({ name: `tile:${t.name}`, position: t.position }))
]

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export function relinkInstances(
  before: Blueprint,
  after: Blueprint,
  instances: readonly Instance[]
): RelinkResult {
  const old = before.entities ?? []
  const next = after.entities ?? []
  const shift = alignmentOffset(alignable(before), alignable(after))
  if (!Number.isInteger(shift.x) || !Number.isInteger(shift.y))
    return { instances: [], dropped: instances.length, warnings: [] }

  // Old entity_number → the new entity it matched.
  const matched = new Map<number, BlueprintEntity>()
  for (const [i, j] of matchEntities(old, next, shift, noLookup))
    matched.set(old[i]!.entity_number, next[j]!)
  const oldByNumber = new Map(old.map((e) => [e.entity_number, e]))
  const tileCells = new Set((after.tiles ?? []).map((t) => posKey(t.position.x, t.position.y)))
  const entryKeys = new Set(
    (after.parameters ?? []).map((p) => entryKey(p as JsonValue)).filter((k) => k !== undefined)
  )

  const kept: Instance[] = []
  const warnings: string[] = []
  for (const instance of instances) {
    const result = relinkOne(instance, { shift, matched, oldByNumber, tileCells, entryKeys })
    if (!result) continue
    kept.push(result.instance)
    if (result.warning) warnings.push(result.warning)
  }
  return { instances: kept, dropped: instances.length - kept.length, warnings }
}

interface RelinkContext {
  shift: Position
  matched: ReadonlyMap<number, BlueprintEntity>
  oldByNumber: ReadonlyMap<number, BlueprintEntity>
  tileCells: ReadonlySet<string>
  entryKeys: ReadonlySet<string | undefined>
}

function relinkOne(
  instance: Instance,
  ctx: RelinkContext
): { instance: Instance; warning?: string } | null {
  const { shift, matched, oldByNumber } = ctx
  let changed = 0
  const members = instance.members.flatMap((m) => {
    const now = matched.get(m.entity)
    if (!now) return []
    const was = oldByNumber.get(m.entity)!
    if (changedKeys(was, now, IGNORED_ENTITY_KEYS).length) changed++
    return [{ ...m, entity: now.entity_number }]
  })
  const tiles = instance.tiles
    .map((t) => ({ x: t.x + shift.x, y: t.y + shift.y }))
    .filter((t) => ctx.tileCells.has(posKey(t.x, t.y)))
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
  if (!gone && !changed) return { instance: relinked }
  const parts = [
    gone ? `${plural(gone, 'part is', 'parts are')} gone` : '',
    changed ? `${plural(changed, 'entity differs', 'entities differ')} from the source` : ''
  ].filter(Boolean)
  return {
    instance: relinked,
    warning: `${instance.title}: ${parts.join(' and ')}; Update puts the source's back.`
  }
}
