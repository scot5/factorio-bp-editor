import { mkdir, readdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { decode } from '@core/codec'
import {
  explodeBook,
  isBookShell,
  MAX_LIBRARY_ENTRIES,
  MAX_LIBRARY_FOLDERS,
  nextFreeSlot,
  type BookConversion,
  type BookFolderPart,
  type LibraryEntry,
  type LibraryIndex
} from '@core/library'
import { readSimFile, SIM_FILE_VERSION, type SimFile } from '@core/sim'
import { LINKS_VERSION, readLinksFile, sourcesOf, type LinksFile } from '@core/subbp'
import { addBookFolder, planBook, type BookPlan, type EntryWrite } from './books'

/**
 * Converting book entries into folders, once, when the library is first read
 * (docs/spec/08-library.md § Folders and books, decided 2026-12-09).
 */

export interface ConversionIo {
  /** The library folder. */
  dir: string
  /** An entry file's path. */
  file(id: string, ext: string): string
  /** Writes a file atomically. */
  write(file: string, text: string): Promise<void>
}

interface Plan {
  entry: LibraryEntry
  root: BookFolderPart
  book: BookPlan
  sim: SimFile | null
  links: LinksFile | null
}

/**
 * Converts every book entry of `index` (changed in place) into a folder tree
 * in its place: same parent and slot, named by the entry's title. Writes the
 * new entry files; the caller then writes the index and runs `finish`, which
 * moves the old files into the backup folder (so a crash before the index is
 * written leaves the books as they were, to convert again). Null when there
 * are no books.
 */
export async function convertBookEntries(
  index: LibraryIndex,
  io: ConversionIo,
  now = new Date()
): Promise<{ report: BookConversion; finish: () => Promise<void> } | null> {
  const books = index.entries.filter((e) => e.kind === 'blueprint_book')
  if (!books.length) return null
  const before = JSON.stringify(index, null, 2)
  const plans = await Promise.all(books.map((entry) => planConversion(entry, io)))
  const backup = `backup-books-${now
    .toISOString()
    .replaceAll(':', '-')
    .replace(/\.\d+Z$/, 'Z')}`
  const report: BookConversion = { converted: [], failed: [], backup }
  const writes: { file: string; text: string }[] = []
  const done: string[] = []
  plans.forEach((plan, i) => {
    const entry = books[i]!
    if (plan && fits(index, plan)) {
      writes.push(...applyConversion(index, plan, io))
      report.converted.push(entry.title)
      done.push(entry.id)
    } else {
      report.failed.push(entry.title)
    }
  })
  if (done.length) {
    await mkdir(join(io.dir, backup), { recursive: true })
    await io.write(join(io.dir, backup, 'index.json'), before)
    await Promise.all(writes.map((w) => io.write(w.file, w.text)))
  }
  return { report, finish: () => moveFiles(io, done, join(io.dir, backup)) }
}

/** Reads and splits one book entry; null when its string is no readable book. */
async function planConversion(entry: LibraryEntry, io: ConversionIo): Promise<Plan | null> {
  try {
    const envelope = decode(await readFile(io.file(entry.id, 'txt'), 'utf8'))
    if (!('blueprint_book' in envelope)) return null
    const { root, skipped } = explodeBook(envelope.blueprint_book)
    // A slot the folders cannot hold would be lost: such a book stays a book.
    if (skipped || !shellsFit(root)) return null
    const [sim, links] = await Promise.all([
      readJson(io.file(entry.id, 'sim.json')).then((v) => {
        const read = readSimFile(v)
        return read.ok ? read.file : null
      }),
      readJson(io.file(entry.id, 'links.json')).then(readLinksFile)
    ])
    return { entry, root, book: planBook(root), sim, links }
  } catch {
    return null
  }
}

/** Whether every book of the tree may be kept as a folder's book (checked before the index changes). */
const shellsFit = (part: BookFolderPart): boolean =>
  isBookShell(part.book) && part.children.every((c) => c.type !== 'folder' || shellsFit(c))

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/** Whether the book's folders and entries fit the library's limits (the book entry goes). */
const fits = (index: LibraryIndex, plan: Plan): boolean =>
  index.entries.length - 1 + plan.book.entries <= MAX_LIBRARY_ENTRIES &&
  index.folders.length + plan.book.folders <= MAX_LIBRARY_FOLDERS

/** Replaces the book entry by its folder tree; the files to write. */
function applyConversion(
  index: LibraryIndex,
  plan: Plan,
  io: ConversionIo
): { file: string; text: string }[] {
  const { entry } = plan
  index.entries = index.entries.filter((e) => e.id !== entry.id)
  const entries: EntryWrite[] = []
  const paths = { map: new Map<string, string>(), at: [] }
  const slot = entry.slot ?? nextFreeSlot(index, entry.folder)
  const folder = addBookFolder(
    index,
    plan.root,
    entry.folder,
    { slot },
    plan.book.strings,
    entries,
    paths
  )
  folder.name = entry.title
  const writes = entries.map((w) => ({ file: io.file(w.id, 'txt'), text: w.string }))
  for (const [key, config] of Object.entries(plan.sim?.blueprints ?? {})) {
    const id = paths.map.get(key)
    if (!id) continue
    const file: SimFile = { version: SIM_FILE_VERSION, blueprints: { '': config } }
    writes.push({ file: io.file(id, 'sim.json'), text: JSON.stringify(file) })
  }
  for (const [key, instances] of Object.entries(plan.links?.instances ?? {})) {
    const id = paths.map.get(key)
    if (!id || !instances.length) continue
    const file: LinksFile = { version: LINKS_VERSION, instances: { '': instances } }
    writes.push({ file: io.file(id, 'links.json'), text: JSON.stringify(file) })
    const sources = new Set(sourcesOf(file.instances))
    const uses = index.entries
      .filter((e) => sources.has(e.id) && (e.kind === 'blueprint' || e.kind === 'variant'))
      .map((e) => e.id)
    const created = index.entries.find((e) => e.id === id)!
    if (uses.length) created.uses = uses
  }
  return writes
}

/** Moves every file of the converted entries into the backup folder. */
async function moveFiles(io: ConversionIo, ids: readonly string[], backup: string): Promise<void> {
  if (!ids.length) return
  const names = await readdir(join(io.dir, 'entries'))
  const prefixes = ids.map((id) => `${id}.`)
  const moving = names.filter((name) => prefixes.some((p) => name.startsWith(p)))
  await Promise.all(moving.map((name) => rename(join(io.dir, 'entries', name), join(backup, name))))
}
