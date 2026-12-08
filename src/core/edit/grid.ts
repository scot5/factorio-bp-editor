import type { Position } from '../geometry'
import type { Blueprint, BlueprintEntity } from '../model'
import { railGridOffset, type PrototypeLookup } from '../prototypes'

/** Rail grid and entity numbering, shared by placing and pasting (docs/spec/05-editing.md § Place). */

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
