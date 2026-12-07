import { create } from 'zustand'
import { decode, DecodeError, encode, rootPayload, type BlueprintEnvelope } from '@core/codec'
import { historyFile } from '@core/edit'
import {
  emptyLibrary,
  variantsOf,
  type LibraryEntry,
  type LibraryIndex,
  type LibraryResult
} from '@core/library'
import { richTextToPlain } from '@core/richtext'
import { newOrphans, orphanText, rekeyVariant, resolveEnvelope } from '@core/variants'
import { persistChat, restoreChat } from './agent'
import { useDocuments, type OpenDocument } from './documents'
import { persistSim, restoreSim } from './sim-persist'

/**
 * The blueprint library in the renderer (docs/spec/08-library.md): the index
 * from main, the panel's folder state, and Save / Open. Every change goes to
 * main and the index is read back, so main stays the only owner of the files.
 */

export type LibraryOutcome = { ok: true } | { ok: false; message: string }

interface LibraryState {
  index: LibraryIndex
  loaded: boolean
  /** The folder new entries and folders go into (null: the root). */
  folder: string | null
  /** Folders shown open in the tree (this session). */
  expanded: Record<string, boolean>
  refresh(): Promise<void>
  selectFolder(folder: string | null): void
  toggleFolder(folder: string): void
  /** Runs a change in main, then reads the index again. */
  run(change: () => Promise<LibraryResult<unknown>>): Promise<LibraryOutcome>
}

export const useLibrary = create<LibraryState>()((set, get) => ({
  index: emptyLibrary(),
  loaded: false,
  folder: null,
  expanded: {},

  async refresh() {
    const result = await window.api.library.list()
    if (!result.ok) return
    set({ index: result.value, loaded: true })
    // A document whose entry was deleted saves as a new entry again; a
    // variant tab shows its entry's title.
    const entries = new Map(result.value.entries.map((e) => [e.id, e]))
    const documents = useDocuments.getState()
    for (const doc of documents.documents) {
      if (!doc.libraryId) continue
      const entry = entries.get(doc.libraryId)
      if (!entry) documents.setLibraryId(doc.id, undefined)
      else if (doc.base) documents.setTitle(doc.id, entry.title)
    }
  },

  selectFolder(folder) {
    set({ folder })
  },

  toggleFolder(folder) {
    set((s) => ({ expanded: { ...s.expanded, [folder]: !s.expanded[folder] } }))
  },

  async run(change) {
    const result = await change()
    await get().refresh()
    return result.ok ? { ok: true } : { ok: false, message: result.message }
  }
}))

const find = (docId: string): OpenDocument | undefined =>
  useDocuments.getState().documents.find((d) => d.id === docId)

/** What the library stores for a document: the whole envelope as a string, plus search text. */
function snapshot(doc: OpenDocument): {
  kind: OpenDocument['kind']
  string: string
  description?: string
} {
  const description = rootPayload(doc.envelope)['description']
  return {
    kind: doc.kind,
    string: encode(doc.envelope),
    ...(typeof description === 'string' ? { description: richTextToPlain(description) } : {})
  }
}

/** Why a variant cannot be saved as a new entry (10 § Library). */
export const VARIANT_SAVE_AS_NEW =
  'A variant is saved with its base. To make it a blueprint of its own, use Detach variant in the library.'

/**
 * Save (08 § Saving and opening): overwrites the document's entry. A document
 * without one needs `asNew` (from the Save to library dialog). A variant
 * document saves its definition (10 § Library).
 */
export async function saveDocument(
  docId: string,
  asNew?: { title: string; folder: string | null }
): Promise<LibraryOutcome> {
  const doc = find(docId)
  if (!doc) return { ok: false, message: 'The document was closed.' }
  if (doc.base) return asNew ? { ok: false, message: VARIANT_SAVE_AS_NEW } : saveVariant(doc)
  const savedStep = doc.history.undo.at(-1)?.id ?? 0
  const data = { ...snapshot(doc), history: historyFile(doc.history, savedStep) }
  let result: LibraryResult<LibraryEntry>
  if (asNew) {
    result = await window.api.library.create({ ...data, ...asNew })
  } else if (doc.libraryId) {
    result = await window.api.library.update(doc.libraryId, data)
  } else {
    return { ok: false, message: 'Choose a title and folder first.' }
  }
  await useLibrary.getState().refresh()
  if (!result.ok) return result
  useDocuments.getState().setLibraryId(docId, result.value.id)
  useDocuments.getState().markSaved(docId, savedStep)
  // Open variants follow the saved base, not its unsaved changes (10 § Editing a variant).
  if (doc.kind === 'blueprint')
    useDocuments.getState().rebaseVariants(result.value.id, result.value.title, doc.envelope)
  // From now on the chat and the debug config persist with the entry (08 § Agent chat, 09 § Persistence).
  await persistChat(docId)
  await persistSim(docId)
  return { ok: true }
}

