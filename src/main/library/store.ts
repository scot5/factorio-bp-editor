import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_LIBRARY_ENTRIES,
  MAX_LIBRARY_FOLDERS,
  MAX_VARIANTS_PER_BASE,
  canMoveFolder,
  editBookShell,
  emptyLibrary,
  explodeBook,
  isBookShell,
  placeInSlot,
  slotChildren,
  type BookConversion,
  type BookImport,
  type FolderBookChanges,
  type FolderReplaceInput,
  type FolderReplaceResult,
  type FolderTree,
  type FolderTreeChild,
  type LibraryChild,
  isLibraryId,
  libraryName,
  nextFreeSlot,
  sanitizeLibraryIndex,
  type LibraryEntry,
  type LibraryEntryData,
  type LibraryEntryUpdate,
  type LibraryFolder,
  type LibraryIndex,
  type LibraryVariantData,
  type LibraryVariantUpdate,
  type NewLibraryEntry,
  type NewLibraryVariant
} from '@core/library'
import { MAX_LINKS_BYTES, readLinksFile } from '@core/subbp'
import {
  emptyVariant,
  readVariantDef,
  readVariantFile,
  variantFile,
  type VariantDef
} from '@core/variants'
import { readChatFile, type ChatFile } from '@core/agent'
import type { JsonObject } from '@core/codec'
import { HISTORY_FILE_VERSION, readHistoryFile } from '@core/edit'
import { MAX_SIM_FILE_BYTES, readSimFile, type SimFile, type SimRead } from '@core/sim'

import { LibraryError } from './errors'
import { addBookFolder, planBook } from './books'
import { convertBookEntries } from './convert'
import { planReplace } from './replace'
import {
  checkString,
  describe,
  dropEntry,
  dropFolder,
  linksText,
  prepareUpdate,
  setUses,
  usesOf
} from './entries'

export { LibraryError, MAX_ENTRY_BYTES } from './errors'

/**
 * The blueprint library on disk (docs/spec/08-library.md § Storage):
 * `index.json` plus one file per entry. The index is cached after the first
 * read; every change is written atomically, one at a time.
 */
