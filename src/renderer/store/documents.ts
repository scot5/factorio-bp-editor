import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { castDraft, type Draft } from 'immer'
import {
  decode,
  DecodeError,
  encode,
  rootKind,
  rootPayload,
  type BlueprintEnvelope,
  type RootKind
} from '@core/codec'
import {
  deleteEntities,
  emptyHistory,
  excludeVariantEntities,
  execute,
  isSettingCommand,
  isStateCommand,
  markClean,
  NO_LINKS,
  redo,
  setVariantEntities,
  undo,
  type Command,
  type DocumentLinks,
  type EntitiesArgs,
  type ExcludeVariantEntitiesArgs,
  type History,
  type SetVariantEntitiesArgs,
  type StateCommand,
  type StepResult
} from '@core/edit'
import { migrateOptions } from './assets'
import { migrate1to2, type MigrationNote } from '@core/migrate'
import { validateEnvelope, type ValidationIssue } from '@core/model'
import { richTextToPlain } from '@core/richtext'
import {
  captureSettings,
  excludeKeys,
  resolveEnvelope,
  type ExcludedEntity,
  type ResolveResult,
  type VariantDef
} from '@core/variants'

/**
 * Open documents and view state. See docs/spec/05-editing.md § Document model.
 * The envelope only changes through commands (`runCommand`, `undo`, `redo`).
 */

export interface MigrationInfo {
  fromVersion: number
  notes: MigrationNote[]
  renamedCount: number
}

export interface OpenDocument {
  id: string
  title: string
  kind: RootKind
  envelope: BlueprintEnvelope
  /** What the document links to outside its string (10 § Edit state); changed only by commands. */
  links: DocumentLinks
  issues: ValidationIssue[]
  migration: MigrationInfo | null
  source: { importedAt: string; fileName?: string; originalString: string }
  /** Undo/redo steps (05 § Undo history); `isDirty(history)` says whether it changed since saved. */
  history: History
  /** The library entry this document is saved as (08 § Saving and opening). */
  libraryId?: string
  /**
   * Only in a variant document (10 § Editing a variant): the saved base its
   * envelope is resolved from. The envelope is derived, never edited.
   */
  base?: VariantBase
  /**
   * Only in a variant document: for each entity of the envelope, the index of
   * its base entity, and the entities the variant excludes, as they would have
   * been resolved (10 § Excluded entities). Derived like the envelope.
   */
  baseIndexes?: number[]
  excludedEntities?: ExcludedEntity[]
}

export interface VariantBase {
  id: string
  title: string
  envelope: BlueprintEnvelope
}

/** Why an entity edit is refused on a variant document (10 § Editing a variant). */
export const VARIANT_READ_ONLY =
  'This is a variant: change its parameters or entity settings, or edit the base.'

/** Why Delete excludes nothing on a variant document. */
const NOTHING_TO_EXCLUDE = 'These entities are already excluded from this variant.'

/**
 * Opening a string as a document. A book is never a document (08 § Folders and
 * books): `book` says the string is one, for the caller to import it into the
 * library instead.
 */
export type OpenResult = { ok: true } | { ok: false; message: string; book?: true }

/** Why a book string does not open as a document. */
export const BOOK_NOT_DOCUMENT = 'A blueprint book opens in the library, as a folder.'

export type CommandResult = { ok: true; warnings: string[] } | { ok: false; message: string }

export type SelectionMode = 'replace' | 'add' | 'toggle'

