import type { BlueprintEnvelope, RootKind } from '../codec'
import { isJsonObject, type JsonObject, type JsonValue } from '../codec/json'
import { bookSlots, getNode, slotKind, type BookPath, type EnvelopeNode } from '../model'
import { original } from 'immer'
import { CommandRejected, defineCommand } from './command'
import { dropInstancesWithin, isWithin, rekeyInstances } from './links'
import { defineStateCommand } from './state'
import { signalId, signalValue, type SignalValue } from './circuit'
import { signalKey } from './choices'
import { BLUEPRINT_ORDER, insertKey } from './wires'

/**
 * Item and book commands (docs/spec/05-editing.md § Blueprint and book commands):
 * icons, snapping, and adding, removing and moving book slots.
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

function bookAt(draft: BlueprintEnvelope, path: BookPath): JsonObject {
  const node = nodeAt(draft, path)
  if (node.kind !== 'blueprint_book') throw new CommandRejected('That item is not a book.')
  return node.payload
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

// ---------------------------------------------------------------------------
// Book slots

/** The path of the book holding the item at `path` (`undefined` for the root). */
export function parentPath(path: BookPath): BookPath | undefined {
  return path.length ? path.slice(0, -1) : undefined
}

/** The first empty slot index of a book at or after `from`. */
export function freeIndex(book: JsonObject, from = 0): number {
  const used = new Set(bookSlots(book).map((s) => s.index))
  let index = Math.max(0, from)
  while (used.has(index)) index++
  return index
}

/** A new empty item of a kind, as the game writes it, stamped with `version`. */
export function newItem(kind: RootKind, version: number): JsonObject {
  switch (kind) {
    case 'blueprint':
      return { item: ITEM_NAMES.blueprint, version }
    case 'blueprint_book':
      return { blueprints: [], item: ITEM_NAMES.blueprint_book, active_index: 0, version }
    case 'deconstruction_planner':
    case 'upgrade_planner':
      return { settings: {}, item: ITEM_NAMES[kind], version }
  }
}

function slotList(book: JsonObject): JsonValue[] {
  if (!Array.isArray(book['blueprints'])) book['blueprints'] = []
  return book['blueprints'] as JsonValue[]
}

function slotIndex(slot: JsonValue): number | undefined {
  return isJsonObject(slot) && typeof slot['index'] === 'number' ? slot['index'] : undefined
}

/** Array position of the slot with `index`, or -1. */
function findSlot(list: readonly JsonValue[], index: number): number {
  return list.findIndex((s) => slotIndex(s) === index && isJsonObject(s) && slotKind(s))
}

/** Puts a slot into the list before the first slot with a greater index (the game keeps index order). */
function insertSlot(list: JsonValue[], slot: JsonObject, index: number): void {
  const at = list.findIndex((s) => (slotIndex(s) ?? -1) > index)
  if (at < 0) list.push(slot)
  else list.splice(at, 0, slot)
}

export interface AddItemArgs {
  /** The book to add to. */
  path: BookPath
  /** An empty slot index of that book. */
  index: number
  kind: RootKind
  /** The item (blueprint, book or planner JSON). */
  item: JsonObject
  /** Undo label; default "Add <kind>". */
  label?: string
}

const KIND_WORDS: Record<RootKind, string> = {
  blueprint: 'blueprint',
  blueprint_book: 'book',
  deconstruction_planner: 'deconstruction planner',
  upgrade_planner: 'upgrade planner'
}

/**
 * Adds an item to an empty book slot. New slots are written `{ <kind>: item, index }`.
 * A duplicate holds plain entities: links never come along (11 § Instance).
 */
export const addItem = defineStateCommand<AddItemArgs>({
  name: 'addItem',
  label: (args) => args.label ?? `Add ${KIND_WORDS[args.kind]}`,
  ownsInstances: true,
  run: (state, args) => {
    const draft = state.envelope as BlueprintEnvelope
    const book = bookAt(draft, args.path)
    if (!Number.isInteger(args.index) || args.index < 0)
      throw new CommandRejected('Book slots are numbered from 0.')
    const list = slotList(book)
    if (findSlot(list, args.index) >= 0)
      throw new CommandRejected(`Book slot ${args.index} is not empty.`)
    // Envelopes are immutable, so a duplicate may share its JSON with the original.
    insertSlot(list, { [args.kind]: args.item, index: args.index }, args.index)
    dropInstancesWithin(state, [...args.path, args.index])
  }
})

export interface RemoveItemArgs {
  /** The item to remove (not the root). */
  path: BookPath
}

