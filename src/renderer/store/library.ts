import { create } from 'zustand'
import {
  decode,
  DecodeError,
  encode,
  rootKind,
  rootPayload,
  type BlueprintEnvelope
} from '@core/codec'
import { emptyHistory, historyFile, NO_LINKS, type DocumentLinks, type History } from '@core/edit'
import {
  conversionNotice,
  emptyLibrary,
  variantsOf,
  type LibraryEntry,
  type LibraryEntryUpdate,
  type LibraryIndex,
  type LibraryResult
} from '@core/library'
import { richTextToPlain } from '@core/richtext'
import {
  entityOrphanText,
  excludedText,
  newEntityOrphans,
  newExcludedOrphans,
  newOrphans,
  orphanText,
  rekeyVariant,
  resolveEnvelope,
  variantBook,
  type BookVariant,
  type VariantDef
} from '@core/variants'
import type { PrototypeDb } from '@core/prototypes'
import { persistChat, restoreChat } from './agent'
import { useBookImport } from './book-import'
import { useDocuments, type OpenDocument } from './documents'
import { persistSim, restoreSim } from './sim-persist'

/**
 * The blueprint library in the renderer (docs/spec/08-library.md): the index
 * from main, the panel's folder state, and Save / Open. Every change goes to
 * main and the index is read back, so main stays the only owner of the files.
 */

/** A library action's outcome; `warning` is something to tell the user although it worked. */
export type LibraryOutcome = { ok: true; warning?: string } | { ok: false; message: string }

interface LibraryState {
  index: LibraryIndex
  loaded: boolean
  /** The folder new entries and folders go into (null: the root). */
  folder: string | null
  /** Folders shown open in the tree (this session). */
  expanded: Record<string, boolean>
  /** Something to tell the user once, e.g. that book entries became folders (08 § Folders and books). */
  notice: string | null
  dismissNotice(): void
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
  notice: null,

  dismissNotice() {
    set({ notice: null })
  },

