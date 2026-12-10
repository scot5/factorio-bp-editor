import type { BlueprintEnvelope } from '../codec'
import { rootNode } from '../model'
import { setItemKey } from './book'
import { defineCommand } from './command'

/**
 * Blueprint commands (docs/spec/05-editing.md § Blueprint commands).
 * They apply to the document's item: a blueprint or a planner.
 */

export interface SetTextArgs {
  /** New text; empty removes the key, as the game does for an empty label. A new key goes where the game writes it. */
  text: string
}

function setText(draft: BlueprintEnvelope, args: SetTextArgs, key: 'label' | 'description'): void {
  const node = rootNode(draft)
  if (node.payload[key] !== (args.text || undefined)) setItemKey(node, key, args.text || undefined)
}

export const setLabel = defineCommand<SetTextArgs>({
  name: 'setLabel',
  label: () => 'Set label',
  mergeKey: () => 'setLabel',
  run: (draft, args) => setText(draft, args, 'label')
})

export const setDescription = defineCommand<SetTextArgs>({
  name: 'setDescription',
  label: () => 'Set description',
  mergeKey: () => 'setDescription',
  run: (draft, args) => setText(draft, args, 'description')
})
