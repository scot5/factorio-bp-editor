import { strToU8 } from 'fflate'
import { z } from 'zod'
import { isJsonObject, type JsonObject, type RootKind } from '../codec'
import type { History, HistoryFile } from '../edit'
import type { Instance } from '../subbp'
import type { VariantDef } from '../variants'

/**
 * The blueprint library's index (docs/spec/08-library.md § Storage): folders
 * and entry metadata. Pure rules shared by main (sanitising what is on disk,
 * applying changes) and the renderer (tree, search).
 */

export const LIBRARY_VERSION = 2
/** The largest `book` a folder keeps, as JSON (08 § Folders and books). */
export const MAX_BOOK_SHELL_BYTES = 1024 * 1024
/** The largest slot number, as book paths allow (`PATH_KEY`). */
export const MAX_SLOT = 999_999
export const MAX_LIBRARY_ENTRIES = 10_000
export const MAX_LIBRARY_FOLDERS = 1_000
export const MAX_NAME_LENGTH = 100
export const MAX_DESCRIPTION_LENGTH = 500
/** Variants one base may have (docs/spec/10-variants.md § Library). */
export const MAX_VARIANTS_PER_BASE = 1_000
/** Sources one entry's sub-blueprints may come from (11 § Library). */
export const MAX_USES = 10_000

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

const slot = z.int().min(0).max(MAX_SLOT)
/** A JSON object no larger than `max` bytes as UTF-8 JSON, kept as is. */
const jsonObject = (max: number): z.ZodType<JsonObject> =>
  z.custom<JsonObject>((v) => isJsonObject(v) && strToU8(JSON.stringify(v)).length <= max)
/** A book item without its contents: `blueprints` an empty list (08 § Folders and books). */
const bookShell = jsonObject(MAX_BOOK_SHELL_BYTES).refine(
  (v) =>
    (v['item'] === undefined || v['item'] === 'blueprint-book') &&
    (v['blueprints'] === undefined ||
      (Array.isArray(v['blueprints']) && v['blueprints'].length === 0))
)
/** Whether `value` may be a folder's `book` (08 § Folders and books): checked before it is saved. */
export const isBookShell = (value: unknown): value is JsonObject =>
  bookShell.safeParse(value).success

/** A book slot object with its item replaced by `null`. */
const slotShell = jsonObject(64 * 1024)

const FolderSchema = z.object({
  id,
  name,
  parent: id.nullable(),
  /** Its slot in the parent folder; filled in by `sanitizeLibraryIndex` when missing. */
  slot: slot.optional(),
  slotShell: slotShell.optional().catch(undefined),
  /** The book item it stands for, without contents (08 § Folders and books). */
  book: bookShell.optional().catch(undefined)
})
const EntrySchema = z.object({
  id,
  title: name,
  kind: z.enum([...ROOT_KINDS, 'variant']),
  /** Variants: the base entry they are a variant of (10 § Library). */
  base: id.optional(),
  folder: id.nullable(),
  /** Its slot in its folder; variants have none (they show under their base). */
  slot: slot.optional(),
  slotShell: slotShell.optional().catch(undefined),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
  /** The entries its sub-blueprints come from, written at Save (11 § Library). */
  uses: z.array(id).max(MAX_USES).optional()
})

/** What an entry holds: a root kind's string, or a variant's definition. */
export type LibraryEntryKind = RootKind | 'variant'

export type LibraryFolder = z.infer<typeof FolderSchema>
export type LibraryEntry = z.infer<typeof EntrySchema> & { kind: LibraryEntryKind }