  async refresh() {
    const first = !get().loaded
    const result = await window.api.library.list()
    if (!result.ok) return
    // The first time, with the conversion notice in the same update, so the
    // tree never shows before it is known.
    const conversion = first ? await window.api.library.takeConversion() : null
    const notice = conversion?.ok ? conversionNotice(conversion.value) : null
    set({ index: result.value, loaded: true, ...(notice ? { notice } : {}) })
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
function snapshot(envelope: BlueprintEnvelope): {
  kind: OpenDocument['kind']
  string: string
  description?: string
} {
  const description = rootPayload(envelope)['description']
  return {
    kind: rootKind(envelope),
    string: encode(envelope),
    ...(typeof description === 'string' ? { description: richTextToPlain(description) } : {})
  }
}

/** What Save writes for a blueprint or book: the string, the history up to now, and the links. */
function entryData(
  envelope: BlueprintEnvelope,
  history: History,
  links: DocumentLinks
): { data: LibraryEntryUpdate; savedStep: number } {
  const savedStep = history.undo.at(-1)?.id ?? 0
  const data = {
    ...snapshot(envelope),
    history: historyFile(history, savedStep),
    // Sub-blueprint links are saved next to the string (11 § Library).
    ...(links.instances ? { links: links.instances } : {})
  }
  return { data, savedStep }
}

/** What Save writes for an entry not open in a tab: its string, all of its history, and its links. */
export function entryUpdate(state: {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
}): LibraryEntryUpdate {
  return entryData(state.envelope, state.history, state.links).data
}

/**
 * Saves an entry that is not open in a tab (a propagation, 11 § Propagation on
 * save): its string, its history with the new steps, and its links.
 */
export function saveClosedEntry(
  id: string,
  state: { envelope: BlueprintEnvelope; links: DocumentLinks; history: History }
): Promise<LibraryOutcome> {
  const data = entryUpdate(state)
  return useLibrary.getState().run(() => window.api.library.update(id, data))
}

/** An entry's document state: from its open tab, or read from the library. */
export interface EntryState {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
  /** The tab it is open in. */
  doc?: OpenDocument
}

/** Reads an entry's state: its open tab's (not a variant's), else its saved string, history and links. */
/**
 * The library index, read first when nothing has read it yet (the Library
 * panel reads it when it opens; the agent's tools may come first).
 */
export async function loadedLibrary(): Promise<LibraryIndex> {
  if (!useLibrary.getState().loaded) await useLibrary.getState().refresh()
  return useLibrary.getState().index
}

export async function readEntryState(
  id: string
): Promise<({ ok: true } & EntryState) | { ok: false; message: string }> {
  const doc = useDocuments.getState().documents.find((d) => d.libraryId === id && !d.base)
  if (doc) return { ok: true, envelope: doc.envelope, links: doc.links, history: doc.history, doc }
  const read = await window.api.library.read(id)
  if (!read.ok) return read
  const { string, history, links, linksBroken } = read.value
  if (linksBroken) return { ok: false, message: linksBroken }
  try {
    return {
      ok: true,
      envelope: decode(string),
      links: links?.length ? { instances: links } : NO_LINKS,
      history: history ?? emptyHistory()
    }
  } catch (error) {
    return { ok: false, message: error instanceof DecodeError ? error.userMessage : String(error) }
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
  const { data, savedStep } = entryData(doc.envelope, doc.history, doc.links)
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

/** What saving a base would do to its variants' values (10 § Updating the base). */
export interface OrphanCheck {
  /** The envelope the check was made on; a save of any other must check again. */
  envelope: BlueprintEnvelope
  /** One per value that would become an orphan: "Iron unloader › Train Limit". */
  lines: string[]
  /** Variants that could not be checked, with the reason. */
  unchecked: string[]
}

/**
 * Checks a base document's variants before it is saved: values that match a
 * parameter of the saved base but none of the document's. An open variant is
 * checked with the definition it holds, unsaved values included, since it is
 * resolved again on the save. A variant that cannot be read is reported, not
 * skipped. Empty for anything but a library blueprint.
 */
export async function orphansOnSave(docId: string): Promise<OrphanCheck> {
  const doc = find(docId)
  const envelope = doc?.envelope ?? { blueprint: {} }
  const none: OrphanCheck = { envelope, lines: [], unchecked: [] }
  if (!doc?.libraryId || doc.base || doc.kind !== 'blueprint') return none
  return { envelope, ...(await variantOrphans(doc.libraryId, envelope)) }
}

/**
 * The values of a base's variants that would become orphans if the base
 * became `next`, and the variants that could not be checked.
 */
export async function variantOrphans(
  baseId: string,
  next: BlueprintEnvelope
): Promise<Omit<OrphanCheck, 'envelope'>> {
  const results = await Promise.all(
    variantsOf(useLibrary.getState().index, baseId).map((entry) => checkVariant(entry, next))
  )
  return {
    lines: results.flatMap((r) => r.lines),
    unchecked: results.flatMap((r) => r.unchecked)
  }
}

async function checkVariant(
  entry: LibraryEntry,
  next: BlueprintEnvelope
): Promise<Omit<OrphanCheck, 'envelope'>> {
  const lines = (saved: BlueprintEnvelope, variant: VariantDef): Omit<OrphanCheck, 'envelope'> => ({
    lines: [
      ...newOrphans(saved, next, variant).map(orphanText),
      ...newEntityOrphans(saved, next, variant).map(entityOrphanText),
      ...newExcludedOrphans(saved, next, variant).map((key) => ({ title: excludedText(key) }))
    ].map(({ title }) => `${entry.title} › ${title}`),
    unchecked: []
  })
  const open = useDocuments.getState().documents.find((d) => d.libraryId === entry.id)
  if (open?.base && open.links.variant) return lines(open.base.envelope, open.links.variant)
  const read = await window.api.library.readVariant(entry.id)
  if (!read.ok) return { lines: [], unchecked: [`${entry.title}: ${read.message}`] }
  try {
    return lines(decode(read.value.base.string), read.value.variant)
  } catch (error) {
    const message = error instanceof DecodeError ? error.userMessage : String(error)
    return { lines: [], unchecked: [`${entry.title}: ${message}`] }
  }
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

/** Export with variants (10 § Export): the book, and what to tell the user first. */
export interface VariantBookExport {
  envelope: BlueprintEnvelope
  /** The book's label, for the file name. */
  label: string
  /** Each variant's warnings ("Iron: …"), and variants that could not be read. */
  warnings: string[]
}

/**
 * Builds the Export with variants book from the library: the saved base and
 * the saved variant definitions, so it matches what each variant shows when
 * opened. Unsaved changes in open tabs are not included. A variant that
 * cannot be read is left out, with a warning.
 */
export async function exportWithVariants(
  baseId: string,
  db?: PrototypeDb
): Promise<LibraryResult<VariantBookExport>> {
  const entry = useLibrary.getState().index.entries.find((e) => e.id === baseId)
  if (entry?.kind !== 'blueprint')
    return { ok: false, message: 'That blueprint is no longer in the library.' }
  const read = await window.api.library.read(baseId)
  if (!read.ok) return read
  let base: BlueprintEnvelope
  try {
    base = decode(read.value.string)
  } catch (error) {
    return { ok: false, message: error instanceof DecodeError ? error.userMessage : String(error) }
  }
  const reads = await Promise.all(
    variantsOf(useLibrary.getState().index, baseId).map(async (v) => ({
      title: v.title,
      result: await window.api.library.readVariant(v.id)
    }))
  )
  const unread: string[] = []
  const variants: BookVariant[] = []
  for (const { title, result } of reads) {
    if (result.ok) variants.push({ title, variant: result.value.variant })
    else unread.push(`${title}: ${result.message} It was left out.`)
  }
  const book = variantBook(base, entry.title, variants, db)
  if (!book) return { ok: false, message: `“${entry.title}” is not a blueprint.` }
  return {
    ok: true,
    value: {
      envelope: book.envelope,
      label: book.label,
      warnings: [...unread, ...book.warnings.map((w) => `${w.title}: ${w.warning.message}`)]
    }
  }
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
  const { string, history, links, linksBroken } = result.value
  const opened = useDocuments.getState().openLibraryEntry(id, string, history, links)
  if (!opened.ok && opened.book) {
    // An old book entry that could not become a folder (08 § Converting old book entries).
    useBookImport.getState().ask(string)
    return { ok: true }
  }
  return opened.ok && linksBroken ? { ok: true, warning: linksBroken } : opened
}

/** Opens a variant entry, resolved from its saved base, read-only (10 § Editing a variant). */
async function openVariant(entry: LibraryEntry): Promise<LibraryOutcome> {
  const result = await window.api.library.readVariant(entry.id)
  if (!result.ok) return result
  const { variant, history, base } = result.value
  return useDocuments.getState().openVariant(entry.id, entry.title, variant, base, history)
}
