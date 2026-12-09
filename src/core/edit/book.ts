import type { BlueprintEnvelope, RootKind } from '../codec'
import { isJsonObject, type JsonObject, type JsonValue } from '../codec/json'
import { getNode, type BookPath, type EnvelopeNode } from '../model'
import { CommandRejected, defineCommand } from './command'
import { signalId, signalValue, type SignalValue } from './circuit'
import { signalKey } from './choices'
import { BLUEPRINT_ORDER, insertKey } from './wires'

/**
 * Item commands (docs/spec/05-editing.md § Blueprint commands): icons and
 * snapping. Books are a format only (08 § Folders and books): their slots are
 * folder children in the library.
 */

/**
 * Key order the game writes per item kind (corpus survey, M5 step 8a). New keys
 * go in their place; existing keys never move.
 */
export const ITEM_ORDER: Record<RootKind, readonly string[]> = {
  blueprint: [
    'snap-to-grid',
    'absolute-snapping',
    'position-relative-to-grid',
    'description',
    ...BLUEPRINT_ORDER
  ],
  blueprint_book: [
    'blueprints',
    'item',
    'label',
    'description',
    'icons',
    'active_index',
    'version'
  ],
  deconstruction_planner: ['settings', 'item', 'label', 'description', 'version'],
  upgrade_planner: ['settings', 'item', 'label', 'description', 'version']
}

/** The game's item name per kind (`item` key). */
export const ITEM_NAMES: Record<RootKind, string> = {
  blueprint: 'blueprint',
  blueprint_book: 'blueprint-book',
  deconstruction_planner: 'deconstruction-planner',
  upgrade_planner: 'upgrade-planner'
}

/** Sets or removes (`undefined`) a key of an item, placing a new key where the game puts it. */
export function setItemKey(node: EnvelopeNode, key: string, value: JsonValue | undefined): void {
  const payload = node.payload
  if (value === undefined) {
    if (key in payload) delete payload[key]
  } else if (key in payload) {
    payload[key] = value
  } else {
    insertKey(payload, key, value, ITEM_ORDER[node.kind])
  }
}

function nodeAt(draft: BlueprintEnvelope, path: BookPath): EnvelopeNode {
  const node = getNode(draft, path)
  if (!node) throw new CommandRejected('That book slot no longer exists.')
  return node
}

// ---------------------------------------------------------------------------
// Icons

/** Icon slots per item, as in the game. */
export const ICON_SLOTS = 4

/** The `icons` list of an item: on the item for blueprints and books, in `settings` for planners. */
export function iconsOf(node: EnvelopeNode): (SignalValue | undefined)[] {
  const raw = iconHolder(node)?.['icons']
  const icons: (SignalValue | undefined)[] = Array.from({ length: ICON_SLOTS }, () => undefined)
  if (!Array.isArray(raw)) return icons
  for (const icon of raw) {
    if (!isJsonObject(icon) || typeof icon['index'] !== 'number') continue
    const slot = icon['index'] - 1
    if (slot >= 0 && slot < ICON_SLOTS) icons[slot] = signalValue(icon['signal'])
  }
  return icons
}

function iconHolder(node: EnvelopeNode): JsonObject | undefined {
  if (node.kind === 'blueprint' || node.kind === 'blueprint_book') return node.payload
  const settings = node.payload['settings']
  return isJsonObject(settings) ? settings : undefined
}

export interface SetIconsArgs {
  path: BookPath
  /** One entry per icon slot (1–4); `undefined` leaves the slot empty. */
  icons: readonly (SignalValue | undefined)[]
}

function sameSignal(a: SignalValue | undefined, b: SignalValue | undefined): boolean {
  if (!a || !b) return a === b
  return (
    signalKey(a.type, a.name) === signalKey(b.type, b.name) &&
    (a.quality ?? 'normal') === (b.quality ?? 'normal')
  )
}

/**
 * Writes the item's icons as the game does: `[{ signal, index }]` with 1-based
 * slot indexes, items without `type`. Unchanged icons keep their JSON; no
 * icons removes the key.
 */
export const setIcons = defineCommand<SetIconsArgs>({
  name: 'setIcons',
  label: () => 'Set icons',
  run: (draft, args) => {
    const node = nodeAt(draft, args.path)
    const before = iconsOf(node)
    const raw = iconHolder(node)?.['icons']
    const old = Array.isArray(raw) ? raw : []
    const list: JsonValue[] = []
    args.icons.slice(0, ICON_SLOTS).forEach((signal, slot) => {
      if (!signal) return
      const kept = sameSignal(before[slot], signal)
        ? old.find((icon) => isJsonObject(icon) && icon['index'] === slot + 1)
        : undefined
      list.push(kept ?? { signal: signalId(signal), index: slot + 1 })
    })
    if (node.kind === 'blueprint' || node.kind === 'blueprint_book') {
      setItemKey(node, 'icons', list.length ? list : undefined)
      return
    }
    let settings = node.payload['settings']
    if (!isJsonObject(settings)) {
      if (!list.length) return
      setItemKey(node, 'settings', {})
      settings = node.payload['settings'] as JsonObject
    }
    if (list.length) settings['icons'] = list
    else delete settings['icons']
  }
})

// ---------------------------------------------------------------------------
// Snapping

export interface Snapping {
  /** Grid size in tiles, or `null` for no grid. */
  grid: { x: number; y: number } | null
  /** Absolute snapping (to the map grid); only with a grid. */
  absolute: boolean
  /** Grid position offset for absolute snapping. */
  offset: { x: number; y: number }
}

function position(v: JsonValue | undefined): { x: number; y: number } | null {
  return isJsonObject(v) && typeof v['x'] === 'number' && typeof v['y'] === 'number'
    ? { x: v['x'], y: v['y'] }
    : null
}

/** A blueprint's snapping settings. */
export function snappingOf(blueprint: JsonObject): Snapping {
  const grid = position(blueprint['snap-to-grid'])
  return {
    grid,
    absolute: grid !== null && blueprint['absolute-snapping'] === true,
    offset: position(blueprint['position-relative-to-grid']) ?? { x: 0, y: 0 }
  }
}

export interface SetSnappingArgs extends Snapping {
  path: BookPath
}

/**
 * Writes `snap-to-grid`, `absolute-snapping` and `position-relative-to-grid`
 * as the game does: no grid removes all three, relative snapping removes the
 * last two, and a zero offset removes the offset.
 */
export const setSnapping = defineCommand<SetSnappingArgs>({
  name: 'setSnapping',
  label: () => 'Set grid snapping',
  run: (draft, args) => {
    const node = nodeAt(draft, args.path)
    if (node.kind !== 'blueprint') throw new CommandRejected('Only blueprints snap to a grid.')
    const before = snappingOf(node.payload)
    const grid = args.grid && { x: Math.max(1, args.grid.x), y: Math.max(1, args.grid.y) }
    const absolute = grid !== null && args.absolute
    const offset = absolute && (args.offset.x || args.offset.y) ? args.offset : null
    const changed = (
      a: { x: number; y: number } | null,
      b: { x: number; y: number } | null
    ): boolean => a?.x !== b?.x || a?.y !== b?.y
    if (changed(before.grid, grid)) setItemKey(node, 'snap-to-grid', grid ?? undefined)
    if (before.absolute !== absolute)
      setItemKey(node, 'absolute-snapping', absolute ? true : undefined)
    const beforeOffset = position(node.payload['position-relative-to-grid'])
    if (changed(beforeOffset, offset))
      setItemKey(node, 'position-relative-to-grid', offset ? { ...offset } : undefined)
  }
})
