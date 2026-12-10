import type { JsonObject } from '../codec'
import { pathKey } from '../model'
import {
  bookName,
  labelName,
  type BookChildPart,
  type BookEntryPart,
  type BookFolderPart,
  type SlotPlace
} from './book'
import {
  slotChildren,
  slotClaimer,
  type LibraryChild,
  type LibraryEntry,
  type LibraryEntryUpdate,
  type LibraryFolder,
  type LibraryIndex
} from './index'

/**
 * Replacing a folder from a book string (docs/spec/08-library.md § Replacing
 * a folder): each item of the book replaces the entry it matches, as Replace
 * from string does for one blueprint, and nested books the subfolders they
 * match. An item is matched by its label first, then by its slot; one that
 * matches nothing is added. The folder's children the book does not have are
 * kept or deleted, as the user chooses.
 */

/** A nested book of the pasted book. */
export type BookFolderChild = BookFolderPart & SlotPlace & { type: 'folder' }

/** How a book child found its library child. */
export type MatchedBy = 'label' | 'slot'

/** A book item and the entry it replaces. */
export interface EntryPair {
  entry: LibraryEntry
  part: BookEntryPart
  /** The item's book path from the pasted book (its slots). */
  path: number[]
  by: MatchedBy
}

/** A nested book and the subfolder it replaces. */
export interface FolderPair {
  part: BookFolderChild
  match: FolderMatch
  by: MatchedBy
}

/** One folder matched with a book. */
export interface FolderMatch {
  folder: LibraryFolder
  part: BookFolderPart
  /** The book's path from the pasted book ([] for the pasted book itself). */
  path: number[]
  entries: EntryPair[]
  folders: FolderPair[]
  /** Book children that match nothing: added. */
  added: BookChildPart[]
  /** The folder's children the book does not have. */
  left: LibraryChild[]
}

/** The name a child is matched by: its label as plain text, as import names it. */
function partLabel(part: BookChildPart): string | undefined {
  return labelName(part.type === 'folder' ? part.book : part.item)
}

/** A library child's id. */
export const childId = (child: LibraryChild): string =>
  child.type === 'folder' ? child.folder.id : child.entry.id

const childName = (child: LibraryChild): string =>
  child.type === 'folder' ? child.folder.name : child.entry.title

/** Whether a book child can replace a library child: a book a folder, an item an entry of its kind. */
function fits(part: BookChildPart, child: LibraryChild): boolean {
  if (part.type === 'folder') return child.type === 'folder'
  return child.type === 'entry' && child.entry.kind === part.kind
}

/**
 * Pairs a book's children with a folder's: by label (the first child of that
 * name, in slot order), then the rest by slot. Old book entries that were
 * never converted match nothing.
 */
function pairChildren(
  index: LibraryIndex,
  folder: string,
  part: BookFolderPart
): Map<BookChildPart, { child: LibraryChild; by: MatchedBy }> {
  const children = slotChildren(index, folder).filter(
    (c) => c.type === 'folder' || c.entry.kind !== 'blueprint_book'
  )
  const book = part.children.toSorted((a, b) => a.slot - b.slot)
  const taken = new Set<LibraryChild>()
  const pairs = new Map<BookChildPart, { child: LibraryChild; by: MatchedBy }>()
  const pair = (by: MatchedBy, test: (b: BookChildPart, c: LibraryChild) => boolean): void => {
    for (const b of book) {
      if (pairs.has(b)) continue
      const child = children.find((c) => !taken.has(c) && fits(b, c) && test(b, c))
      if (!child) continue
      taken.add(child)
      pairs.set(b, { child, by })
    }
  }
  // Each label is parsed once, not once per candidate.
  const labels = new Map(book.map((b) => [b, partLabel(b)]))
  pair('label', (b, c) => {
    const label = labels.get(b)
    return label !== undefined && label === childName(c)
  })
  pair('slot', (b, c) => b.slot === c.slot)
  return pairs
}

/** Matches a pasted book with a folder, nested books with subfolders. */
export function matchFolder(
  index: LibraryIndex,
  folder: LibraryFolder,
  part: BookFolderPart,
  path: number[] = []
): FolderMatch {
  const pairs = pairChildren(index, folder.id, part)
  const match: FolderMatch = { folder, part, path, entries: [], folders: [], added: [], left: [] }
  const used = new Set<string>()
  for (const child of part.children) {
    const found = pairs.get(child)
    const at = [...path, child.slot]
    if (!found) {
      match.added.push(child)
    } else if (child.type === 'folder' && found.child.type === 'folder') {
      used.add(found.child.folder.id)
      const sub = matchFolder(index, found.child.folder, child, at)
      match.folders.push({ part: child, match: sub, by: found.by })
    } else if (child.type === 'entry' && found.child.type === 'entry') {
      used.add(found.child.entry.id)
      match.entries.push({ entry: found.child.entry, part: child, path: at, by: found.by })
    }
  }
  match.left = slotChildren(index, folder.id).filter((c) => !used.has(childId(c)))
  return match
}

