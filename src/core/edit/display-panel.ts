import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { signalId, withKey, type SignalValue } from './circuit'

/**
 * Display panels (docs/spec/05-editing.md § Inspector editing). The panel's
 * own text and icon are top-level entity keys (`text`, `icon`, `always_show`,
 * `show_in_chart`); the messages a circuit condition picks are
 * `control_behavior.parameters` (`DisplayPanelMessageDefinition`).
 */

/** The messages of a display panel's `control_behavior`. */
export function messagesOf(cb: JsonValue | undefined): JsonObject[] {
  const list = isJsonObject(cb) ? cb['parameters'] : undefined
  return Array.isArray(list) ? list.filter(isJsonObject) : []
}

/** A new message: shown when `< 0`, without icon or text. */
export function newMessage(): JsonObject {
  return { condition: { constant: 0, comparator: '<' } }
}

const MESSAGE_ORDER = ['condition', 'icon', 'text']

export interface MessagePatch {
  condition?: JsonObject
  /** `null` removes the icon. */
  icon?: SignalValue | null
  /** Empty removes the text. */
  text?: string
}

/** A message with `patch` applied; keys go in the game's order (condition, icon, text). */
export function withMessage(message: JsonObject, patch: MessagePatch): JsonObject {
  let out = message
  if (patch.condition) out = withKey(out, 'condition', patch.condition, MESSAGE_ORDER)
  if (patch.icon !== undefined)
    out = withKey(out, 'icon', patch.icon ? signalId(patch.icon) : undefined, MESSAGE_ORDER)
  if (patch.text !== undefined) out = withKey(out, 'text', patch.text || undefined, MESSAGE_ORDER)
  return out
}
