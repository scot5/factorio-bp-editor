import type { Blueprint, BlueprintTile } from '../model'
import { lockedCells, lockedMembers } from './lock'
import type { Instance } from './types'

/** What lies outside a blueprint's sub-blueprint instances (11 § Outside the instances). */
export interface OutsideInstances {
  /** Entity indexes, in blueprint order: the loose entities and the far ends. */
  indexes: number[]
  /** How many of `indexes` are members at the far end of a wire from a loose entity. */
  farEnds: number
  /** The tiles no instance placed. */
  tiles: BlueprintTile[]
}

/**
 * The entities that belong to no instance, the members wired directly to one
 * of them (so the wire survives a copy), and the tiles no instance placed.
 */
export function outsideInstances(
  blueprint: Blueprint,
  instances: readonly Instance[]
): OutsideInstances {
  const entities = blueprint.entities ?? []
  const members = lockedMembers(instances)
  const loose = new Set<number>()
  for (const e of entities) if (!members.has(e.entity_number)) loose.add(e.entity_number)
  const farEnds = new Set<number>()
  for (const w of blueprint.wires ?? []) {
    const [a, , b] = w
    if (loose.has(a) && members.has(b)) farEnds.add(b)
    if (loose.has(b) && members.has(a)) farEnds.add(a)
  }
  const indexes: number[] = []
  entities.forEach((e, i) => {
    if (loose.has(e.entity_number) || farEnds.has(e.entity_number)) indexes.push(i)
  })
  const cells = lockedCells(instances)
  const tiles = (blueprint.tiles ?? []).filter((t) => !cells.has(`${t.position.x},${t.position.y}`))
  return { indexes, farEnds: farEnds.size, tiles }
}
