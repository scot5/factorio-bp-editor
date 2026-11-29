import { diffBlueprints } from '../analysis/diff'
import type { Box } from '../geometry'
import { layoutBlueprint, type Blueprint } from '../model'
import type { PrototypeLookup } from '../prototypes'

/**
 * What a proposal changes (docs/spec/07-agent-acp.md § Proposal review): the
 * canvas overlay and the counts the agent and the user see. Pure and cheap
 * (no analysis), so it runs on every proposal change.
 */
export interface ProposalDiff {
  /** Indexes in the draft's entities. */
  added: number[]
  /** Indexes in the draft's entities. */
  changed: number[]
  /** Footprints of removed entities, in draft coordinates. */
  removed: Box[]
  counts: {
    added: number
    removed: number
    changed: number
    wires_added: number
    wires_removed: number
    tiles_changed: number
  }
}

export function proposalDiff(
  before: Blueprint,
  after: Blueprint,
  lookup: PrototypeLookup
): ProposalDiff {
  const diff = diffBlueprints(before, after, lookup)
  const beforeEntities = before.entities ?? []
  const gone = layoutBlueprint(
    { ...before, entities: diff.removed.map((i) => beforeEntities[i]!) },
    lookup
  )
  const { x: dx, y: dy } = diff.offset
  return {
    added: diff.added,
    changed: diff.changed.map((c) => c.after),
    removed: gone.entities.map(({ box }) => ({
      left: box.left + dx,
      top: box.top + dy,
      right: box.right + dx,
      bottom: box.bottom + dy
    })),
    counts: {
      added: diff.added.length,
      removed: diff.removed.length,
      changed: diff.changed.length,
      wires_added: diff.wires.added.length,
      wires_removed: diff.wires.removed.length,
      tiles_changed: diff.tiles.added + diff.tiles.removed + diff.tiles.changed
    }
  }
}