export class LibraryStore {
  private index: LibraryIndex | null = null
  private loading: Promise<LibraryIndex> | null = null
  /** What converting book entries did at load, until the renderer takes it. */
  private conversion: BookConversion | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string) {}

  async list(): Promise<LibraryIndex> {
    return structuredClone(await this.load())
  }

  /** The blueprint string of an entry, and its undo history when one was saved and parses. */
  async read(id: string): Promise<LibraryEntryData> {
    const entry = this.entry(await this.load(), id)
    if (entry.kind === 'variant') throw new LibraryError('A variant has no blueprint string.')
    // After any change in progress, so a read never mixes an old string with new links.
    await this.queue
    return {
      string: await this.readString(entry),
      history: await this.readHistory(id),
      ...(await this.readLinks(entry))
    }
  }

  /**
   * A variant's definition and history, with its base's string to resolve it
   * from (docs/spec/10-variants.md § Library). A broken file is reported.
   */
  async readVariant(id: string): Promise<LibraryVariantData> {
    const index = await this.load()
    const entry = this.variant(index, id)
    const base = this.entry(index, entry.base ?? '')
    let text: string
    try {
      text = await readFile(this.file(id, 'variant.json'), 'utf8')
    } catch {
      text = ''
    }
    const variant = readVariantFile(text)
    if (variant?.base !== base.id)
      throw new LibraryError(`The variant file of "${entry.title}" could not be read.`)
    return {
      variant,
      history: await this.readHistory(id),
      base: { id: base.id, title: base.title, string: await this.readString(base) }
    }
  }

  create(input: NewLibraryEntry): Promise<LibraryEntry> {
    return this.change(async (index) => {
      if (index.entries.length >= MAX_LIBRARY_ENTRIES)
        throw new LibraryError('The library is full.')
      const title = this.name(input.title)
      const folder = this.folderOf(index, input.folder)
      checkString(input.string)
      const links = linksText(input.links)
      const now = new Date().toISOString()
      const entry: LibraryEntry = {
        id: randomUUID(),
        title,
        kind: input.kind,
        folder,
        slot: nextFreeSlot(index, folder),
        createdAt: now,
        updatedAt: now,
        ...describe(input.description)
      }
      // A new entry has no users yet, so it cannot close a cycle.
      setUses(entry, usesOf(index, entry.id, input.links))
      await this.write(this.file(entry.id, 'txt'), input.string)
      await this.writeHistory(entry.id, input.history)
      await this.writeLinks(entry.id, links)
      index.entries.push(entry)
      return entry
    })
  }

  /** A new variant of a blueprint entry, with nothing set yet (10 § Library). */
  createVariant(input: NewLibraryVariant): Promise<LibraryEntry> {
    return this.change(async (index) => {
      if (index.entries.length >= MAX_LIBRARY_ENTRIES)
        throw new LibraryError('The library is full.')
      const base = this.entry(index, input.base)
      if (base.kind !== 'blueprint') throw new LibraryError('Only a blueprint can have variants.')
      if (index.entries.filter((e) => e.base === base.id).length >= MAX_VARIANTS_PER_BASE)
        throw new LibraryError('This blueprint has too many variants.')
      const title = this.name(input.title)
      const now = new Date().toISOString()
      const entry: LibraryEntry = {
        id: randomUUID(),
        title,
        kind: 'variant',
        base: base.id,
        folder: base.folder,
        createdAt: now,
        updatedAt: now
      }
      await this.write(this.file(entry.id, 'variant.json'), JSON.stringify(emptyVariant(base.id)))
      index.entries.push(entry)
      return entry
    })
  }

  /** Overwrites a variant's definition (Save on a variant document). */
  updateVariant(id: string, input: LibraryVariantUpdate): Promise<LibraryEntry> {
    const variant = readVariantDef(input.variant)
    if (!variant) return Promise.reject(new LibraryError('The variant could not be saved.'))
    const text = variantFile(variant)
    if (text === null) return Promise.reject(new LibraryError('The variant is too large to save.'))
    return this.change(async (index) => {
      const entry = this.variant(index, id)
      if (variant.base !== entry.base) throw new LibraryError('A variant cannot change its base.')
      await this.write(this.file(id, 'variant.json'), text)
      await this.writeHistory(id, input.history)
      entry.updatedAt = new Date().toISOString()
      delete entry.description
      Object.assign(entry, describe(input.description))
      return { ...entry }
    })
  }

  /** Overwrites an entry's string (Save on a document from the library). */
  update(id: string, input: LibraryEntryUpdate): Promise<LibraryEntry> {
    return this.change(async (index) => {
      const entry = this.entry(index, id)
      const links = prepareUpdate(index, entry, input)
      await this.writeEntry(id, input, links)
      return { ...entry }
    })
  }

  /** The entry's saved agent chat, or null when none was saved or it does not parse. */
  async readChat(id: string): Promise<ChatFile | null> {
    if (!(await this.load()).entries.some((e) => e.id === id))
      throw new LibraryError('That library entry no longer exists.')
    try {
      return readChatFile(JSON.parse(await readFile(this.file(id, 'chat.json'), 'utf8')))
    } catch {
      return null
    }
  }

  /** Saves an entry's agent chat (08 § Agent chat); a malformed one is refused. */
  writeChat(id: string, value: unknown): Promise<void> {
    const chat = readChatFile(value)
    if (!chat) return Promise.reject(new LibraryError('The chat could not be saved.'))
    // Through the queue, so it never races a removal of the entry.
    return this.change(async (index) => {
      this.entry(index, id)
      await this.write(this.file(id, 'chat.json'), JSON.stringify(chat))
    })
  }

  /**
   * The entry's debug config (09 § Persistence): null when none was saved;
   * a broken file is reported, not thrown, and is kept until the next write.
   */
  async readSim(id: string): Promise<SimRead> {
    if (!(await this.load()).entries.some((e) => e.id === id))
      throw new LibraryError('That library entry no longer exists.')
    let text: string
    try {
      text = await readFile(this.file(id, 'sim.json'), 'utf8')
    } catch {
      return { file: null }
    }
    if (text.length > MAX_SIM_FILE_BYTES) return { file: null, broken: 'The file is too large.' }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return { file: null, broken: 'The file is not JSON.' }
    }
    const read = readSimFile(json)
    return read.ok ? { file: read.file } : { file: null, broken: read.message }
  }

  /** Saves an entry's debug config; a malformed or oversized one is refused. */
  writeSim(id: string, value: unknown): Promise<void> {
    const read = readSimFile(value)
    if (!read.ok) return Promise.reject(new LibraryError('The debug config could not be saved.'))
    const text = JSON.stringify(read.file satisfies SimFile)
    if (text.length > MAX_SIM_FILE_BYTES)
      return Promise.reject(new LibraryError('The debug config is too large to save.'))
    return this.change(async (index) => {
      this.entry(index, id)
      await this.write(this.file(id, 'sim.json'), text)
    })
  }

  renameEntry(id: string, title: string): Promise<void> {
    return this.change((index) => {
      this.entry(index, id).title = this.name(title)
    })
  }

  /**
   * Moves an entry, and its variants with it; a variant cannot move on its own.
   * With `slot`, it takes that slot in the folder (08 § Folders and books),
   * also within its own folder; without, the slot after the highest.
   */
  moveEntry(id: string, folder: string | null, slot?: number): Promise<void> {
    return this.change((index) => {
      const entry = this.entry(index, id)
      if (entry.kind === 'variant') throw new LibraryError('A variant moves with its base.')
      const target = this.folderOf(index, folder)
      if (!this.place(index, target, entry, slot)) return
      for (const e of index.entries) if (e.id === id || e.base === id) e.folder = target
    })
  }

  /** Deletes an entry, and its variants with it (10 § Library). */
  removeEntry(id: string): Promise<void> {
    return this.change(async (index) => {
      this.entry(index, id)
      await this.removeFiles(dropEntry(index, id))
    })
  }

  createFolder(name: string, parent: string | null): Promise<LibraryFolder> {
    return this.change((index) => {
      if (index.folders.length >= MAX_LIBRARY_FOLDERS)
        throw new LibraryError('There are too many folders.')
      const target = this.folderOf(index, parent)
      const folder: LibraryFolder = {
        id: randomUUID(),
        name: this.name(name),
        parent: target,
        slot: nextFreeSlot(index, target)
      }
      index.folders.push(folder)
      return folder
    })
  }

  /** Renames a folder; a folder with a book gets the name as the book's label too. */
  renameFolder(id: string, name: string): Promise<void> {
    return this.change((index) => {
      const folder = this.folder(index, id)
      folder.name = this.name(name)
      if (folder.book) folder.book = editBookShell(folder.book, folder.name, { label: folder.name })
    })
  }

  /** Moves a folder, as `moveEntry`; never into itself or below it. */
  moveFolder(id: string, parent: string | null, slot?: number): Promise<void> {
    return this.change((index) => {
      const folder = this.folder(index, id)
      const target = this.folderOf(index, parent)
      if (!canMoveFolder(index, id, target))
        throw new LibraryError('A folder cannot move into itself.')
      if (this.place(index, target, folder, slot)) folder.parent = target
    })
  }

  /**
   * Sets a folder's description, icons or active slot (08 § Folders and
   * books); a folder without a book gets one.
   */
  setFolderBook(id: string, changes: FolderBookChanges): Promise<LibraryFolder> {
    return this.change((index) => {
      const folder = this.folder(index, id)
      const book = editBookShell(folder.book, folder.name, { ...changes, label: undefined })
      if (!isBookShell(book)) throw new LibraryError('The description is too long.')
      folder.book = book
      return { ...folder }
    })
  }

  /**
   * Imports a book as a folder tree at the end of `parent` (08 § Folders and
   * books): a folder per book, an entry per item, with their slots.
   */
  async importBook(parent: string | null, book: JsonObject): Promise<BookImport> {
    if (book['item'] !== 'blueprint-book') throw new LibraryError('That is not a blueprint book.')
    const { root, skipped, moved } = explodeBook(book)
    const plan = planBook(root)
    return this.change(async (index) => {
      const target = this.folderOf(index, parent)
      if (index.entries.length + plan.entries > MAX_LIBRARY_ENTRIES)
        throw new LibraryError('The library is full.')
      if (index.folders.length + plan.folders > MAX_LIBRARY_FOLDERS)
        throw new LibraryError('There are too many folders.')
      const writes: { id: string; string: string }[] = []
      const place = { slot: nextFreeSlot(index, target) }
      const folder = addBookFolder(index, root, target, place, plan.strings, writes)
      try {
        await Promise.all(writes.map((w) => this.write(this.file(w.id, 'txt'), w.string)))
      } catch (error) {
        await this.removeFiles(writes.map((w) => w.id))
        throw error
      }
      return { folder, folders: plan.folders, entries: plan.entries, skipped, moved }
    })
  }

  /**
   * Replaces a folder from a book (08 § Replacing a folder): matched children
   * get the book's items (and slots), the rest of the book is added, and the
   * leftovers asked for are deleted, all in one change.
   */
  replaceFolder(id: string, input: FolderReplaceInput): Promise<FolderReplaceResult> {
    let removed: string[] = []
    const undo: (() => Promise<void>)[] = []
    const result = this.change(
      async (index) => {
        const plan = planReplace(index, this.folder(index, id), input)
        // Anything written before a failure (or a failed index write) is put back.
        undo.push(() => this.removeFiles(plan.writes.map((w) => w.id)))
        const saved = await Promise.all(plan.updates.map((u) => this.entryFiles(u.id)))
        undo.push(async () => {
          await Promise.allSettled(saved.map((files) => this.restoreFiles(files)))
        })
        // Every write settles before a failure is thrown, so none lands after the undo.
        await settled([
          ...plan.writes.map((w) => this.write(this.file(w.id, 'txt'), w.string)),
          ...plan.updates.map((u) => this.writeEntry(u.id, u.input, u.links))
        ])
        removed = plan.removed
        return plan.result
      },
      async () => {
        await Promise.allSettled(undo.map((step) => step()))
      }
    )
    // Deleted entries' files go only once the index no longer lists them.
    return result.then(async (value) => {
      await this.removeFiles(removed).catch(() => undefined)
      return value
    })
  }

  /** A folder with its subfolders, and every entry's string and variants, to export (08 § Folders and books). */
  async readFolderTree(id: string): Promise<FolderTree> {
    await this.queue
    const index = await this.load()
    this.folder(index, id)
    const { tree, unreadable } = await this.treeOf(index, id)
    return unreadable.length ? { ...tree, unreadable } : tree
  }

  /** Deletes a folder, its subfolders and every entry in them. */
  removeFolder(id: string): Promise<void> {
    return this.change(async (index) => {
      this.folder(index, id)
      await this.removeFiles(dropFolder(index, id))
    })
  }

  // ---------------------------------------------------------------------------

  /**
   * Gives a child a slot in `target`: `slot`, shifting the others, or the slot
   * after the highest. False when it already is in `target` and no slot is given.
   */
  private place(
    index: LibraryIndex,
    target: string | null,
    child: LibraryFolder | LibraryEntry,
    slot: number | undefined
  ): boolean {
    const current = 'parent' in child ? child.parent : child.folder
    if (slot === undefined) {
      if (current === target) return false
      child.slot = nextFreeSlot(index, target)
    } else if (!placeInSlot(index, target, child, slot)) {
      throw new LibraryError('That folder has no free slot there.')
    }
    if (current !== target) delete child.slotShell
    return true
  }

  /** A folder's tree for export, and the titles of what could not be read. */
  private async treeOf(
    index: LibraryIndex,
    id: string
  ): Promise<{ tree: FolderTree; unreadable: string[] }> {
    const folder = this.folder(index, id)
    const parts = await Promise.all(
      slotChildren(index, id).map((child) => this.treeChild(index, child))
    )
    return {
      tree: {
        name: folder.name,
        ...(folder.book ? { book: folder.book } : {}),
        children: parts.flatMap((p) => (p.child ? [p.child] : []))
      },
      unreadable: parts.flatMap((p) => p.unreadable)
    }
  }

  private async treeChild(
    index: LibraryIndex,
    child: LibraryChild
  ): Promise<{ child?: FolderTreeChild; unreadable: string[] }> {
    const holder = child.type === 'folder' ? child.folder : child.entry
    const place = holder.slotShell
      ? { slot: child.slot, slotShell: holder.slotShell }
      : { slot: child.slot }
    if (child.type === 'folder') {
      const sub = await this.treeOf(index, child.folder.id)
      return { child: { ...place, kind: 'folder', folder: sub.tree }, unreadable: sub.unreadable }
    }
    const entry = child.entry
    if (entry.kind === 'variant' || entry.kind === 'blueprint_book') return { unreadable: [] }
    const ofEntry = index.entries.filter((e) => e.base === entry.id)
    const [string, defs] = await Promise.all([
      this.readString(entry).catch(() => null),
      Promise.all(ofEntry.map((v) => this.readVariantOf(v.id)))
    ])
    if (string === null) return { unreadable: [entry.title] }
    const variants: { title: string; variant: VariantDef }[] = []
    const unreadable: string[] = []
    ofEntry.forEach((v, i) => {
      const variant = defs[i]
      if (variant?.base === entry.id) variants.push({ title: v.title, variant })
      else unreadable.push(v.title)
    })
    const item = { ...place, kind: entry.kind, title: entry.title, string, variants }
    return { child: item, unreadable }
  }

  private async readVariantOf(id: string): Promise<VariantDef | null> {
    try {
      return readVariantFile(await readFile(this.file(id, 'variant.json'), 'utf8'))
    } catch {
      return null
    }
  }

  private load(): Promise<LibraryIndex> {
    if (this.index) return Promise.resolve(this.index)
    this.loading ??= this.readIndex().then((index) => (this.index = index))
    return this.loading
  }

  private async readIndex(): Promise<LibraryIndex> {
    let index: LibraryIndex
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.dir, 'index.json'), 'utf8'))
      index = sanitizeLibraryIndex(raw)
    } catch {
      return emptyLibrary() // missing or corrupt: an empty library
    }
    return this.convertBooks(index)
  }

  /**
   * Book entries become folders, once (08 § Folders and books). Runs on a copy:
   * when anything fails, the index stays as it was, books included.
   */
  private async convertBooks(index: LibraryIndex): Promise<LibraryIndex> {
    const draft = structuredClone(index)
    const io = {
      dir: this.dir,
      file: (id: string, ext: string) => this.file(id, ext),
      write: (file: string, text: string) => this.write(file, text)
    }
    let conversion: Awaited<ReturnType<typeof convertBookEntries>>
    try {
      conversion = await convertBookEntries(draft, io)
      if (!conversion) return index
      if (conversion.report.converted.length)
        await this.write(join(this.dir, 'index.json'), JSON.stringify(draft, null, 2))
    } catch (error) {
      // Nothing changed for the user: every book stays a book.
      console.error('Converting book entries into folders failed:', error)
      const books = index.entries.filter((e) => e.kind === 'blueprint_book')
      this.conversion = { converted: [], failed: books.map((e) => e.title), backup: '' }
      return index
    }
    // The new index holds from here; old files left behind are only clutter.
    const report = conversion.report
    this.conversion = report
    if (!report.converted.length) return index
    try {
      await conversion.finish()
    } catch (error) {
      console.error('Moving the old book files to the backup failed:', error)
      report.movedOld = false
    }
    return draft
  }

  /** What converting book entries did, once; null when nothing was converted or tried. */
  async takeConversion(): Promise<BookConversion | null> {
    await this.load()
    const report = this.conversion
    this.conversion = null
    return report
  }

  /** Runs a change on a copy of the index, saves it, and keeps it only when both succeed. */
  private change<T>(
    run: (index: LibraryIndex) => T | Promise<T>,
    undo?: () => Promise<void>
  ): Promise<T> {
    const next = this.queue.then(async () => {
      const draft = structuredClone(await this.load())
      try {
        const result = await run(draft)
        await this.write(join(this.dir, 'index.json'), JSON.stringify(draft, null, 2))
        this.index = draft
        return result
      } catch (error) {
        await undo?.()
        throw error
      }
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  private async write(file: string, text: string): Promise<void> {
    await mkdir(join(this.dir, 'entries'), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, text, 'utf8')
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
  }

  /** Writes an updated entry's string, history and links. */
  private async writeEntry(
    id: string,
    input: LibraryEntryUpdate,
    links: string | null
  ): Promise<void> {
    await this.write(this.file(id, 'txt'), input.string)
    await this.writeHistory(id, input.history)
    await this.writeLinks(id, links)
  }

  /** The files `writeEntry` overwrites, as they are now (null: none), to put back on a failure. */
  private async entryFiles(id: string): Promise<[string, string | null][]> {
    const files = ['txt', 'history.json', 'links.json'].map((ext) => this.file(id, ext))
    return Promise.all(
      files.map(async (file): Promise<[string, string | null]> => {
        try {
          return [file, await readFile(file, 'utf8')]
        } catch {
          return [file, null]
        }
      })
    )
  }

  /** Puts files back as they were; each is tried, and the first failure thrown. */
  private async restoreFiles(files: readonly [string, string | null][]): Promise<void> {
    await settled(
      files.map(([file, text]) =>
        text === null ? rm(file, { force: true }) : this.write(file, text)
      )
    )
  }

  /** Writes the history next to the string; none (or a malformed one) removes the old file. */
  private async writeHistory(id: string, value: unknown): Promise<void> {
    const history = value === undefined ? null : readHistoryFile(value)
    if (history) {
      const file = { version: HISTORY_FILE_VERSION, history }
      await this.write(this.file(id, 'history.json'), JSON.stringify(file))
    } else {
      await rm(this.file(id, 'history.json'), { force: true })
    }
  }

  private async readHistory(id: string): Promise<LibraryEntryData['history']> {
    try {
      return readHistoryFile(JSON.parse(await readFile(this.file(id, 'history.json'), 'utf8')))
    } catch {
      return null // none saved, or unreadable: open with an empty history
    }
  }

  /** Writes the links file; none removes the old one (an entry without instances has no file). */
  private async writeLinks(id: string, text: string | null): Promise<void> {
    if (text === null) await rm(this.file(id, 'links.json'), { force: true })
    else await this.write(this.file(id, 'links.json'), text)
  }

  /** An entry's instances; a broken file is reported, and the entry opens without links. */
  private async readLinks(
    entry: LibraryEntry
  ): Promise<Pick<LibraryEntryData, 'links' | 'linksBroken'>> {
    const broken = {
      links: null,
      linksBroken: `The sub-blueprint links of "${entry.title}" could not be read, so it opens without them.`
    }
    let text: string
    try {
      text = await readFile(this.file(entry.id, 'links.json'), 'utf8')
    } catch (error) {
      // No file: no instances. Any other failure is reported.
      return (error as { code?: unknown }).code === 'ENOENT' ? { links: null } : broken
    }
    if (text.length > MAX_LINKS_BYTES) return broken
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return broken
    }
    const file = readLinksFile(json)
    return file ? { links: file.instances } : broken
  }

  private async removeFiles(ids: readonly string[]): Promise<void> {
    const files = ids.flatMap((id) =>
      ['txt', 'variant.json', 'history.json', 'chat.json', 'sim.json', 'links.json'].map((ext) =>
        this.file(id, ext)
      )
    )
    await Promise.all(files.map((file) => rm(file, { force: true })))
  }

  private file(id: string, ext: string): string {
    if (!isLibraryId(id)) throw new LibraryError('Not a library id.')
    return join(this.dir, 'entries', `${id}.${ext}`)
  }

  private name(value: string): string {
    const name = libraryName(value)
    if (name === null) throw new LibraryError('Names are 1 to 100 characters.')
    return name
  }

  private async readString(entry: LibraryEntry): Promise<string> {
    try {
      return await readFile(this.file(entry.id, 'txt'), 'utf8')
    } catch {
      throw new LibraryError(`The library file of "${entry.title}" could not be read.`)
    }
  }

  private variant(index: LibraryIndex, id: string): LibraryEntry {
    const entry = this.entry(index, id)
    if (entry.kind !== 'variant') throw new LibraryError('That entry is not a variant.')
    return entry
  }

  private entry(index: LibraryIndex, id: string): LibraryEntry {
    const entry = index.entries.find((e) => e.id === id)
    if (!entry) throw new LibraryError('That library entry no longer exists.')
    return entry
  }

  private folder(index: LibraryIndex, id: string): LibraryFolder {
    const folder = index.folders.find((f) => f.id === id)
    if (!folder) throw new LibraryError('That folder no longer exists.')
    return folder
  }

  private folderOf(index: LibraryIndex, id: string | null): string | null {
    return id === null ? null : this.folder(index, id).id
  }
}

/** Waits for every promise to settle, then throws the first failure, if any. */
async function settled(promises: readonly Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(promises)).find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
}