/** Removes a book slot, with the sub-blueprint links of what it held. */
export const removeItem = defineStateCommand<RemoveItemArgs>({
  name: 'removeItem',
  label: () => 'Delete from book',
  ownsInstances: true,
  run: (state, args) => {
    const parent = parentPath(args.path)
    if (!parent) throw new CommandRejected('The root item cannot be removed.')
    const list = slotList(bookAt(state.envelope as BlueprintEnvelope, parent))
    const at = findSlot(list, args.path.at(-1)!)
    if (at < 0) throw new CommandRejected('That book slot no longer exists.')
    list.splice(at, 1)
    dropInstancesWithin(state, args.path)
  }
})

export interface MoveItemArgs {
  /** The item to move (not the root). */
  from: BookPath
  /** The book to move it to (its own book to reorder). */
  to: BookPath
  /** The target slot index. In its own book an occupied slot swaps; in another book it must be empty. */
  index: number
}

function samePath(a: BookPath, b: BookPath): boolean {
  return a.length === b.length && isWithin(a, b)
}

/**
 * Gives the slot at array position `at` of `book` the slot index `index`,
 * swapping with the slot there; `active_index` follows the items.
 */
function reorder(book: JsonObject, at: number, index: number): void {
  const list = slotList(book)
  const slot = list[at] as JsonObject
  const fromIndex = slot['index'] as number
  if (index === fromIndex) return
  const other = findSlot(list, index)
  list.splice(at, 1)
  if (other >= 0) {
    const swapped = list.splice(other > at ? other - 1 : other, 1)[0] as JsonObject
    swapped['index'] = fromIndex
    insertSlot(list, swapped, fromIndex)
  }
  slot['index'] = index
  insertSlot(list, slot, index)
  const active = book['active_index']
  if (active === fromIndex) book['active_index'] = index
  else if (active === index && other >= 0) book['active_index'] = fromIndex
}

/**
 * Moves a book slot. Within its book it takes the target index, swapping with
 * the item there; into another book it needs an empty slot. A book's
 * `active_index` follows the items it pointed at, and sub-blueprint links
 * follow their blueprints.
 */
export const moveItem = defineStateCommand<MoveItemArgs>({
  name: 'moveItem',
  label: (args) =>
    samePath(parentPath(args.from) ?? [], args.to) ? 'Reorder book' : 'Move to book',
  ownsInstances: true,
  run: (state, args) => {
    const before = (original(state.envelope) ?? state.envelope) as BlueprintEnvelope
    moveSlot(state.envelope as BlueprintEnvelope, args)
    rekeyInstances(state, (path) => pathAfterMove(before, args, path))
  }
})

function moveSlot(draft: BlueprintEnvelope, args: MoveItemArgs): void {
  const parent = parentPath(args.from)
  if (!parent) throw new CommandRejected('The root item cannot be moved.')
  if (!Number.isInteger(args.index) || args.index < 0)
    throw new CommandRejected('Book slots are numbered from 0.')
  const fromIndex = args.from.at(-1)!
  const source = bookAt(draft, parent)
  const list = slotList(source)
  const at = findSlot(list, fromIndex)
  if (at < 0) throw new CommandRejected('That book slot no longer exists.')
  if (isWithin(args.to, args.from)) throw new CommandRejected('A book cannot go inside itself.')
  const slot = list[at] as JsonObject
  if (samePath(parent, args.to)) {
    reorder(source, at, args.index)
    return
  }

  const target = bookAt(draft, args.to)
  const targetList = slotList(target)
  if (findSlot(targetList, args.index) >= 0)
    throw new CommandRejected(`Book slot ${args.index} is not empty.`)
  list.splice(at, 1)
  slot['index'] = args.index
  insertSlot(targetList, slot, args.index)
}

/**
 * Where an item at `path` ends up after `moveItem(args)` on `envelope` (the
 * envelope before the move), for following the shown item. Paths inside the
 * moved or the swapped item follow them; others stay.
 */
export function pathAfterMove(
  envelope: BlueprintEnvelope,
  args: MoveItemArgs,
  path: BookPath
): BookPath {
  const parent = parentPath(args.from)
  if (!parent) return path
  if (isWithin(path, args.from)) return [...args.to, args.index, ...path.slice(args.from.length)]
  const swapped = [...parent, args.index]
  if (
    samePath(parent, args.to) &&
    isWithin(path, swapped) &&
    getNode(envelope, swapped) !== undefined
  )
    return [...parent, args.from.at(-1)!, ...path.slice(swapped.length)]
  return path
}

export interface SetActiveIndexArgs {
  /** The book. */
  path: BookPath
  index: number
}

/** Sets the slot a book opens on in the game (`active_index`). */
export const setActiveIndex = defineCommand<SetActiveIndexArgs>({
  name: 'setActiveIndex',
  label: () => 'Set active slot',
  run: (draft, args) => {
    const node = nodeAt(draft, args.path)
    if (node.kind !== 'blueprint_book') throw new CommandRejected('That item is not a book.')
    if (node.payload['active_index'] !== args.index) setItemKey(node, 'active_index', args.index)
  }
})
