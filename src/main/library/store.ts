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
  type BookFolderPart,
  type BookImport,
  type FolderBookChanges,
  type FolderTree,
  type FolderTreeChild,
  type LibraryChild,
  folderSubtree,
  isLibraryId,
  libraryName,
  nextFreeSlot,
  sanitizeLibraryIndex,
  searchDescription,
  type LibraryEntry,
  type LibraryEntryData,
  type LibraryEntryUpdate,
  type LibraryFolder,
  type LibraryIndex,
  type LibraryLinks,
  type LibraryVariantData,
  type LibraryVariantUpdate,
  type NewLibraryEntry,
  type NewLibraryVariant
} from '@core/library'
import { cycleMessage, LINKS_VERSION, MAX_LINKS_BYTES, readLinksFile, sourcesOf } from '@core/subbp'
import {
  emptyVariant,
  readVariantDef,
  readVariantFile,
  variantFile,
  type VariantDef
} from '@core/variants'
import { readChatFile, type ChatFile } from '@core/agent'
import { encode, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { HISTORY_FILE_VERSION, readHistoryFile } from '@core/edit'
import { MAX_SIM_FILE_BYTES, readSimFile, type SimFile, type SimRead } from '@core/sim'

/** The largest blueprint string an entry may hold (the decode limit of 02). */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024

export class LibraryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LibraryError'
  }
}

/**
 * The blueprint library on disk (docs/spec/08-library.md § Storage):
 * `index.json` plus one file per entry. The index is cached after the first
 * read; every change is written atomically, one at a time.
 */
