import { randomUUID } from 'node:crypto'
import { encode, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import {
  isBookShell,
  searchDescription,
  type BookEntryPart,
  type BookFolderPart,
  type LibraryEntry,
  type LibraryFolder,
  type LibraryIndex
} from '@core/library'
import { pathKey } from '@core/model'
import { LibraryError, MAX_ENTRY_BYTES } from './errors'

/** Books as folder trees in the index (docs/spec/08-library.md § Folders and books). */

export interface BookPlan {
  /** Each item's string, by its part. */
  strings: Map<object, string>
  folders: number
  entries: number
}

/** Encodes a book's items (before the change queues) and counts what it makes. */
export function planBook(root: BookFolderPart): BookPlan {
  const plan: BookPlan = { strings: new Map(), folders: 0, entries: 0 }
  const visit = (part: BookFolderPart): void => {
    plan.folders++
    for (const child of part.children) {
      if (child.type === 'folder') {
        visit(child)
        continue
      }
      plan.strings.set(child, encodeBookEntry(child))
      plan.entries++
    }
  }
  visit(root)
  return plan
}

/** An entry file to write. */
export interface EntryWrite {
  id: string
  string: string
}

/**
 * Adds a book's folder tree to the index, and the entry files to write to
 * `writes` (the caller writes them together). `paths`, when given, gets each
 * new entry's id by its book path from the root (`pathKey`).
 */
export function addBookFolder(
  index: LibraryIndex,
  part: BookFolderPart,
  parent: string | null,
  place: { slot: number; slotShell?: JsonObject },
  strings: Map<object, string>,
  writes: EntryWrite[],
  paths?: { map: Map<string, string>; at: number[] }
): LibraryFolder {
  if (!isBookShell(part.book)) throw new LibraryError('The book’s description is too long.')
  const folder: LibraryFolder = {
    id: randomUUID(),
    name: part.name,
    parent,
    ...place,
    book: part.book
  }
  index.folders.push(folder)
  const now = new Date().toISOString()
  for (const child of part.children) {
    const at = child.slotShell
      ? { slot: child.slot, slotShell: child.slotShell }
      : { slot: child.slot }
    const path = paths && { map: paths.map, at: [...paths.at, child.slot] }
    if (child.type === 'folder') {
      addBookFolder(index, child, folder.id, at, strings, writes, path)
      continue
    }
    const entry = addBookEntry(index, child, folder.id, at, now)
    writes.push({ id: entry.id, string: strings.get(child)! })
    path?.map.set(pathKey(path.at), entry.id)
  }
  return folder
}

/** Adds an entry for a book's item to the index, on `place` in `folder`. */
export function addBookEntry(
  index: LibraryIndex,
  child: BookEntryPart,
  folder: string,
  place: { slot: number; slotShell?: JsonObject },
  now = new Date().toISOString()
): LibraryEntry {
  const description =
    child.description === undefined ? undefined : searchDescription(child.description)
  const entry: LibraryEntry = {
    id: randomUUID(),
    title: child.title,
    kind: child.kind,
    folder,
    ...place,
    createdAt: now,
    updatedAt: now,
    ...(description === undefined ? {} : { description })
  }
  index.entries.push(entry)
  return entry
}

/** Encodes one book item as the string its entry holds, within the size limit. */
export function encodeBookEntry(child: BookEntryPart): string {
  const string = encode({ [child.kind]: child.item } as BlueprintEnvelope)
  if (string.length > MAX_ENTRY_BYTES)
    throw new LibraryError(`"${child.title}" is too large to save.`)
  return string
}
