import { decode, DecodeError, packVersion, type BlueprintEnvelope } from '@core/codec'
import type { SignalValue } from '@core/edit'
import {
  exportFolder,
  type FolderExport,
  type FolderTree,
  type LibraryResult,
  type VariantExport
} from '@core/library'
import { migrate1to2 } from '@core/migrate'
import type { PrototypeDb } from '@core/prototypes'
import { migrateOptions } from './assets'
import { useLibrary, type LibraryOutcome } from './library'

/**
 * Folders as books in the renderer (docs/spec/08-library.md § Folders and
 * books): importing a book string into a folder, exporting a folder as a
 * book, its book fields, and moving children to a slot.
 */

/** Where a dragged entry or folder goes: into a folder (the end), or onto a slot of one. */
export type LibraryDropTarget =
  { kind: 'into'; folder: string | null } | { kind: 'at'; parent: string | null; slot: number }

/** Moves an entry or folder to a drop target. */
export function moveTo(
  item: { kind: 'entry' | 'folder'; id: string },
  target: LibraryDropTarget
): Promise<LibraryOutcome> {
  const parent = target.kind === 'into' ? target.folder : target.parent
  const slot = target.kind === 'at' ? target.slot : undefined
  return useLibrary
    .getState()
    .run(() =>
      item.kind === 'entry'
        ? window.api.library.moveEntry(item.id, parent, slot)
        : window.api.library.moveFolder(item.id, parent, slot)
    )
}

/** Makes `slot` the one the game opens the folder's book on. */
export function setActiveSlot(folder: string, slot: number): Promise<LibraryOutcome> {
  return useLibrary
    .getState()
    .run(() => window.api.library.setFolderBook(folder, { activeSlot: slot }))
}

/** Saves a folder's book description and icons. */
export function saveFolderBook(
  folder: string,
  changes: { description: string; icons: (SignalValue | undefined)[] }
): Promise<LibraryOutcome> {
  return useLibrary.getState().run(() => window.api.library.setFolderBook(folder, changes))
}

/**
 * Imports a book string into `parent` as a folder tree (1.1 strings are
 * migrated as on any import), then selects and shows the new folder.
 * `warning` says what was left out or moved.
 */
export async function importBookString(
  text: string,
  parent: string | null
): Promise<LibraryOutcome> {
  let envelope: BlueprintEnvelope
  try {
    envelope = migrate1to2(decode(text), migrateOptions()).envelope
  } catch (error) {
    return { ok: false, message: error instanceof DecodeError ? error.userMessage : String(error) }
  }
  if (!('blueprint_book' in envelope))
    return { ok: false, message: 'That string is no blueprint book. Open it with Import instead.' }
  const result = await window.api.library.importBook(parent, envelope.blueprint_book)
  await useLibrary.getState().refresh()
  if (!result.ok) return result
  const library = useLibrary.getState()
  if (parent && !library.expanded[parent]) library.toggleFolder(parent)
  library.selectFolder(result.value.folder.id)
  const notes = slotNotes(result.value)
  return notes.length ? { ok: true, warning: notes.join(' ') } : { ok: true }
}

/** What exploding a book left out or moved (08 § Import), as sentences. */
export function slotNotes({ skipped, moved }: { skipped: number; moved: number }): string[] {
  const notes: string[] = []
  if (skipped === 1) notes.push('1 slot held nothing readable and was left out.')
  else if (skipped) notes.push(`${skipped} slots held nothing readable and were left out.`)
  if (moved === 1) notes.push('1 slot shared its index with another and moved to a free one.')
  else if (moved) notes.push(`${moved} slots shared an index with another and moved to free ones.`)
  return notes
}

/** A folder's tree from main, to export (`exportFolderAs`). */
export function readFolder(id: string): Promise<LibraryResult<FolderTree>> {
  return window.api.library.readFolderTree(id)
}

/** The version a new book gets when none of its items has one: the game's, else 2.0. */
const fallbackVersion = (): number =>
  migrateOptions().targetVersion ?? packVersion({ major: 2, minor: 0, patch: 0, build: 0 })

/** The book of a folder tree, with its warnings as text for the export dialog. */
export function exportFolderAs(
  tree: FolderTree,
  variants: VariantExport,
  db: PrototypeDb | undefined
): { envelope: FolderExport['envelope']; warnings: string[] } {
  const result = exportFolder(tree, variants, fallbackVersion(), db)
  return {
    envelope: result.envelope,
    warnings: [
      ...result.broken.map((title) => `${title}: it could not be read, so it was left out.`),
      ...result.warnings.map((w) => `${w.title}: ${w.warning.message}`)
    ]
  }
}
