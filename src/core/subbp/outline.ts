import { unionBoxes, type Box } from '../geometry'
import { entityFootprint, type Blueprint } from '../model'
import type { PrototypeLookup } from '../prototypes'
import type { Instance } from './types'

/**
 * Where each instance is in its parent, for its outline on the canvas
 * (docs/spec/11-sub-blueprints.md § Canvas and UI): the union of its members'
 * footprints and its tile cells. An instance with nothing left has no box.
 */
export function instanceBoxes(
  parent: Blueprint,
  instances: readonly Instance[],
  lookup: PrototypeLookup
): { instance: Instance; box: Box }[] {
  const byNumber = new Map((parent.entities ?? []).map((e) => [e.entity_number, e]))
  return instances.flatMap((instance) => {
    const boxes: Box[] = []
    for (const m of instance.members) {
      const e = byNumber.get(m.entity)
      if (e) boxes.push(entityFootprint(e, lookup(e.name)).box)
    }
    for (const c of instance.tiles)
      boxes.push({ left: c.x, top: c.y, right: c.x + 1, bottom: c.y + 1 })
    const box = unionBoxes(boxes)
    return box ? [{ instance, box }] : []
  })
}
