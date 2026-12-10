import {
  folderSubtree,
  searchDescription,
  type LibraryEntry,
  type LibraryEntryUpdate,
  type LibraryIndex,
  type LibraryLinks
} from '@core/library'
import { cycleMessage, LINKS_VERSION, MAX_LINKS_BYTES, readLinksFile, sourcesOf } from '@core/subbp'
import { LibraryError, MAX_ENTRY_BYTES } from './errors'

/** Checks on entries shared by the store's calls (docs/spec/08-library.md § Storage). */

export function checkString(text: string): void {
  if (typeof text !== 'string' || !text.trim()) throw new LibraryError('Nothing to save.')
  if (text.length > MAX_ENTRY_BYTES) throw new LibraryError('The blueprint is too large to save.')
}

/**
 * The links file to write for an entry's instances, or null when it has none.
 * A malformed or oversized one is refused.
 */
export function linksText(links: LibraryLinks | undefined): string | null {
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
export function usesOf(index: LibraryIndex, id: string, links: LibraryLinks | undefined): string[] {
  const sources = new Set(sourcesOf(links))
  sources.delete(id)
  return index.entries
    .filter((e) => sources.has(e.id) && (e.kind === 'blueprint' || e.kind === 'variant'))
    .map((e) => e.id)
}

export function setUses(entry: LibraryEntry, uses: readonly string[]): void {
  if (uses.length) entry.uses = [...uses]
  else delete entry.uses
}

export function describe(text: string | undefined): { description?: string } {
  const description = text === undefined ? undefined : searchDescription(text)
  return description === undefined ? {} : { description }
}

/**
 * Checks an entry's new string (Save, or a replace) and changes its index
 * fields; answers the links file to write. The caller writes the files.
 */
export function prepareUpdate(
  index: LibraryIndex,
  entry: LibraryEntry,
  input: LibraryEntryUpdate
): string | null {
  const id = entry.id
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
  setUses(entry, uses)
  entry.kind = input.kind
  entry.updatedAt = new Date().toISOString()
  delete entry.description
  Object.assign(entry, describe(input.description))
  return links
}

/** Takes an entry and its variants out of the index; answers the ids whose files go. */
export function dropEntry(index: LibraryIndex, id: string): string[] {
  const gone = new Set([id, ...index.entries.filter((e) => e.base === id).map((e) => e.id)])
  index.entries = index.entries.filter((e) => !gone.has(e.id))
  return [...gone]
}

/**
 * Takes a folder out of the index with its subfolders, every entry in them
 * and their variants; answers the ids whose files go.
 */
export function dropFolder(index: LibraryIndex, id: string): string[] {
  const gone = folderSubtree(index, id)
  const inside = (e: LibraryEntry): boolean => e.folder !== null && gone.has(e.folder)
  const bases = new Set(index.entries.filter(inside).map((e) => e.id))
  const entries = index.entries.filter(
    (e) => inside(e) || (e.base !== undefined && bases.has(e.base))
  )
  index.folders = index.folders.filter((f) => !gone.has(f.id))
  index.entries = index.entries.filter((e) => !entries.includes(e))
  return entries.map((e) => e.id)
}