interface DocumentState {
  documents: OpenDocument[]
  activeId: string | null
  /** Indexes into the active blueprint's `entities`. */
  selection: number[]
  /** Wires drawn highlighted (indexes into the blueprint's `wires`): a circuit network picked in the Analysis tab. */
  wireHighlight: number[]
  /**
   * Excluded entities picked on a variant's canvas or in its list (10
   * § Excluded entities), by base index. Picking clears the selection, and
   * selecting clears the pick.
   */
  excludedPick: number[]
  importString(text: string, fileName?: string): OpenResult
  /** Opens an envelope made in the app (a selection extracted to a new blueprint) as a new document. */
  openEnvelope(envelope: BlueprintEnvelope): void
  /**
   * Opens a library entry's string as a clean document that saves back to the
   * entry (08), with its sub-blueprint instances (11 § Library).
   */
  openLibraryEntry(
    libraryId: string,
    text: string,
    history?: History | null,
    instances?: DocumentLinks['instances'] | null
  ): OpenResult
  /**
   * Opens a variant entry as a read-only document resolved from its base
   * (10 § Editing a variant).
   */
  openVariant(
    libraryId: string,
    title: string,
    variant: VariantDef,
    base: { id: string; title: string; string: string },
    history?: History | null
  ): { ok: true } | { ok: false; message: string }
  /** Resolves the open variants of a base again from its newly saved envelope (10 § Library). */
  rebaseVariants(baseId: string, title: string, envelope: BlueprintEnvelope): void
  /**
   * Links a document to the library entry it was saved as. Unlinking a variant
   * document makes it an ordinary document holding the resolved blueprint.
   */
  setLibraryId(id: string, libraryId: string | undefined): void
  /** Shows a variant document under its entry's current title. */
  setTitle(id: string, title: string): void
  closeDocument(id: string): void
  setActiveDocument(id: string): void
  select(indexes: number[], mode?: SelectionMode): void
  /** Selects a network's entities and highlights its wires; any other selection change clears the wires. */
  selectNetwork(indexes: number[], wires: number[]): void
  clearSelection(): void
  /** Picks excluded entities of the active variant document (base indexes). */
  pickExcluded(indexes: number[], mode?: SelectionMode): void
  /** Runs an edit command on the active document. */
  runCommand<A>(command: Command<A> | StateCommand<A>, args: A): CommandResult
  /** Runs an edit command on an open document, shown or not (a propagation, 11 § Propagation on save). */
  runCommandIn<A>(docId: string, command: Command<A> | StateCommand<A>, args: A): CommandResult
  /** Undoes the last step; fails only when a step restored from the library no longer applies. */
  undo(): CommandResult
  redo(): CommandResult
  /**
   * Marks a document as saved (its whole envelope was exported or saved to the
   * library). `at` is the undo step that was saved, when edits may have
   * followed it; default the current one.
   */
  markSaved(id: string, at?: number): void
}

let nextId = 1

