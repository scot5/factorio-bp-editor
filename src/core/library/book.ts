import { isJsonObject, ROOT_KINDS, type JsonObject, type JsonValue, type RootKind } from '../codec'
import { ITEM_ORDER, setIcons, setItemKey } from '../edit/book'
import type { SignalValue } from '../edit/circuit'
import { insertKey } from '../edit/wires'
import { richTextToPlain } from '../richtext'
import { MAX_NAME_LENGTH, MAX_SLOT, searchDescription, slotClaimer } from './index'

/**
 * Books as folders (docs/spec/08-library.md § Folders and books): a book
 * becomes a folder tree with one entry per item, and a folder tree becomes a
 * book again. Pure JSON: main encodes the items and builds the index.
 */

/** The kinds an entry can hold: every root kind but a book (books are folders). */
export type ItemKind = Exclude<RootKind, 'blueprint_book'>

/** A folder's name when its book has no label. */
export const BOOK_NAME = 'Blueprint book'

/** An entry's title when its item has no label. */
export const ITEM_NAMES: Record<ItemKind, string> = {
  blueprint: 'Blueprint',
  deconstruction_planner: 'Deconstruction planner',
  upgrade_planner: 'Upgrade planner'
}

/** Where a child sat in its book: the slot index, and the slot object when it is not the usual shape. */
export interface SlotPlace {
  slot: number
  slotShell?: JsonObject
}

/** An item of a book, as an entry to make. */
export interface BookEntryPart extends SlotPlace {
  type: 'entry'
  kind: ItemKind
  /** The item itself: the string to store is `{ [kind]: item }`. */
  item: JsonObject
  title: string
  description?: string
}

/** A book, as a folder to make. */
export interface BookFolderPart {
  name: string
  /** The book without contents: `blueprints` an empty list. */
  book: JsonObject
  children: BookChildPart[]
}

export type BookChildPart = BookEntryPart | (BookFolderPart & SlotPlace & { type: 'folder' })

export interface ExplodedBook {
  root: BookFolderPart
  /** Slots left out: no item, or no whole-number index. */
  skipped: number
  /** Slots whose index was taken by an earlier slot of the same book, moved to the next free one. */
  moved: number
}

/**
 * A label as a name: plain text (rich text tags removed, icons by name, as
 * document titles), trimmed and cut to the name limit; undefined when there is none.
 */
export function labelName(item: JsonObject): string | undefined {
  const label = item['label']
  if (typeof label !== 'string') return undefined
  const name = richTextToPlain(label).trim().slice(0, MAX_NAME_LENGTH).trim()
  return name || undefined
}

/** A folder's name from its book: the label, or "Blueprint book". */
export const bookName = (book: JsonObject): string => labelName(book) ?? BOOK_NAME

/** An entry's title from its item: the label, or the kind's name. */
export const itemTitle = (kind: ItemKind, item: JsonObject): string =>
  labelName(item) ?? ITEM_NAMES[kind]

/** The kind a slot holds, if any. */
const kindOf = (slot: JsonObject): RootKind | undefined =>
  ROOT_KINDS.find((kind) => isJsonObject(slot[kind]))

/** A whole, non-negative index. One past `MAX_SLOT` is kept and moved to a free slot. */
const isSlotIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

/** The slot object with its item replaced by `null`, when it is not `{ <kind>, index }`. */
function shellOf(slot: JsonObject, kind: RootKind): JsonObject | undefined {
  const keys = Object.keys(slot)
  if (keys.length === 2 && keys[0] === kind && keys[1] === 'index') return undefined
  const shell: JsonObject = {}
  for (const key of keys) setOwn(shell, key, key === kind ? null : (slot[key] as JsonValue))
  return shell
}

/** Splits a book into a folder tree (`explodeBook`). The book is not changed. */
export function explodeBook(book: JsonObject): ExplodedBook {
  const counts = { skipped: 0, moved: 0 }
  const root = explodeFolder(book, counts)
  return { root, ...counts }
}

function explodeFolder(
  book: JsonObject,
  counts: { skipped: number; moved: number }
): BookFolderPart {
  const shell: JsonObject = {}
  for (const key of Object.keys(book))
    setOwn(shell, key, key === 'blueprints' ? [] : structuredJson(book[key] as JsonValue))
  const children: BookChildPart[] = []
  const used = new Set<number>()
  const late: BookChildPart[] = []
  const slots = Array.isArray(book['blueprints']) ? book['blueprints'] : []
  for (const slot of slots) {
    const child = isJsonObject(slot) ? explodeSlot(slot, counts) : undefined
    if (!child) {
      counts.skipped++
    } else if (child.slot > MAX_SLOT || used.has(child.slot)) {
      late.push(child)
    } else {
      used.add(child.slot)
      children.push(child)
    }
  }
  const claim = slotClaimer(used)
  for (const child of late) {
    const slot = claim()
    if (slot === undefined) {
      counts.skipped++
      continue
    }
    child.slot = slot
    counts.moved++
    children.push(child)
  }
  return { name: bookName(book), book: shell, children }
}