/** Every entry pair of a match, nested books' too, in book order. */
export function matchedEntries(match: FolderMatch): EntryPair[] {
  return [...match.entries, ...match.folders.flatMap((f) => matchedEntries(f.match))]
}

/** A child of a matched folder the book does not have, with the folder it is in. */
export interface Leftover {
  child: LibraryChild
  folder: LibraryFolder
}

/** Every leftover of a match, nested books' too. */
export function matchLeftovers(match: FolderMatch): Leftover[] {
  return [
    ...match.left.map((child) => ({ child, folder: match.folder })),
    ...match.folders.flatMap((f) => matchLeftovers(f.match))
  ]
}

/** How many entries and folders a match adds, at any depth. */
export function addedCounts(match: FolderMatch): { entries: number; folders: number } {
  const counts = { entries: 0, folders: 0 }
  const countPart = (part: BookFolderPart): void => {
    for (const c of part.children) {
      if (c.type === 'folder') {
        counts.folders++
        countPart(c)
      } else {
        counts.entries++
      }
    }
  }
  const visit = (m: FolderMatch): void => {
    countPart({ ...m.part, children: m.added })
    for (const f of m.folders) visit(f.match)
  }
  visit(match)
  return counts
}

/**
 * The name a folder gets from the book that replaces it: the book's name
 * when the folder's name was its old book's, else the name it has (one the
 * user gave it).
 */
export function replacedFolderName(folder: LibraryFolder, part: BookFolderPart): string {
  return folder.book && folder.name === bookName(folder.book) ? part.name : folder.name
}

/**
 * The slots of the kept children of a folder after a replace: each keeps its
 * slot unless the book takes it; those then take the slots after the
 * highest (in the order given).
 */
export function keptSlots(bookSlots: readonly number[], kept: readonly number[]): number[] {
  const used = new Set(bookSlots)
  const stay = kept.map((slot) => {
    if (used.has(slot)) return undefined
    used.add(slot)
    return slot
  })
  const claim = slotClaimer(used)
  // A folder holds far fewer children than there are slots.
  return stay.map((slot) => slot ?? claim() ?? 0)
}

/** What becomes of a matched entry: a new title, and the replaced item with its history and links. */
export interface EntryReplace {
  type: 'entry'
  id: string
  /** A new title, when it followed the old label. */
  title?: string
  /** Absent when the entry is replaced in its tab (or not at all): only its place changes. */
  update?: LibraryEntryUpdate
}

/** What becomes of a matched subfolder: a new name, when it followed the old label. */
export interface FolderReplaceMatch {
  type: 'folder'
  id: string
  name?: string
}

/** The `replaceFolder` call (08 § Replacing a folder): main explodes the book again itself. */
export interface FolderReplaceInput {
  /** The decoded book (`blueprint_book` payload). */
  book: JsonObject
  /** The replaced folder's new name, when it followed the old label. */
  name?: string
  /** The library children book children replace, by the book child's path (`pathKey`). */
  matches: Record<string, EntryReplace | FolderReplaceMatch>
  /** Leftover entries and folders to delete (by id); every other leftover is kept. */
  remove: string[]
}

/** What `replaceFolder` did. */
export interface FolderReplaceResult {
  replaced: number
  added: number
  folders: number
  removed: number
  kept: number
  /** As in a book import (§ Import). */
  skipped: number
  moved: number
}

/**
 * The `replaceFolder` input for a match: each subfolder's new name, each
 * entry's change from `entry` (by the pair), and the leftovers to delete.
 */
export function replaceInput(
  book: JsonObject,
  match: FolderMatch,
  entry: (pair: EntryPair) => Omit<EntryReplace, 'type' | 'id'>,
  remove: Iterable<string>
): FolderReplaceInput {
  const matches: FolderReplaceInput['matches'] = {}
  const visit = (m: FolderMatch): void => {
    for (const pair of m.entries)
      matches[pathKey(pair.path)] = { type: 'entry', id: pair.entry.id, ...entry(pair) }
    for (const f of m.folders) {
      const name = replacedFolderName(f.match.folder, f.part)
      matches[pathKey(f.match.path)] = {
        type: 'folder',
        id: f.match.folder.id,
        ...(name === f.match.folder.name ? {} : { name })
      }
      visit(f.match)
    }
  }
  visit(match)
  const name = replacedFolderName(match.folder, match.part)
  return {
    book,
    ...(name === match.folder.name ? {} : { name }),
    matches,
    remove: [...remove]
  }
}
