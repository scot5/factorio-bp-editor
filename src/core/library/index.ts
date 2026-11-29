import { z } from 'zod'
import type { RootKind } from '../codec'
import type { History, HistoryFile } from '../edit'

/**
 * The blueprint library's index (docs/spec/08-library.md § Storage): folders
 * and entry metadata. Pure rules shared by main (sanitising what is on disk,
 * applying changes) and the renderer (tree, search).
 */

export const LIBRARY_VERSION = 1
export const MAX_LIBRARY_ENTRIES = 10_000
export const MAX_LIBRARY_FOLDERS = 1_000
export const MAX_NAME_LENGTH = 100
export const MAX_DESCRIPTION_LENGTH = 500

const ID = /^[0-9a-f-]{36}$/

/** Whether `id` is a library id (a UUID), safe to build a file name from. */
export const isLibraryId = (id: unknown): id is string => typeof id === 'string' && ID.test(id)

const ROOT_KINDS = [
  'blueprint',
  'blueprint_book',
  'deconstruction_planner',
  'upgrade_planner'
] as const

const id = z.string().regex(ID)
const name = z.string().trim().min(1).max(MAX_NAME_LENGTH)

const FolderSchema = z.object({ id, name, parent: id.nullable() })
const EntrySchema = z.object({
  id,
  title: name,
  kind: z.enum(ROOT_KINDS),
  folder: id.nullable(),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional()
})

export type LibraryFolder = z.infer<typeof FolderSchema>
export type LibraryEntry = z.infer<typeof EntrySchema> & { kind: RootKind }

export interface LibraryIndex {
  version: typeof LIBRARY_VERSION
  folders: LibraryFolder[]
  entries: LibraryEntry[]
}

export const emptyLibrary = (): LibraryIndex => ({
  version: LIBRARY_VERSION,
  folders: [],
  entries: []
})

/** A trimmed name within limits, or null. */
export function libraryName(value: unknown): string | null {
  const parsed = name.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * Keeps the valid parts of an untrusted index: well-formed folders and entries
 * (first of duplicate ids), within the limits. A folder or entry whose folder
 * is missing moves to the root, and folder cycles are broken at the root.
 */
export function sanitizeLibraryIndex(value: unknown): LibraryIndex {
  const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const pick = <T extends { id: string }>(
    list: unknown,
    schema: z.ZodType<T>,
    max: number
  ): T[] => {
    const seen = new Set<string>()
    const out: T[] = []
    for (const item of Array.isArray(list) ? list : []) {
      const parsed = schema.safeParse(item)
      if (!parsed.success || seen.has(parsed.data.id)) continue
      seen.add(parsed.data.id)
      out.push(parsed.data)
      if (out.length >= max) break
    }
    return out
  }
  const folders = pick(record['folders'], FolderSchema, MAX_LIBRARY_FOLDERS)
  const entries = pick(record['entries'], EntrySchema, MAX_LIBRARY_ENTRIES) as LibraryEntry[]
  const ids = new Set(folders.map((f) => f.id))
  for (const f of folders)
    if (f.parent !== null && (!ids.has(f.parent) || inCycle(folders, f))) f.parent = null
  for (const e of entries) if (e.folder !== null && !ids.has(e.folder)) e.folder = null
  return { version: LIBRARY_VERSION, folders, entries }
}

function inCycle(folders: readonly LibraryFolder[], start: LibraryFolder): boolean {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const seen = new Set<string>([start.id])
  let parent = start.parent
  while (parent !== null) {
    if (seen.has(parent)) return true
    seen.add(parent)
    parent = byId.get(parent)?.parent ?? null
  }
  return false
}

/** The folder and every folder inside it, at any depth. */
export function folderSubtree(index: LibraryIndex, folderId: string): Set<string> {
  const out = new Set<string>([folderId])
  let grew = true
  while (grew) {
    grew = false
    for (const f of index.folders)
      if (f.parent !== null && out.has(f.parent) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
  }
  return out
}

/** Whether a folder may move into `target` (null: the root): never into itself or below it. */
export function canMoveFolder(
  index: LibraryIndex,
  folderId: string,
  target: string | null
): boolean {
  return target === null || !folderSubtree(index, folderId).has(target)
}

/** The names from the root down to the folder ("Trains › Stations"); '' for the root. */
export function folderPath(index: LibraryIndex, folderId: string | null): string {
  const byId = new Map(index.folders.map((f) => [f.id, f]))
  const names: string[] = []
  const seen = new Set<string>()
  let at = folderId === null ? undefined : byId.get(folderId)
  while (at && !seen.has(at.id)) {
    seen.add(at.id)
    names.unshift(at.name)
    at = at.parent === null ? undefined : byId.get(at.parent)
  }
  return names.join(' › ')
}

/**
 * Entries holding every word of `query` (case-insensitive) in their title,
 * description or folder path, newest first. Empty for an empty query.
 */
export function searchLibrary(index: LibraryIndex, query: string): LibraryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return index.entries
    .filter((e) => {
      const text = [e.title, e.description ?? '', folderPath(index, e.folder)]
        .join('\n')
        .toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .toSorted(newestFirst)
}

/** A folder's contents for the tree: subfolders by name, then entries newest first. */
export function folderChildren(
  index: LibraryIndex,
  parent: string | null
): { folders: LibraryFolder[]; entries: LibraryEntry[] } {
  return {
    folders: index.folders
      .filter((f) => f.parent === parent)
      .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    entries: index.entries.filter((e) => e.folder === parent).toSorted(newestFirst)
  }
}

/** How many entries a folder holds, at any depth (for the delete confirmation). */
export function folderEntryCount(index: LibraryIndex, folderId: string): number {
  const tree = folderSubtree(index, folderId)
  return index.entries.filter((e) => e.folder !== null && tree.has(e.folder)).length
}

/** Sort order of entries: last saved first, then by title. */
export const newestFirst = (a: LibraryEntry, b: LibraryEntry): number =>
  b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title)

/** A new library entry (Save to library). */
export interface NewLibraryEntry {
  title: string
  kind: RootKind
  folder: string | null
  string: string
  description?: string
  /** The undo history to keep with it (08 § Undo history). */
  history?: HistoryFile
}

/** What Save writes over an entry. */
export interface LibraryEntryUpdate {
  kind: RootKind
  string: string
  description?: string
  history?: HistoryFile
}

/** An entry as read back: its string, and its undo history when one was saved and parses. */
export interface LibraryEntryData {
  string: string
  history: History | null
}

/** The answer of a library call: a value, or a message for the user. */
export type LibraryResult<T> = { ok: true; value: T } | { ok: false; message: string }

/** Whether `value` is a root kind (for checking calls from the renderer). */
export const isRootKind = (value: unknown): value is RootKind =>
  (ROOT_KINDS as readonly unknown[]).includes(value)

/** Plain description text for search: the first `MAX_DESCRIPTION_LENGTH` characters. */
export const searchDescription = (text: string): string | undefined =>
  text.trim() ? text.trim().slice(0, MAX_DESCRIPTION_LENGTH) : undefined
