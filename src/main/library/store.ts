import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_LIBRARY_ENTRIES,
  MAX_LIBRARY_FOLDERS,
  canMoveFolder,
  emptyLibrary,
  folderSubtree,
  isLibraryId,
  libraryName,
  sanitizeLibraryIndex,
  searchDescription,
  type LibraryEntry,
  type LibraryEntryData,
  type LibraryEntryUpdate,
  type LibraryFolder,
  type LibraryIndex,
  type NewLibraryEntry
} from '@core/library'
import { readChatFile, type ChatFile } from '@core/agent'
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
    const entry = (await this.load()).entries.find((e) => e.id === id)
    if (!entry) throw new LibraryError('That library entry no longer exists.')
    let string: string
    try {
      string = await readFile(this.file(id, 'txt'), 'utf8')
    } catch {
      throw new LibraryError(`The library file of "${entry.title}" could not be read.`)
    }
    return { string, history: await this.readHistory(id) }
  }

  create(input: NewLibraryEntry): Promise<LibraryEntry> {
    return this.change(async (index) => {
      if (index.entries.length >= MAX_LIBRARY_ENTRIES)
        throw new LibraryError('The library is full.')
      const title = this.name(input.title)
      const folder = this.folderOf(index, input.folder)
      checkString(input.string)
      const now = new Date().toISOString()
      const entry: LibraryEntry = {
        id: randomUUID(),
        title,
        kind: input.kind,
        folder,
        createdAt: now,
        updatedAt: now,
        ...describe(input.description)
      }
      await this.write(this.file(entry.id, 'txt'), input.string)
      await this.writeHistory(entry.id, input.history)
      index.entries.push(entry)
      return entry
    })
  }

  /** Overwrites an entry's string (Save on a document from the library). */
  update(id: string, input: LibraryEntryUpdate): Promise<LibraryEntry> {
    return this.change(async (index) => {
      const entry = this.entry(index, id)
      checkString(input.string)
      await this.write(this.file(id, 'txt'), input.string)
      await this.writeHistory(id, input.history)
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

  moveEntry(id: string, folder: string | null): Promise<void> {
    return this.change((index) => {
      this.entry(index, id).folder = this.folderOf(index, folder)
    })
  }

  removeEntry(id: string): Promise<void> {
    return this.change(async (index) => {
      this.entry(index, id)
      index.entries = index.entries.filter((e) => e.id !== id)
      await this.removeFiles([id])
    })
  }

  createFolder(name: string, parent: string | null): Promise<LibraryFolder> {
    return this.change((index) => {
      if (index.folders.length >= MAX_LIBRARY_FOLDERS)
        throw new LibraryError('There are too many folders.')
      const folder: LibraryFolder = {
        id: randomUUID(),
        name: this.name(name),
        parent: this.folderOf(index, parent)
      }
      index.folders.push(folder)
      return folder
    })
  }

  renameFolder(id: string, name: string): Promise<void> {
    return this.change((index) => {
      this.folder(index, id).name = this.name(name)
    })
  }

  moveFolder(id: string, parent: string | null): Promise<void> {
    return this.change((index) => {
      const folder = this.folder(index, id)
      const target = this.folderOf(index, parent)
      if (!canMoveFolder(index, id, target))
        throw new LibraryError('A folder cannot move into itself.')
      folder.parent = target
    })
  }

  /** Deletes a folder, its subfolders and every entry in them. */
  removeFolder(id: string): Promise<void> {
    return this.change(async (index) => {
      this.folder(index, id)
      const gone = folderSubtree(index, id)
      const entries = index.entries.filter((e) => e.folder !== null && gone.has(e.folder))
      index.folders = index.folders.filter((f) => !gone.has(f.id))
      index.entries = index.entries.filter((e) => !entries.includes(e))
      await this.removeFiles(entries.map((e) => e.id))
    })
  }

  // ---------------------------------------------------------------------------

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

  private async removeFiles(ids: readonly string[]): Promise<void> {
    const files = ids.flatMap((id) =>
      ['txt', 'history.json', 'chat.json', 'sim.json'].map((ext) => this.file(id, ext))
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

function checkString(text: string): void {
  if (typeof text !== 'string' || !text.trim()) throw new LibraryError('Nothing to save.')
  if (text.length > MAX_ENTRY_BYTES) throw new LibraryError('The blueprint is too large to save.')
}

function describe(text: string | undefined): { description?: string } {
  const description = text === undefined ? undefined : searchDescription(text)
  return description === undefined ? {} : { description }
}
