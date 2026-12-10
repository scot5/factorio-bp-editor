import type { BlueprintEnvelope, JsonObject } from '../codec'
import { rootNode } from '../model'
import { CommandRejected } from './command'

/**
 * The item commands change: a document is always one blueprint or planner
 * (docs/spec/08-library.md § Folders and books), so commands act on the root.
 */

/** The key of the document's blueprint in `DocumentLinks.instances` (11 § Library). */
export const ROOT_KEY = ''

/** The document's blueprint, for commands that only apply to one. */
export function rootBlueprint(draft: BlueprintEnvelope): JsonObject {
  const node = rootNode(draft)
  if (node.kind !== 'blueprint') throw new CommandRejected('This is not a blueprint.')
  return node.payload
}