export const useDocuments = create<DocumentState>()(
  immer((set, get) => ({
    documents: [],
    activeId: null,
    selection: [],
    wireHighlight: [],
    excludedPick: [],

    importString(text, fileName) {
      let decoded: BlueprintEnvelope
      try {
        decoded = decode(text)
      } catch (error) {
        return {
          ok: false,
          message: error instanceof DecodeError ? error.userMessage : String(error)
        }
      }
      if (rootKind(decoded) === 'blueprint_book')
        return { ok: false, book: true, message: BOOK_NOT_DOCUMENT }
      const result = migrate1to2(decoded, migrateOptions())
      const migration = result.migrated
        ? {
            fromVersion: result.fromVersion,
            notes: result.notes,
            renamedCount: [...result.renamed.values()].reduce((n, r) => n + r.count, 0)
          }
        : null
      openDocument(newDocument(result.envelope, text.trim(), fileName, migration))
      return { ok: true }
    },

    openEnvelope(envelope) {
      openDocument(newDocument(envelope, encode(envelope), undefined, null))
    },

    openLibraryEntry(libraryId, text, history, instances) {
      let envelope: BlueprintEnvelope
      try {
        envelope = decode(text)
      } catch (error) {
        return {
          ok: false,
          message: error instanceof DecodeError ? error.userMessage : String(error)
        }
      }
      if (rootKind(envelope) === 'blueprint_book')
        return { ok: false, book: true, message: BOOK_NOT_DOCUMENT }
      const doc = newDocument(envelope, text.trim(), undefined, null)
      const links = instances?.length ? { instances } : NO_LINKS
      openDocument({ ...doc, libraryId, links, history: history ?? doc.history })
      return { ok: true }
    },

    openVariant(libraryId, title, variant, base, history) {
      let baseEnvelope: BlueprintEnvelope
      try {
        baseEnvelope = decode(base.string)
      } catch (error) {
        return {
          ok: false,
          message: error instanceof DecodeError ? error.userMessage : String(error)
        }
      }
      const resolved = resolveEnvelope(baseEnvelope, variant)
      if (!resolved) return { ok: false, message: `“${base.title}” is no longer a blueprint.` }
      const doc = newDocument(resolved.envelope, encode(resolved.envelope), undefined, null)
      openDocument({
        ...doc,
        ...variantView(resolved.result),
        title,
        links: { variant },
        base: { id: base.id, title: base.title, envelope: baseEnvelope },
        libraryId,
        history: history ?? doc.history
      })
      return { ok: true }
    },

    rebaseVariants(baseId, title, envelope) {
      set((state) => {
        for (const doc of state.documents) {
          if (doc.base?.id !== baseId) continue
          doc.base = castDraft({ id: baseId, title, envelope })
          resolveDocument(doc)
          // Entity indexes may now point at other entities.
          if (doc.id === state.activeId) {
            state.selection = []
            state.wireHighlight = []
            state.excludedPick = []
          }
        }
      })
    },

    setLibraryId(id, libraryId) {
      set((state) => {
        const doc = state.documents.find((d) => d.id === id)
        if (!doc) return
        if (libraryId !== undefined) {
          doc.libraryId = libraryId
          return
        }
        delete doc.libraryId
        if (doc.base) {
          // Its steps change a definition it no longer has.
          delete doc.base
          delete doc.baseIndexes
          delete doc.excludedEntities
          doc.links = NO_LINKS
          doc.history = castDraft(emptyHistory())
        }
      })
    },

    setTitle(id, title) {
      set((state) => {
        const doc = state.documents.find((d) => d.id === id)
        if (doc && doc.title !== title) doc.title = title
      })
    },

    closeDocument(id) {
      set((state) => {
        const index = state.documents.findIndex((d) => d.id === id)
        if (index < 0) return
        state.documents.splice(index, 1)
        if (state.activeId === id) {
          state.activeId = state.documents[Math.min(index, state.documents.length - 1)]?.id ?? null
          state.selection = []
          state.wireHighlight = []
          state.excludedPick = []
        }
      })
    },

    setActiveDocument(id) {
      set((state) => {
        if (state.activeId !== id) {
          state.activeId = id
          state.selection = []
          state.wireHighlight = []
          state.excludedPick = []
        }
      })
    },

    select(indexes, mode = 'replace') {
      set((state) => {
        if (indexes.length > 0 || mode === 'replace') state.excludedPick = []
        if (mode === 'replace') {
          state.selection = [...new Set(indexes)]
          state.wireHighlight = []
          return
        }
        const current = new Set(state.selection)
        for (const i of indexes) {
          if (mode === 'toggle' && current.has(i)) current.delete(i)
          else current.add(i)
        }
        state.selection = [...current]
        state.wireHighlight = []
      })
    },

    selectNetwork(indexes, wires) {
      set((state) => {
        state.excludedPick = []
        state.selection = [...new Set(indexes)]
        state.wireHighlight = [...wires]
      })
    },

    clearSelection() {
      set((state) => {
        state.selection = []
        state.wireHighlight = []
        state.excludedPick = []
      })
    },

    pickExcluded(indexes, mode = 'replace') {
      set((state) => {
        state.selection = []
        state.wireHighlight = []
        state.excludedPick = pickedAfter(state.excludedPick, indexes, mode)
      })
    },

    runCommand(command, args) {
      return get().runCommandIn(get().activeId ?? '', command, args)
    },

    runCommandIn(docId, command, args) {
      const doc = get().documents.find((d) => d.id === docId)
      if (!doc) return { ok: false, message: 'No document is open.' }
      if (doc.base && command.name === deleteEntities.name) {
        // Delete on a variant leaves the entities out of it (10 § Excluded entities).
        const exclude = excludeArgs(doc, doc.base, (args as EntitiesArgs).indexes)
        if (!exclude) return { ok: false, message: NOTHING_TO_EXCLUDE }
        return get().runCommandIn(docId, excludeVariantEntities, exclude)
      }
      if (doc.base && !isStateCommand(command)) {
        const own = ownSettings(doc, doc.base, command, args)
        if (!own.ok) return own
        const result = get().runCommandIn(docId, setVariantEntities, own.args)
        return result.ok ? { ...result, warnings: own.warnings } : result
      }
      const result = execute(doc.envelope, doc.history, command, args, { links: doc.links })
      if (!result.ok) return result
      // A variant's envelope is derived: only its links may change (10 § Editing a variant).
      if (doc.base && result.envelope !== doc.envelope)
        return { ok: false, message: VARIANT_READ_ONLY }
      if (result.changed) {
        set((state) => {
          const target = state.documents.find((d) => d.id === doc.id)
          if (!target) return
          const before = entityCount(target.envelope)
          applyEnvelope(target, result.envelope, result.links, result.history)
          // The selection belongs to the shown document.
          if (target.id === state.activeId)
            keepSelection(state, before, entityCount(target.envelope))
        })
      }
      return { ok: true, warnings: result.warnings }
    },

    undo() {
      return step(undo)
    },

    redo() {
      return step(redo)
    },

    markSaved(id, at) {
      set((state) => {
        const doc = state.documents.find((d) => d.id === id)
        if (!doc) return
        const history = doc.history as History
        doc.history = castDraft(at === undefined ? markClean(history) : { ...history, cleanId: at })
      })
    }
  }))
)