/**
 * What saving a base document would orphan (10 § Updating the base): one line
 * per variant value that matches a parameter of the saved base but none of the
 * document's, as "Iron unloader › Train Limit". Empty for anything else.
 */
export async function orphansOnSave(docId: string): Promise<string[]> {
  const doc = find(docId)
  if (!doc?.libraryId || doc.base || doc.kind !== 'blueprint') return []
  const variants = variantsOf(useLibrary.getState().index, doc.libraryId)
  const lines = await Promise.all(
    variants.map(async (entry) => {
      const read = await window.api.library.readVariant(entry.id)
      if (!read.ok) return []
      let saved: BlueprintEnvelope
      try {
        saved = decode(read.value.base.string)
      } catch {
        return []
      }
      return newOrphans(saved, doc.envelope, read.value.variant).map(
        (value) => `${entry.title} › ${orphanText(value).title}`
      )
    })
  )
  return lines.flat()
}

/** Saves a variant document's definition and history. */
async function saveVariant(doc: OpenDocument): Promise<LibraryOutcome> {
  if (!doc.libraryId || !doc.base || !doc.links.variant)
    return { ok: false, message: 'This variant is not in the library.' }
  // Values matched by a loose rule are saved under their current key (10 § Matching).
  const variant = rekeyVariant(doc.base.envelope, doc.links.variant)
  const savedStep = doc.history.undo.at(-1)?.id ?? 0
  const result = await window.api.library.updateVariant(doc.libraryId, {
    variant,
    ...searchText(doc),
    history: historyFile(doc.history, savedStep)
  })
  await useLibrary.getState().refresh()
  if (!result.ok) return result
  useDocuments.getState().markSaved(doc.id, savedStep)
  return { ok: true }
}

/** The variant's own description, as plain text for search. */
function searchText(doc: OpenDocument): { description?: string } {
  const description = doc.links.variant?.description
  return description ? { description: richTextToPlain(description) } : {}
}

/** New variant (10 § Library): an entry with nothing set yet, then opened. */
export async function newVariant(base: string, title: string): Promise<LibraryOutcome> {
  const result = await window.api.library.createVariant({ base, title })
  await useLibrary.getState().refresh()
  if (!result.ok) return result
  // Show the new variant under its base.
  if (!useLibrary.getState().expanded[base]) useLibrary.getState().toggleFolder(base)
  return openEntry(result.value.id)
}

/**
 * Detach variant (10 § Library): saves the resolved blueprint as a new
 * ordinary entry in the base's folder. The variant is kept.
 */
export async function detachVariant(id: string): Promise<LibraryOutcome> {
  const entry = useLibrary.getState().index.entries.find((e) => e.id === id)
  if (!entry) return { ok: false, message: 'That library entry no longer exists.' }
  const read = await window.api.library.readVariant(id)
  if (!read.ok) return read
  let resolved: ReturnType<typeof resolveEnvelope>
  try {
    resolved = resolveEnvelope(decode(read.value.base.string), read.value.variant)
  } catch (error) {
    return { ok: false, message: error instanceof DecodeError ? error.userMessage : String(error) }
  }
  if (!resolved) return { ok: false, message: `“${read.value.base.title}” is not a blueprint.` }
  const description = rootPayload(resolved.envelope)['description']
  return useLibrary.getState().run(() =>
    window.api.library.create({
      title: entry.title,
      kind: 'blueprint',
      folder: entry.folder,
      string: encode(resolved.envelope),
      ...(typeof description === 'string' ? { description: richTextToPlain(description) } : {})
    })
  )
}

/** Opens an entry as a document, or shows it when it is already open. */
export async function openEntry(id: string): Promise<LibraryOutcome> {
  const open = useDocuments.getState().documents.find((d) => d.libraryId === id)
  if (open) {
    useDocuments.getState().setActiveDocument(open.id)
    return { ok: true }
  }
  const entry = useLibrary.getState().index.entries.find((e) => e.id === id)
  const opened = entry?.kind === 'variant' ? await openVariant(entry) : await openString(id)
  if (!opened.ok) return opened
  const doc = useDocuments.getState().documents.find((d) => d.libraryId === id)
  const chat = await window.api.library.readChat(id)
  if (doc && chat.ok && chat.value) await restoreChat(doc.id, chat.value)
  if (doc) await restoreSim(doc.id, id)
  return opened
}

async function openString(id: string): Promise<LibraryOutcome> {
  const result = await window.api.library.read(id)
  if (!result.ok) return result
  return useDocuments.getState().openLibraryEntry(id, result.value.string, result.value.history)
}

/** Opens a variant entry, resolved from its saved base, read-only (10 § Editing a variant). */
async function openVariant(entry: LibraryEntry): Promise<LibraryOutcome> {
  const result = await window.api.library.readVariant(entry.id)
  if (!result.ok) return result
  const { variant, history, base } = result.value
  return useDocuments.getState().openVariant(entry.id, entry.title, variant, base, history)
}
