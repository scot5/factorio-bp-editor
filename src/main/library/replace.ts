import {
  childId,
  explodeBook,
  isBookShell,
  keptSlots,
  libraryName,
  MAX_LIBRARY_ENTRIES,
  MAX_LIBRARY_FOLDERS,
  slotChildren,
  type BookChildPart,
  type BookFolderPart,
  type FolderReplaceInput,
  type FolderReplaceResult,
  type LibraryChild,
  type LibraryEntryUpdate,
  type LibraryFolder,
  type LibraryIndex
} from '@core/library'
import { pathKey } from '@core/model'
import { addBookEntry, addBookFolder, encodeBookEntry, planBook, type EntryWrite } from './books'
import { dropEntry, dropFolder, prepareUpdate } from './entries'
import { LibraryError } from './errors'

/**
 * Replacing a folder from a book (docs/spec/08-library.md § Replacing a
 * folder), in main: the book is exploded here again, and each of its children
 * either replaces the library child the renderer matched it with (checked:
 * same folder, same kind, used once) or is added. Leftovers are deleted when
 * asked, else kept, moved off the slots the book takes. Everything is planned
 * on the draft index first; the caller writes the files.
 */

export interface ReplacePlan {
  /** New entries' strings. */
  writes: EntryWrite[]
  /** Replaced entries' strings, histories and links. */
  updates: { id: string; input: LibraryEntryUpdate; links: string | null }[]
  /** Ids of deleted entries, whose files go. */
  removed: string[]
  result: FolderReplaceResult
}

const CHANGED = 'The folder changed since the book was pasted. Paste it again.'

class Planner {
  readonly plan: ReplacePlan
  private readonly used = new Set<string>()
  private readonly keys = new Set<string>()
  private readonly removing: Set<string>

  constructor(
    private readonly index: LibraryIndex,
    private readonly input: FolderReplaceInput,
    counts: { skipped: number; moved: number }
  ) {
    this.removing = new Set(input.remove)
    this.plan = {
      writes: [],
      updates: [],
      removed: [],
      result: { replaced: 0, added: 0, folders: 0, removed: 0, kept: 0, ...counts }
    }
  }

  /** Replaces `folder`'s book and children with `part`'s. */
  folder(folder: LibraryFolder, part: BookFolderPart, path: number[], name?: string): void {
    if (!isBookShell(part.book)) throw new LibraryError('The book’s description is too long.')
    const before = slotChildren(this.index, folder.id)
    folder.book = part.book
    if (name !== undefined) {
      const named = libraryName(name)
      if (named === null) throw new LibraryError('Names are 1 to 100 characters.')
      folder.name = named
    }
    for (const child of part.children) this.child(folder, child, [...path, child.slot])
    this.leftovers(
      before.filter((c) => !this.used.has(childId(c))),
      part.children.map((c) => c.slot)
    )
  }

  /** Every match was used and every deletion was a leftover: else the renderer saw another library. */
  finish(): void {
    for (const key of Object.keys(this.input.matches))
      if (!this.keys.has(key)) throw new LibraryError(CHANGED)
    if (this.removing.size) throw new LibraryError(CHANGED)
    if (this.index.entries.length > MAX_LIBRARY_ENTRIES)
      throw new LibraryError('The library is full.')
    if (this.index.folders.length > MAX_LIBRARY_FOLDERS)
      throw new LibraryError('There are too many folders.')
  }

  private child(folder: LibraryFolder, child: BookChildPart, path: number[]): void {
    const key = pathKey(path)
    const match = this.input.matches[key]
    const place = child.slotShell
      ? { slot: child.slot, slotShell: child.slotShell }
      : { slot: child.slot }
    if (!match) {
      this.add(folder, child, place)
      return
    }
    this.keys.add(key)
    if (this.used.has(match.id)) throw new LibraryError(CHANGED)
    this.used.add(match.id)
    if (child.type === 'folder') {
      const sub = this.index.folders.find((f) => f.id === match.id)
      if (match.type !== 'folder' || sub?.parent !== folder.id) throw new LibraryError(CHANGED)
      setPlace(sub, place)
      this.folder(sub, child, path, match.name)
      return
    }
    const entry = this.index.entries.find((e) => e.id === match.id)
    if (match.type !== 'entry' || entry?.folder !== folder.id || entry.kind !== child.kind)
      throw new LibraryError(CHANGED)
    setPlace(entry, place)
    if (match.title !== undefined) {
      const title = libraryName(match.title)
      if (title === null) throw new LibraryError('Names are 1 to 100 characters.')
      entry.title = title
    }
    if (match.update) {
      const links = prepareUpdate(this.index, entry, match.update)
      this.plan.updates.push({ id: entry.id, input: match.update, links })
    }
    this.plan.result.replaced++
  }

  private add(
    folder: LibraryFolder,
    child: BookChildPart,
    place: { slot: number; slotShell?: LibraryFolder['slotShell'] }
  ): void {
    if (child.type === 'entry') {
      const string = encodeBookEntry(child)
      const entry = addBookEntry(this.index, child, folder.id, place)
      this.plan.writes.push({ id: entry.id, string })
      this.plan.result.added++
      return
    }
    const book = planBook(child)
    addBookFolder(this.index, child, folder.id, place, book.strings, this.plan.writes)
    this.plan.result.added += book.entries
    this.plan.result.folders += book.folders
  }

  /** Deletes the leftovers asked for; the others keep their slot, or move off one the book took. */
  private leftovers(left: readonly LibraryChild[], bookSlots: readonly number[]): void {
    const kept: LibraryChild[] = []
    for (const child of left) {
      const id = childId(child)
      if (!this.removing.delete(id)) {
        kept.push(child)
        continue
      }
      const gone = child.type === 'folder' ? dropFolder(this.index, id) : dropEntry(this.index, id)
      this.plan.removed.push(...gone)
      this.plan.result.removed++
    }
    const slots = keptSlots(
      bookSlots,
      kept.map((c) => c.slot)
    )
    kept.forEach((child, i) => {
      const holder = child.type === 'folder' ? child.folder : child.entry
      if (holder.slot !== slots[i]) {
        holder.slot = slots[i]
        delete holder.slotShell
      }
    })
    this.plan.result.kept += kept.length
  }
}

/** Puts a matched child on the book child's slot, with its slot shell. */
function setPlace(
  holder: { slot?: number; slotShell?: LibraryFolder['slotShell'] },
  place: { slot: number; slotShell?: LibraryFolder['slotShell'] }
): void {
  holder.slot = place.slot
  if (place.slotShell) holder.slotShell = place.slotShell
  else delete holder.slotShell
}

/**
 * Plans `replaceFolder` on the draft `index` (changed in place). Throws a
 * `LibraryError` when the book or the matches do not fit the library as it is.
 */
export function planReplace(
  index: LibraryIndex,
  folder: LibraryFolder,
  input: FolderReplaceInput
): ReplacePlan {
  if (input.book['item'] !== 'blueprint-book')
    throw new LibraryError('That is not a blueprint book.')
  const { root, skipped, moved } = explodeBook(input.book)
  const planner = new Planner(index, input, { skipped, moved })
  planner.folder(folder, root, [], input.name)
  planner.finish()
  return planner.plan
}