/** A pick after picking `indexes` the way `mode` says. */
function pickedAfter(current: readonly number[], indexes: number[], mode: SelectionMode): number[] {
  if (mode === 'replace') return [...new Set(indexes)]
  const picked = new Set(current)
  for (const i of indexes) {
    if (mode === 'toggle' && picked.has(i)) picked.delete(i)
    else picked.add(i)
  }
  return [...picked]
}

/** Delete on a variant document: the keys of the selected entities' base entities. */
export function excludeArgs(
  doc: OpenDocument,
  base: VariantBase,
  indexes: readonly number[]
): ExcludeVariantEntitiesArgs | null {
  const variant = doc.links.variant
  if (!variant || !('blueprint' in base.envelope)) return null
  const baseIndexes = indexes.flatMap((i) => {
    const index = doc.baseIndexes?.[i] ?? i
    return index === undefined ? [] : [index]
  })
  const keys = excludeKeys(base.envelope.blueprint, variant, baseIndexes)
  return keys.length > 0 ? { keys } : null
}

/** What a variant document keeps of its resolve besides the envelope. */
function variantView(
  result: ResolveResult
): Required<Pick<OpenDocument, 'baseIndexes' | 'excludedEntities'>> {
  return { baseIndexes: result.baseIndexes, excludedEntities: result.excludedEntities }
}

/**
 * An entity edit on a variant document, as own settings of the variant (10
 * § Entity settings): the command runs on a copy of the resolved blueprint,
 * and what it changed is stored in the definition. Its envelope stays derived.
 */
function ownSettings<A>(
  doc: OpenDocument,
  base: VariantBase,
  command: Command<A>,
  args: A
): { ok: true; args: SetVariantEntitiesArgs; warnings: string[] } | { ok: false; message: string } {
  const variant = doc.links.variant
  if (!variant || !isSettingCommand(command)) return { ok: false, message: VARIANT_READ_ONLY }
  const result = execute(doc.envelope, emptyHistory(), command, args)
  if (!result.ok) return result
  const captured = captureSettings(base.envelope, variant, doc.envelope, result.envelope)
  if (!captured.ok) return { ok: false, message: captured.message ?? VARIANT_READ_ONLY }
  const mergeKey = command.mergeKey?.(args)
  return {
    ok: true,
    args: {
      entities: captured.entities,
      label: command.label(args),
      ...(mergeKey === undefined ? {} : { mergeKey })
    },
    warnings: result.warnings
  }
}

function newDocument(
  envelope: BlueprintEnvelope,
  originalString: string,
  fileName: string | undefined,
  migration: MigrationInfo | null
): OpenDocument {
  return {
    id: `doc-${nextId++}`,
    title: documentTitle(envelope, fileName),
    kind: rootKind(envelope),
    envelope,
    links: NO_LINKS,
    issues: validateEnvelope(envelope),
    migration,
    source: {
      importedAt: new Date().toISOString(),
      originalString,
      ...(fileName ? { fileName } : {})
    },
    history: emptyHistory()
  }
}

/** Adds a document and shows it. */
function openDocument(doc: OpenDocument): void {
  useDocuments.setState((state) => {
    state.documents.push(castDraft(doc))
    state.activeId = doc.id
    state.selection = []
    state.wireHighlight = []
  })
}

