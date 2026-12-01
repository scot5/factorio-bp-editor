import { create } from 'zustand'
import { encode, rootPayload } from '@core/codec'
import { historyFile } from '@core/edit'
import { emptyLibrary, type LibraryIndex, type LibraryResult } from '@core/library'
import { richTextToPlain } from '@core/richtext'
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
    // A document whose entry was deleted saves as a new entry again.
    const ids = new Set(result.value.entries.map((e) => e.id))
    for (const doc of useDocuments.getState().documents)
      if (doc.libraryId && !ids.has(doc.libraryId))
        useDocuments.getState().setLibraryId(doc.id, undefined)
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

/**
 * Save (08 § Saving and opening): overwrites the document's entry. A document
 * without one needs `asNew` (from the Save to library dialog).
 */
export async function saveDocument(
  docId: string,
  asNew?: { title: string; folder: string | null }
): Promise<LibraryOutcome> {
  const doc = find(docId)
  if (!doc) return { ok: false, message: 'The document was closed.' }
  const savedStep = doc.history.undo.at(-1)?.id ?? 0
  const data = { ...snapshot(doc), history: historyFile(doc.history, savedStep) }
  let result: LibraryResult<{ id: string }>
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
  // From now on the chat and the debug config persist with the entry (08 § Agent chat, 09 § Persistence).
  await persistChat(docId)
  await persistSim(docId)
  return { ok: true }
}

/** Opens an entry as a document, or shows it when it is already open. */
export async function openEntry(id: string): Promise<LibraryOutcome> {
  const open = useDocuments.getState().documents.find((d) => d.libraryId === id)
  if (open) {
    useDocuments.getState().setActiveDocument(open.id)
    return { ok: true }
  }
  const result = await window.api.library.read(id)
  if (!result.ok) return result
  const opened = useDocuments
    .getState()
    .openLibraryEntry(id, result.value.string, result.value.history)
  if (!opened.ok) return opened
  const doc = useDocuments.getState().documents.find((d) => d.libraryId === id)
  const chat = await window.api.library.readChat(id)
  if (doc && chat.ok && chat.value) await restoreChat(doc.id, chat.value)
  if (doc) await restoreSim(doc.id, id)
  return opened
}