function explodeSlot(
  slot: JsonObject,
  counts: { skipped: number; moved: number }
): BookChildPart | undefined {
  const kind = kindOf(slot)
  const index = slot['index']
  if (!kind || !isSlotIndex(index)) return undefined
  const item = slot[kind] as JsonObject
  const shell = shellOf(slot, kind)
  const place: SlotPlace = shell ? { slot: index, slotShell: shell } : { slot: index }
  if (kind === 'blueprint_book') return { type: 'folder', ...place, ...explodeFolder(item, counts) }
  const description = item['description']
  const text =
    typeof description === 'string' ? searchDescription(richTextToPlain(description)) : undefined
  return {
    type: 'entry',
    ...place,
    kind,
    item: structuredJson(item) as JsonObject,
    title: itemTitle(kind, item),
    ...(text === undefined ? {} : { description: text })
  }
}

/** A deep copy of JSON (core has no `structuredClone` in its lib). */
function structuredJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(structuredJson)
  if (!isJsonObject(value)) return value
  const out: JsonObject = {}
  for (const key of Object.keys(value)) setOwn(out, key, structuredJson(value[key] as JsonValue))
  return out
}

/** Sets a key as an own property, so a `__proto__` key from `JSON.parse` stays a key. */
function setOwn(object: JsonObject, key: string, value: JsonValue): void {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/** A folder to export: its book (if it has one), its name, and its children. */
export interface FolderToAssemble {
  name: string
  book?: JsonObject
  children: ChildToAssemble[]
}

/** A child: an item (a ready book too, for Export with variants), or a folder to assemble. */
export type ChildToAssemble = SlotPlace &
  ({ kind: RootKind; item: JsonObject } | { kind: 'folder'; folder: FolderToAssemble })

/**
 * Builds a book from a folder tree (`assembleBook`): the folder's `book`, or a
 * new one labelled with its name, holding one slot per child in slot order.
 * `version` is used for a new book when none of its items has one.
 */
export function assembleBook(folder: FolderToAssemble, version: number): JsonObject {
  const slots = folder.children
    .toSorted((a, b) => a.slot - b.slot)
    .map((child): JsonObject => {
      const kind: RootKind = child.kind === 'folder' ? 'blueprint_book' : child.kind
      const item = child.kind === 'folder' ? assembleBook(child.folder, version) : child.item
      return slotObject(kind, item, child)
    })
  if (folder.book) {
    const book = structuredJson(folder.book) as JsonObject
    if ('blueprints' in book) book['blueprints'] = slots
    else insertKey(book, 'blueprints', slots, ITEM_ORDER.blueprint_book)
    // A book the app made for a folder has no version of its own.
    if (!('version' in book))
      insertKey(book, 'version', highestVersion(slots) ?? version, ITEM_ORDER.blueprint_book)
    return book
  }
  return {
    blueprints: slots,
    item: 'blueprint-book',
    label: folder.name,
    active_index: 0,
    version: highestVersion(slots) ?? version
  }
}

function slotObject(kind: RootKind, item: JsonObject, place: SlotPlace): JsonObject {
  const shell = place.slotShell
  if (!shell || !Object.hasOwn(shell, kind)) return { [kind]: item, index: place.slot }
  const slot: JsonObject = {}
  for (const key of Object.keys(shell))
    setOwn(slot, key, key === kind ? item : (shell[key] as JsonValue))
  slot['index'] = place.slot
  return slot
}

/** The highest `version` of the items in some slots, if any has one. */
function highestVersion(slots: readonly JsonObject[]): number | undefined {
  let best: number | undefined
  for (const slot of slots) {
    const kind = kindOf(slot)
    const version = kind ? (slot[kind] as JsonObject)['version'] : undefined
    if (typeof version === 'number' && (best === undefined || version > best)) best = version
  }
  return best
}

/** What can be set on a folder's book (08 § Folders and books). */
export interface FolderBookChanges {
  /** The label; set by renaming the folder. */
  label?: string
  /** Rich text; empty removes it. */
  description?: string
  /** One signal or nothing per icon slot (4). */
  icons?: readonly (SignalValue | undefined)[]
  /** The slot the game opens the book on. */
  activeSlot?: number
}

/**
 * A folder's book with `changes` made, as the game writes them (key order of
 * 05 § Blueprint commands). A folder without a book gets a new one
 * labelled `name` (no version: export gives it its items' highest).
 */
export function editBookShell(
  shell: JsonObject | undefined,
  name: string,
  changes: FolderBookChanges
): JsonObject {
  const book = shell
    ? (structuredJson(shell) as JsonObject)
    : { blueprints: [], item: 'blueprint-book', label: name, active_index: 0 }
  const node = { kind: 'blueprint_book' as const, payload: book, path: [] }
  if (changes.label !== undefined) setItemKey(node, 'label', changes.label)
  if (changes.description !== undefined)
    setItemKey(node, 'description', changes.description === '' ? undefined : changes.description)
  if (changes.icons) setIcons.run({ blueprint_book: book }, { path: [], icons: changes.icons })
  if (changes.activeSlot !== undefined) setItemKey(node, 'active_index', changes.activeSlot)
  return book
}