/** Undo or redo on the active document. */
const OK: CommandResult = { ok: true, warnings: [] }

function step(
  apply: (
    envelope: BlueprintEnvelope,
    history: History,
    links: DocumentLinks
  ) => StepResult | undefined
): CommandResult {
  const doc = activeDocument(useDocuments.getState())
  if (!doc) return OK
  let result: StepResult | undefined
  try {
    result = apply(doc.envelope, doc.history, doc.links)
  } catch {
    // A step restored from the library (08 § Undo history) that no longer fits
    // the document: drop the stale steps rather than half-apply them.
    useDocuments.setState((state) => {
      const target = state.documents.find((d) => d.id === doc.id)
      if (target) target.history = castDraft({ ...doc.history, undo: [], redo: [] })
    })
    return {
      ok: false,
      message: 'The saved undo history no longer fits this blueprint, so it was cleared.'
    }
  }
  if (!result) return OK
  useDocuments.setState((state) => {
    const target = state.documents.find((d) => d.id === doc.id)
    if (!target) return
    const before = entityCount(target.envelope)
    applyEnvelope(target, result.envelope, result.links, result.history)
    // A variant's envelope is resolved again in applyEnvelope.
    keepSelection(state, before, entityCount(target.envelope))
  })
  return OK
}

/** Entities in the document's blueprint, or -1 when it is a planner. */
function entityCount(envelope: BlueprintEnvelope): number {
  if (rootKind(envelope) !== 'blueprint') return -1
  const entities = rootPayload(envelope)['entities']
  return Array.isArray(entities) ? entities.length : 0
}

/**
 * The selection holds entity indexes. Moves, turns and mirrors keep them; an
 * edit that adds or removes entities (delete, or undoing one) shifts them, so
 * the selection is cleared then.
 */
function keepSelection(state: Draft<DocumentState>, before: number, after: number): void {
  if (before === after) return
  state.selection = []
  state.wireHighlight = []
  // On a variant, the excluded entities changed with them.
  state.excludedPick = []
}

/** Stores an edited envelope and links, and refreshes what is derived from them. */
function applyEnvelope(
  doc: Draft<OpenDocument>,
  envelope: BlueprintEnvelope,
  links: DocumentLinks,
  history: History
): void {
  doc.links = castDraft(links)
  doc.history = castDraft(history)
  if (doc.base) {
    resolveDocument(doc)
    return
  }
  doc.envelope = castDraft(envelope)
  doc.issues = validateEnvelope(envelope)
  doc.title = documentTitle(envelope, doc.source.fileName)
}

/**
 * A variant document's envelope, worked out again from its base and its
 * definition (10 § Editing a variant). It is set outside the history, so undo
 * never holds resolved entities. Its title stays the entry's.
 */
function resolveDocument(doc: Draft<OpenDocument>): void {
  const base = doc.base as VariantBase | undefined
  const variant = doc.links.variant as VariantDef | undefined
  if (!base || !variant) return
  const resolved = resolveEnvelope(base.envelope, variant)
  if (!resolved) return
  doc.envelope = castDraft(resolved.envelope)
  doc.issues = validateEnvelope(resolved.envelope)
  const view = variantView(resolved.result)
  doc.baseIndexes = view.baseIndexes
  doc.excludedEntities = castDraft(view.excludedEntities)
}

function activeDocument(state: DocumentState): OpenDocument | undefined {
  return state.documents.find((d) => d.id === state.activeId)
}

/** The tab title: the root label, else the file name, else the kind. */
function documentTitle(envelope: BlueprintEnvelope, fileName: string | undefined): string {
  const payload = rootPayload(envelope)
  const label = typeof payload['label'] === 'string' ? richTextToPlain(payload['label']) : ''
  return label || fileName?.replace(/\.txt$/i, '') || defaultTitle(rootKind(envelope))
}

function defaultTitle(kind: RootKind): string {
  switch (kind) {
    case 'blueprint':
      return 'Blueprint'
    case 'blueprint_book':
      return 'Blueprint book'
    case 'deconstruction_planner':
      return 'Deconstruction planner'
    case 'upgrade_planner':
      return 'Upgrade planner'
  }
}

export function useActiveDocument(): OpenDocument | undefined {
  return useDocuments((s) => s.documents.find((d) => d.id === s.activeId))
}