export class LibraryStore {
  private index: LibraryIndex | null = null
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
      if (entry.kind === 'variant') throw new LibraryError('A variant has no blueprint string.')
      if (input.kind !== 'blueprint' && index.entries.some((e) => e.base === id))
        throw new LibraryError('This blueprint has variants, so it must stay a blueprint.')
      checkString(input.string)
      const links = linksText(input.links)
      const uses = usesOf(index, id, input.links)
      // Its own id is kept for this check, so a self-link is refused.
      for (const source of sourcesOf(input.links).includes(id) ? [id, ...uses] : uses) {
        const cycle = cycleMessage(index, id, source)
        if (cycle) throw new LibraryError(cycle)
      }
      await this.write(this.file(id, 'txt'), input.string)
      await this.writeHistory(id, input.history)
      await this.writeLinks(id, links)
      setUses(entry, uses)
      entry.kind = input.kind
      entry.updatedAt = new Date().toISOString()
      delete entry.description
      Object.assign(entry, describe(input.description))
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
      const gone = new Set([id, ...index.entries.filter((e) => e.base === id).map((e) => e.id)])
      index.entries = index.entries.filter((e) => !gone.has(e.id))
      await this.removeFiles([...gone])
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
    const plan = planImport(root)
    return this.change(async (index) => {
      const target = this.folderOf(index, parent)
      if (index.entries.length + plan.entries > MAX_LIBRARY_ENTRIES)
        throw new LibraryError('The library is full.')
      if (index.folders.length + plan.folders > MAX_LIBRARY_FOLDERS)
        throw new LibraryError('There are too many folders.')
      const writes: { id: string; string: string }[] = []
      const place = { slot: nextFreeSlot(index, target) }
      const folder = this.addFolder(index, root, target, place, plan.strings, writes)
      try {
        await Promise.all(writes.map((w) => this.write(this.file(w.id, 'txt'), w.string)))
      } catch (error) {
        await this.removeFiles(writes.map((w) => w.id))
        throw error
      }
      return { folder, folders: plan.folders, entries: plan.entries, skipped, moved }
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
      const gone = folderSubtree(index, id)
      const inside = (e: LibraryEntry): boolean => e.folder !== null && gone.has(e.folder)
      const bases = new Set(index.entries.filter(inside).map((e) => e.id))
      const entries = index.entries.filter(
        (e) => inside(e) || (e.base !== undefined && bases.has(e.base))
      )
      index.folders = index.folders.filter((f) => !gone.has(f.id))
      index.entries = index.entries.filter((e) => !entries.includes(e))
      await this.removeFiles(entries.map((e) => e.id))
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

  /**
   * Adds a book's folder tree to the index, and the entry files to write to
   * `writes` (written by the caller, so they go out together).
   */
  private addFolder(
    index: LibraryIndex,
    part: BookFolderPart,
    parent: string | null,
    place: { slot: number; slotShell?: JsonObject },
    strings: Map<object, string>,
    writes: { id: string; string: string }[]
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
      if (child.type === 'folder') {
        this.addFolder(index, child, folder.id, at, strings, writes)
        continue
      }
      const entry: LibraryEntry = {
        id: randomUUID(),
        title: child.title,
        kind: child.kind,
        folder: folder.id,
        ...at,
        createdAt: now,
        updatedAt: now,
        ...describe(child.description)
      }
      writes.push({ id: entry.id, string: strings.get(child)! })
      index.entries.push(entry)
    }
    return folder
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

  private async load(): Promise<LibraryIndex> {
    if (this.index) return this.index
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.dir, 'index.json'), 'utf8'))
      this.index = sanitizeLibraryIndex(raw)
    } catch {
      this.index = emptyLibrary() // missing or corrupt: an empty library
    }
    return this.index
  }

  /** Runs a change on a copy of the index, saves it, and keeps it only when both succeed. */
  private change<T>(run: (index: LibraryIndex) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const draft = structuredClone(await this.load())
      const result = await run(draft)
      await this.write(join(this.dir, 'index.json'), JSON.stringify(draft, null, 2))
      this.index = draft
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  private async write(file: string, text: string): Promise<void> {
    await mkdir(join(this.dir, 'entries'), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, text, 'utf8')
    await rename(temp, file)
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

/** The strings an import writes (encoded before it queues), and how many folders and entries it makes. */
function planImport(root: BookFolderPart): {
  strings: Map<object, string>
  folders: number
  entries: number
} {
  const plan = { strings: new Map<object, string>(), folders: 0, entries: 0 }
  const visit = (part: BookFolderPart): void => {
    plan.folders++
    for (const child of part.children) {
      if (child.type === 'folder') {
        visit(child)
        continue
      }
      const string = encode({ [child.kind]: child.item } as BlueprintEnvelope)
      if (string.length > MAX_ENTRY_BYTES)
        throw new LibraryError(`"${child.title}" is too large to save.`)
      plan.strings.set(child, string)
      plan.entries++
    }
  }
  visit(root)
  return plan
}

function checkString(text: string): void {
  if (typeof text !== 'string' || !text.trim()) throw new LibraryError('Nothing to save.')
  if (text.length > MAX_ENTRY_BYTES) throw new LibraryError('The blueprint is too large to save.')
}

/**
 * The links file to write for an entry's instances, or null when it has none.
 * A malformed or oversized one is refused.
 */
function linksText(links: LibraryLinks | undefined): string | null {
  if (links === undefined) return null
  const file = readLinksFile({ version: LINKS_VERSION, instances: links })
  if (!file) throw new LibraryError('The sub-blueprint links could not be saved.')
  for (const [key, list] of Object.entries(file.instances))
    if (!list.length) delete file.instances[key]
  if (!Object.keys(file.instances).length) return null
  const text = JSON.stringify(file)
  if (text.length > MAX_LINKS_BYTES)
    throw new LibraryError('The sub-blueprint links are too large to save.')
  return text
}

/**
 * The entries an entry's instances come from, computed here rather than
 * trusted from the renderer: only blueprints and variants that exist, and
 * never the entry itself.
 */
function usesOf(index: LibraryIndex, id: string, links: LibraryLinks | undefined): string[] {
  const sources = new Set(sourcesOf(links))
  sources.delete(id)
  return index.entries
    .filter((e) => sources.has(e.id) && (e.kind === 'blueprint' || e.kind === 'variant'))
    .map((e) => e.id)
}

function setUses(entry: LibraryEntry, uses: readonly string[]): void {
  if (uses.length) entry.uses = [...uses]
  else delete entry.uses
}

function describe(text: string | undefined): { description?: string } {
  const description = text === undefined ? undefined : searchDescription(text)
  return description === undefined ? {} : { description }
}