export interface LibraryIndex {
  version: typeof LIBRARY_VERSION
  /** After `sanitizeLibraryIndex`, every folder and every entry that is no variant has a `slot`. */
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
  const ids = new Set(folders.map((f) => f.id))
  for (const f of folders)
    if (f.parent !== null && (!ids.has(f.parent) || inCycle(folders, f))) f.parent = null
  const entries = keepVariants(
    pick(record['entries'], EntrySchema, MAX_LIBRARY_ENTRIES) as LibraryEntry[]
  )
  for (const e of entries) if (e.folder !== null && !ids.has(e.folder)) e.folder = null
  const index: LibraryIndex = { version: LIBRARY_VERSION, folders, entries: followBases(entries) }
  assignSlots(index, record['version'] === 1)
  return index
}

type Child = LibraryFolder | LibraryEntry
const parentOf = (child: Child): string | null => ('parent' in child ? child.parent : child.folder)

/**
 * Gives every folder and every entry that is no variant a slot unique in its
 * parent: the first child with a slot keeps it, the rest take the next free
 * slots after the parent's highest, in index order. A version 1 index had no
 * slots: its children are numbered in the order the panel showed them.
 */
function assignSlots(index: LibraryIndex, fromV1: boolean): void {
  for (const e of index.entries) if (e.kind === 'variant') delete e.slot
  const byParent = new Map<string | null, Child[]>()
  const add = (child: Child): void => {
    const list = byParent.get(parentOf(child)) ?? []
    list.push(child)
    byParent.set(parentOf(child), list)
  }
  const folders = fromV1 ? index.folders.toSorted(byName) : index.folders
  const entries = fromV1 ? index.entries.toSorted(newestFirst) : index.entries
  for (const f of folders) add(f)
  for (const e of entries) if (e.kind !== 'variant') add(e)
  for (const children of byParent.values()) numberChildren(children, fromV1)
}

/** Keeps the first child on each slot; the others (all of them with `renumber`) get new ones. */
function numberChildren(children: readonly Child[], renumber: boolean): void {
  const used = new Set<number>()
  const loose: Child[] = []
  for (const child of children) {
    if (renumber || child.slot === undefined || used.has(child.slot)) loose.push(child)
    else used.add(child.slot)
  }
  const claim = slotClaimer(used)
  // A parent holds at most every folder and entry, far fewer than there are slots.
  for (const child of loose) child.slot = claim() ?? 0
}

/**
 * Hands out free slots of a parent whose children use `used`: the slot after
 * the highest, and once that passes `MAX_SLOT`, the lowest free ones.
 * Undefined when every slot is taken.
 */
export function slotClaimer(used: Iterable<number>): () => number | undefined {
  const taken = new Set(used)
  let next = 0
  for (const slot of taken) next = Math.max(next, slot + 1)
  let free = 0
  return () => {
    let slot: number
    if (next <= MAX_SLOT) {
      slot = next++
    } else {
      while (taken.has(free)) free++
      if (free > MAX_SLOT) return undefined
      slot = free
    }
    taken.add(slot)
    return slot
  }
}

const byName = (a: LibraryFolder, b: LibraryFolder): number =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id)

/**
 * Drops a variant whose base is missing or is no blueprint, and the `base` of
 * anything that is no variant; keeps at most `MAX_VARIANTS_PER_BASE` per base.
 */
function keepVariants(entries: LibraryEntry[]): LibraryEntry[] {
  const bases = new Set(entries.filter((e) => e.kind === 'blueprint').map((e) => e.id))
  const counts = new Map<string, number>()
  return entries.filter((e) => {
    if (e.kind !== 'variant') {
      delete e.base
      return true
    }
    if (e.base === undefined || !bases.has(e.base)) return false
    const n = (counts.get(e.base) ?? 0) + 1
    counts.set(e.base, n)
    return n <= MAX_VARIANTS_PER_BASE
  })
}

/** Variants live in their base's folder (they move with it). */
function followBases(entries: LibraryEntry[]): LibraryEntry[] {
  const folders = new Map(entries.map((e) => [e.id, e.folder]))
  for (const e of entries) if (e.base !== undefined) e.folder = folders.get(e.base) ?? null
  return entries
}

