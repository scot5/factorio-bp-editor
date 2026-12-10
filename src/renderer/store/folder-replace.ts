import { replaceItem } from '@core/agent'
import { decode, DecodeError, rootKind, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { execute, isDirty, type ReplaceChoice } from '@core/edit'
import {
  addedCounts,
  explodeBook,
  itemTitle,
  matchedEntries,
  matchFolder,
  matchLeftovers,
  replaceInput,
  type EntryPair,
  type EntryReplace,
  type FolderMatch,
  type FolderReplaceResult,
  type Leftover
} from '@core/library'
import { migrate1to2 } from '@core/migrate'
import { pathKey, rootNode, type Blueprint } from '@core/model'
import type { SyncSource } from '@core/subbp'
import { migrateOptions } from './assets'
import { useDocuments, type OpenDocument } from './documents'
import {
  entryUpdate,
  readEntryState,
  saveDocument,
  useLibrary,
  variantOrphans,
  type EntryState
} from './library'
import { slotNotes } from './library-books'
import { replaceArgs, replaceDiffers, reviewChoices, type ReplaceRow } from './replace-actions'

/**
 * Replace from a book string on a library folder (docs/spec/08-library.md
 * § Replacing a folder): each item of the pasted book replaces the entry it
 * matches as Replace from string does (10 § Updating the base), one undo step
 * in the entry's history, with its sub-blueprints relinked (11 § Replacing
 * the parent); items that match nothing are added; the folder's children the
 * book does not have are kept or deleted as the user chooses.
 */

/** One matched entry, as reviewed before the replace. */
export interface PairReview {
  /** The item's book path (`pathKey`): the key of the pair's choices. */
  key: string
  pair: EntryPair
  /** Why it cannot be replaced; it is then left as it is, on the item's slot. */
  error?: string
  state?: EntryState
  /** Its sub-blueprints changed in the game, each needing a choice. */
  rows: ReplaceRow[]
  sources: Record<string, SyncSource>
  /** Variant values that would no longer match a parameter, and variants not checked. */
  orphans: string[]
  /** Open in a tab with unsaved changes: the replace goes into the tab, unsaved. */
  unsaved: boolean
  /** Its new title, when its title was its old label. */
  title?: string
}

export interface PreparedFolderReplace {
  folder: string
  book: JsonObject
  match: FolderMatch
  pairs: PairReview[]
  leftovers: Leftover[]
  added: { entries: number; folders: number }
}

type Fail = { ok: false; message: string }
const fail = (message: string): Fail => ({ ok: false, message })
function message(error: unknown): string {
  if (error instanceof DecodeError) return error.userMessage
  return error instanceof Error ? error.message : 'The string could not be read.'
}

export const NOT_A_BOOK =
  'That string is no blueprint book. To replace one blueprint, open it and use Replace from string.'

/** Decodes a book string and matches it with the folder, then reviews every matched entry. */
export async function prepareFolderReplace(
  folderId: string,
  text: string
): Promise<{ ok: true; value: PreparedFolderReplace } | Fail> {
  let envelope: BlueprintEnvelope
  try {
    envelope = migrate1to2(decode(text), migrateOptions()).envelope
  } catch (error) {
    return fail(message(error))
  }
  if (!('blueprint_book' in envelope)) return fail(NOT_A_BOOK)
  const index = useLibrary.getState().index
  const folder = index.folders.find((f) => f.id === folderId)
  if (!folder) return fail('That folder no longer exists.')
  const book = envelope.blueprint_book
  const match = matchFolder(index, folder, explodeBook(book).root)
  const pairs = await Promise.all(matchedEntries(match).map(reviewPair))
  return {
    ok: true,
    value: {
      folder: folderId,
      book,
      match,
      pairs,
      leftovers: matchLeftovers(match),
      added: addedCounts(match)
    }
  }
}

const empty = (pair: EntryPair, error?: string): PairReview => ({
  key: pathKey(pair.path),
  pair,
  ...(error === undefined ? {} : { error }),
  rows: [],
  sources: {},
  orphans: [],
  unsaved: false
})

/** Reads a matched entry and works out what replacing it does. */
async function reviewPair(pair: EntryPair): Promise<PairReview> {
  const read = await readEntryState(pair.entry.id)
  if (!read.ok) return empty(pair, read.message)
  const state: EntryState = {
    envelope: read.envelope,
    links: read.links,
    history: read.history,
    ...(read.doc ? { doc: read.doc } : {})
  }
  if (rootKind(state.envelope) !== pair.part.kind)
    return empty(pair, 'Its saved string is of another kind.')
  const payload = rootNode(state.envelope).payload
  const item = pair.part.item
  const review: PairReview = {
    ...empty(pair),
    state,
    unsaved: !!state.doc && isDirty(state.doc.history)
  }
  if (
    pair.entry.title === itemTitle(pair.part.kind, payload) &&
    pair.part.title !== pair.entry.title
  )
    review.title = pair.part.title
  if (pair.part.kind !== 'blueprint') return review
  const differs = replaceDiffers(payload as Blueprint, item, state.links.instances?.[''] ?? [])
  if (differs.length) Object.assign(review, await reviewChoices(state, item, differs))
  const orphans = await variantOrphans(pair.entry.id, { blueprint: item })
  review.orphans = [...orphans.lines, ...orphans.unchecked]
  return review
}

/** Choices for the sub-blueprints of each pair, by the pair's key, then by instance id. */
export type FolderChoices = Readonly<Record<string, Readonly<Record<string, ReplaceChoice>>>>

export interface FolderReplaceOutcome {
  result: FolderReplaceResult
  /** What to tell the user besides the counts: warnings, entries left unsaved or not replaced. */
  notes: string[]
}

/**
 * Replaces the folder as prepared: closed entries are replaced here and saved
 * by main with the folder, in one change; entries open in a tab are replaced
 * there afterwards and saved when the tab had no unsaved changes.
 */
export async function applyFolderReplace(
  prepared: PreparedFolderReplace,
  choices: FolderChoices,
  remove: ReadonlySet<string>
): Promise<{ ok: true; value: FolderReplaceOutcome } | Fail> {
  const notes: string[] = []
  const updates = new Map<string, Omit<EntryReplace, 'type' | 'id'>>()
  const inTabs: PairReview[] = []
  const saved = new Map<string, BlueprintEnvelope>()
  for (const review of prepared.pairs) {
    const { pair, state } = review
    const title = review.title === undefined ? {} : { title: review.title }
    updates.set(review.key, title)
    if (review.error || !state) {
      notes.push(
        `${pair.entry.title}: ${review.error ?? 'it could not be read'}. It was left as it is.`
      )
      continue
    }
    // By the tabs open now: one opened since the review holds the entry too.
    if (state.doc || openTab(pair.entry.id)) {
      inTabs.push(review)
      continue
    }
    const args = replaceArgs(pair.part.item, choices[review.key] ?? {}, review.sources)
    const done = execute(state.envelope, state.history, replaceItem, args, { links: state.links })
    if (!done.ok) return fail(`${pair.entry.title}: ${done.message}`)
    notes.push(...done.warnings.map((w) => `${pair.entry.title}: ${w}`))
    updates.set(review.key, { ...title, update: entryUpdate(done) })
    saved.set(pair.entry.id, done.envelope)
  }
  const input = replaceInput(
    prepared.book,
    prepared.match,
    (p) => updates.get(pathKey(p.path)) ?? {},
    remove
  )
  const result = await window.api.library.replaceFolder(prepared.folder, input)
  await useLibrary.getState().refresh()
  if (!result.ok) return result
  notes.unshift(...slotNotes(result.value))
  const tabNotes = await Promise.all(inTabs.map((review) => replaceInTab(review, choices)))
  notes.push(...tabNotes.flat())
  rebaseClosedVariants(saved)
  return { ok: true, value: { result: result.value, notes } }
}

/** The tab an entry is open in (not a variant's), if any. */
const openTab = (id: string): OpenDocument | undefined =>
  useDocuments.getState().documents.find((d) => d.libraryId === id && !d.base)

/** Replaces an entry open in a tab, there, and saves it when the tab had no unsaved changes. */
async function replaceInTab(review: PairReview, choices: FolderChoices): Promise<string[]> {
  const title = review.pair.entry.title
  const doc = openTab(review.pair.entry.id)
  if (!doc) return [`${title}: its tab was closed, so it was not replaced.`]
  const unsaved = isDirty(doc.history)
  const args = replaceArgs(review.pair.part.item, choices[review.key] ?? {}, review.sources)
  const done = useDocuments.getState().runCommandIn(doc.id, replaceItem, args)
  if (!done.ok) return [`${title}: ${done.message}`]
  const notes = done.warnings.map((w) => `${title}: ${w}`)
  if (unsaved)
    return [...notes, `${title} had unsaved changes: it is replaced in its tab but not saved.`]
  const saved = await saveDocument(doc.id)
  return saved.ok ? notes : [...notes, `${title}: ${saved.message}`]
}

/** Open variants of replaced bases that were not open themselves follow the saved base. */
function rebaseClosedVariants(saved: ReadonlyMap<string, BlueprintEnvelope>): void {
  const entries = useLibrary.getState().index.entries
  for (const [id, envelope] of saved) {
    const entry = entries.find((e) => e.id === id)
    if (entry?.kind === 'blueprint')
      useDocuments.getState().rebaseVariants(entry.id, entry.title, envelope)
  }
}

/** The counts of a replace as one sentence. */
export function outcomeText(result: FolderReplaceResult): string {
  const count = (n: number, one: string, many: string): string =>
    n === 1 ? `1 ${one}` : `${n} ${many}`
  const parts = [`Replaced ${count(result.replaced, 'entry', 'entries')}`]
  if (result.added) parts.push(`added ${count(result.added, 'entry', 'entries')}`)
  if (result.folders) parts.push(`added ${count(result.folders, 'folder', 'folders')}`)
  if (result.removed) parts.push(`deleted ${result.removed}`)
  if (result.kept) parts.push(`kept ${result.kept} not in the book`)
  return `${parts.join(', ')}.`
}
