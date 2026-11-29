import {
  decode,
  DecodeError,
  rootKind,
  rootPayload,
  type JsonObject,
  type RootKind
} from '@core/codec'
import {
  addItem,
  freeIndex,
  moveItem,
  newItem,
  parentPath,
  pathAfterMove,
  removeItem,
  setActiveIndex,
  type MoveItemArgs
} from '@core/edit'
import { migrateOptions } from './assets'
import { migrate1to2 } from '@core/migrate'
import { getNode, type BookPath } from '@core/model'
import { useDocuments, type CommandResult, type OpenDocument } from './documents'

/**
 * Book editing from the book tree (docs/spec/05-editing.md § Blueprint and book
 * commands). Each action runs one command, then shows the item it made or moved.
 */

const FAILED: CommandResult = { ok: false, message: 'No book is open.' }
const DONE: CommandResult = { ok: true, warnings: [] }

function activeDoc(): OpenDocument | undefined {
  const { documents, activeId } = useDocuments.getState()
  return documents.find((d) => d.id === activeId)
}

/**
 * Where a new item goes: into the shown book, or after the shown item in its
 * book. `undefined` when the document is no book.
 */
export function insertTarget(doc: OpenDocument): { book: BookPath; index: number } | undefined {
  const shown = getNode(doc.envelope, doc.activePath)
  if (!shown) return undefined
  if (shown.kind === 'blueprint_book') return { book: shown.path, index: freeIndex(shown.payload) }
  const parent = parentPath(shown.path)
  const book = parent && getNode(doc.envelope, parent)
  if (!parent || !book) return undefined
  return { book: parent, index: freeIndex(book.payload, shown.path.at(-1)! + 1) }
}

/** The version new items get: the root's, as the rest of the document was made with it. */
function documentVersion(doc: OpenDocument): number {
  const v = rootPayload(doc.envelope)['version']
  return typeof v === 'number' ? v : 562949953421312 // 2.0.0.0
}

function add(kind: RootKind, item: JsonObject, label?: string): CommandResult {
  const doc = activeDoc()
  const target = doc && insertTarget(doc)
  if (!target) return FAILED
  const state = useDocuments.getState()
  const result = state.runCommand(addItem, {
    path: target.book,
    index: target.index,
    kind,
    item,
    ...(label ? { label } : {})
  })
  if (result.ok) state.setActivePath([...target.book, target.index])
  return result
}

/** Adds an empty blueprint, book or planner. */
export function addNewItem(kind: RootKind): CommandResult {
  const doc = activeDoc()
  return doc ? add(kind, newItem(kind, documentVersion(doc))) : FAILED
}

/** Adds the item of a pasted string (1.1 strings are migrated). */
export function addFromText(text: string): CommandResult {
  let envelope
  try {
    envelope = migrate1to2(decode(text), migrateOptions()).envelope
  } catch (error) {
    return {
      ok: false,
      message: error instanceof DecodeError ? error.userMessage : 'Not a blueprint string.'
    }
  }
  return add(rootKind(envelope), rootPayload(envelope), 'Paste into book')
}

/** "Paste into book": the system clipboard's string as a new item. */
export async function pasteIntoBook(): Promise<CommandResult> {
  return addFromText(await window.api.clipboard.readText())
}

/** Copies the shown item into the next free slot after it. */
export function duplicateItem(): CommandResult {
  const doc = activeDoc()
  const node = doc && getNode(doc.envelope, doc.activePath)
  if (!node || !parentPath(node.path)) return FAILED
  return add(node.kind, node.payload, 'Duplicate')
}

/** Removes the shown item from its book and shows the book. */
export function deleteItem(): CommandResult {
  const doc = activeDoc()
  const parent = doc && parentPath(doc.activePath)
  if (!doc || !parent) return FAILED
  const state = useDocuments.getState()
  const result = state.runCommand(removeItem, { path: doc.activePath })
  if (result.ok) state.setActivePath(parent)
  return result
}

/** Moves an item; the shown item follows it (or the item it swapped with). */
export function moveBookItem(args: MoveItemArgs): CommandResult {
  const doc = activeDoc()
  if (!doc) return FAILED
  const next = pathAfterMove(doc.envelope, args, doc.activePath)
  const state = useDocuments.getState()
  const result = state.runCommand(moveItem, args)
  if (result.ok && next.join('/') !== doc.activePath.join('/')) state.setActivePath(next)
  return result
}

/** Moves the shown item one slot up (-1) or down (+1) in its book, swapping with the item there. */
export function moveShownItem(delta: -1 | 1): CommandResult {
  const doc = activeDoc()
  const parent = doc && parentPath(doc.activePath)
  if (!doc || !parent) return FAILED
  const index = doc.activePath.at(-1)! + delta
  if (index < 0) return DONE
  return moveBookItem({ from: doc.activePath, to: parent, index })
}

/**
 * A tree row dropped on another: on a book's middle, into that book (first
 * free slot); otherwise onto that row's slot (a swap in the same book, the
 * next free slot from there in another).
 */
export function dropOn(from: BookPath, onto: BookPath, into: boolean): CommandResult {
  const doc = activeDoc()
  if (!doc) return FAILED
  const target = getNode(doc.envelope, onto)
  if (!target) return FAILED
  if (into && target.kind === 'blueprint_book') {
    if (parentPath(from)?.join('/') === onto.join('/')) return DONE
    return moveBookItem({ from, to: onto, index: freeIndex(target.payload) })
  }
  const book = parentPath(onto)
  const bookNode = book && getNode(doc.envelope, book)
  if (!book || !bookNode) return DONE
  const index = onto.at(-1)!
  const sameBook = parentPath(from)?.join('/') === book.join('/')
  return moveBookItem({
    from,
    to: book,
    index: sameBook ? index : freeIndex(bookNode.payload, index)
  })
}

/** Makes the shown item its book's active slot (the one the game opens the book on). */
export function makeActive(): CommandResult {
  const doc = activeDoc()
  const parent = doc && parentPath(doc.activePath)
  if (!doc || !parent) return FAILED
  return useDocuments
    .getState()
    .runCommand(setActiveIndex, { path: parent, index: doc.activePath.at(-1)! })
}