/** A base's variants, by title (10 § Library). */
export function variantsOf(index: LibraryIndex, baseId: string): LibraryEntry[] {
  return index.entries
    .filter((e) => e.kind === 'variant' && e.base === baseId)
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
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
 * The path a search result shows: the folder path, and for a variant also its
 * base ("Trains › Unloader").
 */
export function entryPath(index: LibraryIndex, entry: LibraryEntry): string {
  const path = folderPath(index, entry.folder)
  const base = entry.base === undefined ? undefined : index.entries.find((e) => e.id === entry.base)
  return base ? [path, base.title].filter(Boolean).join(' › ') : path
}

/**
 * Entries holding every word of `query` (case-insensitive) in their title,
 * description or path (`entryPath`), newest first. Empty for an empty query.
 */
export function searchLibrary(index: LibraryIndex, query: string): LibraryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return index.entries
    .filter((e) => {
      const text = [e.title, e.description ?? '', entryPath(index, e)].join('\n').toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .toSorted(newestFirst)
}

/** A child of a folder in slot order: a subfolder or an entry. */
export type LibraryChild =
  | { type: 'folder'; slot: number; folder: LibraryFolder }
  | { type: 'entry'; slot: number; entry: LibraryEntry }

/**
 * A folder's contents (null: the root) in slot order, folders and entries
 * mixed (08 § Folders and books). Variants are not listed: they show under
 * their base (`variantsOf`).
 */
export function slotChildren(index: LibraryIndex, parent: string | null): LibraryChild[] {
  const children: LibraryChild[] = [
    ...index.folders
      .filter((f) => f.parent === parent)
      .map((folder): LibraryChild => ({ type: 'folder', slot: folder.slot ?? 0, folder })),
    ...index.entries
      .filter((e) => e.folder === parent && e.kind !== 'variant')
      .map((entry): LibraryChild => ({ type: 'entry', slot: entry.slot ?? 0, entry }))
  ]
  return children.toSorted((a, b) => a.slot - b.slot)
}

/**
 * The slot after the highest in a folder (null: the root): where a new or
 * moved child goes. Past `MAX_SLOT`, the lowest free slot instead.
 */
export function nextFreeSlot(index: LibraryIndex, parent: string | null): number {
  // The library's limits keep a parent far below `MAX_SLOT` children.
  return slotClaimer(slotChildren(index, parent).map((c) => c.slot))() ?? 0
}

/** Something that has a slot in a folder: a folder (by `parent`) or an entry (by `folder`). */
export type SlotHolder = LibraryFolder | LibraryEntry

/**
 * Puts `child` into `parent` (null: the root) at `slot`, in place: a child on
 * that slot moves up one, and so on up to the first gap, so gaps further on
 * stay (08 § Folders and books). The parent book's `active_index` follows the
 * child it pointed at. False, changing nothing, when a slot would pass
 * `MAX_SLOT`. The caller sets `child`'s parent field.
 */
export function placeInSlot(
  index: LibraryIndex,
  parent: string | null,
  child: SlotHolder,
  slot: number
): boolean {
  const others = new Map<number, SlotHolder>()
  for (const c of slotChildren(index, parent)) {
    const holder = c.type === 'folder' ? c.folder : c.entry
    if (holder.id !== child.id) others.set(c.slot, holder)
  }
  const shifted: [SlotHolder, number][] = []
  let at = slot
  while (others.has(at)) {
    shifted.push([others.get(at)!, at + 1])
    at++
  }
  if (at > MAX_SLOT || slot < 0 || !Number.isInteger(slot)) return false
  const book = index.folders.find((f) => f.id === parent)?.book
  const active = book?.['active_index']
  const was = child.slot
  const stayed = ('parent' in child ? child.parent : child.folder) === parent
  for (const [holder, next] of shifted) holder.slot = next
  child.slot = slot
  if (book && typeof active === 'number') {
    const follow = shifted.some(([h]) => h.id !== child.id && (h.slot ?? 0) - 1 === active)
    if (stayed && was === active) book['active_index'] = slot
    else if (follow) book['active_index'] = active + 1
  }
  return true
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
  /** Sub-blueprint instances by book path (11 § Library); none removes the links file. */
  links?: LibraryLinks
}

/** Sub-blueprint instances by book path, as `DocumentLinks.instances` holds them. */
export type LibraryLinks = Record<string, Instance[]>

/** What Save writes over an entry. */
export interface LibraryEntryUpdate {
  kind: RootKind
  string: string
  description?: string
  history?: HistoryFile
  links?: LibraryLinks
}

/** An entry as read back: its string, and its undo history when one was saved and parses. */
export interface LibraryEntryData {
  string: string
  history: History | null
  /** Its sub-blueprint instances; null when it has none or the file is broken. */
  links: LibraryLinks | null
  /** Why the links file could not be read: the entry opens without links (11 § Library). */
  linksBroken?: string
}

/** A new variant of a blueprint entry (10 § Library): an empty definition. */
export interface NewLibraryVariant {
  base: string
  title: string
}

/** What Save writes over a variant entry. */
export interface LibraryVariantUpdate {
  variant: VariantDef
  description?: string
  history?: HistoryFile
}

/** A variant as read back: its definition and history, and its base's string to resolve it from. */
export interface LibraryVariantData {
  variant: VariantDef
  history: History | null
  base: { id: string; title: string; string: string }
}

/** What importing a book made (08 § Folders and books). */
export interface BookImport {
  /** The folder the book became. */
  folder: LibraryFolder
  folders: number
  entries: number
  /** Slots left out: no item, or no whole-number index. */
  skipped: number
  /** Slots moved because their index was taken. */
  moved: number
}

/** What converting book entries into folders did at load (08 § Folders and books), told once. */
export interface BookConversion {
  /** Titles of the book entries that became folders. */
  converted: string[]
  /** Titles of the book entries that could not be converted: they stay as they were. */
  failed: string[]
  /** The folder the old files were moved to, inside the library folder. */
  backup: string
  /** False when the old files could not be moved there (they stay in `entries/`). */
  movedOld?: boolean
}

const quoted = (titles: readonly string[]): string => titles.map((t) => `“${t}”`).join(', ')

/** The notice the Library panel shows for a conversion; null when there is nothing to say. */
export function conversionNotice(report: BookConversion | null): string | null {
  if (!report) return null
  const parts = [...convertedNotice(report), ...failedNotice(report.failed)]
  return parts.length ? parts.join(' ') : null
}

function convertedNotice(report: BookConversion): string[] {
  const done = report.converted.length
  if (!done) return []
  const one = done === 1
  const what = one
    ? `The blueprint book ${quoted(report.converted)} is now a folder.`
    : `${done} blueprint books are now folders.`
  const files = one ? 'Its old files' : 'Their old files'
  const where = `the library folder’s “${report.backup}” folder`
  const moved =
    report.movedOld === false
      ? `${files} could not be moved to ${where}.`
      : `${files} are in ${where}.`
  return [what, moved]
}

function failedNotice(failed: readonly string[]): string[] {
  if (!failed.length) return []
  const stay = failed.length === 1 ? 'it stays a book' : 'they stay books'
  return [`${quoted(failed)} could not be converted, so ${stay}.`]
}

/** The answer of a library call: a value, or a message for the user. */
export type LibraryResult<T> = { ok: true; value: T } | { ok: false; message: string }

/** Whether `value` is a root kind (for checking calls from the renderer). */
export const isRootKind = (value: unknown): value is RootKind =>
  (ROOT_KINDS as readonly unknown[]).includes(value)

/** Plain description text for search: the first `MAX_DESCRIPTION_LENGTH` characters. */
export const searchDescription = (text: string): string | undefined =>
  text.trim() ? text.trim().slice(0, MAX_DESCRIPTION_LENGTH) : undefined

export * from './book'
export * from './export'
export * from './replace'
