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
  emptyHistory,
  execute,
  isStateCommand,
  markClean,
  NO_LINKS,
  redo,
  undo,
  type Command,
  type DocumentLinks,
  type History,
  type StateCommand,
  type StepResult
} from '@core/edit'
import { migrateOptions } from './assets'
import { migrate1to2, type MigrationNote } from '@core/migrate'
import {
  defaultPath,
  getNode,
  validateEnvelope,
  type BookPath,
  type ValidationIssue
} from '@core/model'
import { richTextToPlain } from '@core/richtext'
import { resolveEnvelope, type VariantDef } from '@core/variants'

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
  activePath: number[]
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
}

export interface VariantBase {
  id: string
  title: string
  envelope: BlueprintEnvelope
}

/** Why an entity edit is refused on a variant document (10 § Editing a variant). */
export const VARIANT_READ_ONLY = 'This is a variant: change its parameters, or edit the base.'

export type CommandResult = { ok: true; warnings: string[] } | { ok: false; message: string }

export type SelectionMode = 'replace' | 'add' | 'toggle'

interface DocumentState {
  documents: OpenDocument[]
  activeId: string | null
  /** Indexes into the active blueprint's `entities`. */
  selection: number[]
  /** Wires drawn highlighted (indexes into the blueprint's `wires`): a circuit network picked in the Analysis tab. */
  wireHighlight: number[]
  importString(text: string, fileName?: string): { ok: true } | { ok: false; message: string }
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
  ): { ok: true } | { ok: false; message: string }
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
  setActivePath(path: BookPath): void
  select(indexes: number[], mode?: SelectionMode): void
  /** Selects a network's entities and highlights its wires; any other selection change clears the wires. */
  selectNetwork(indexes: number[], wires: number[]): void
  clearSelection(): void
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
      const doc = newDocument(envelope, text.trim(), undefined, null)
      const links = instances && Object.keys(instances).length ? { instances } : NO_LINKS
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
        }
      })
    },

    setActiveDocument(id) {
      set((state) => {
        if (state.activeId !== id) {
          state.activeId = id
          state.selection = []
          state.wireHighlight = []
        }
      })
    },

    setActivePath(path) {
      set((state) => {
        const doc = state.documents.find((d) => d.id === state.activeId)
        if (!doc) return
        doc.activePath = [...path]
        state.selection = []
        state.wireHighlight = []
      })
    },

    select(indexes, mode = 'replace') {
      set((state) => {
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
        state.selection = [...new Set(indexes)]
        state.wireHighlight = [...wires]
      })
    },

    clearSelection() {
      set((state) => {
        state.selection = []
        state.wireHighlight = []
      })
    },

    runCommand(command, args) {
      return get().runCommandIn(get().activeId ?? '', command, args)
    },

    runCommandIn(docId, command, args) {
      const doc = get().documents.find((d) => d.id === docId)
      if (!doc) return { ok: false, message: 'No document is open.' }
      if (doc.base && !isStateCommand(command)) return { ok: false, message: VARIANT_READ_ONLY }
      const result = execute(doc.envelope, doc.history, command, args, {
        activePath: doc.activePath,
        links: doc.links
      })
      if (!result.ok) return result
      // A variant's envelope is derived: only its links may change (10 § Editing a variant).
      if (doc.base && result.envelope !== doc.envelope)
        return { ok: false, message: VARIANT_READ_ONLY }
      if (result.changed) {
        set((state) => {
          const target = state.documents.find((d) => d.id === doc.id)
          if (!target) return
          const before = entityCount(target.envelope, target.activePath)
          applyEnvelope(target, result.envelope, result.links, result.history)
          // The selection belongs to the shown document.
          if (target.id === state.activeId)
            keepSelection(state, before, entityCount(result.envelope, target.activePath))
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
    activePath: [...defaultPath(envelope)],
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

/** Undo or redo on the active document, then show the blueprint the step was made on. */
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
    const before = entityCount(target.envelope, target.activePath)
    applyEnvelope(target, result.envelope, result.links, result.history)
    keepSelection(state, before, entityCount(result.envelope, target.activePath))
    const path = result.entry.activePath
    if (path.join('/') !== target.activePath.join('/') && getNode(result.envelope, path)) {
      target.activePath = [...path]
      state.selection = []
      state.wireHighlight = []
    }
  })
  return OK
}

/** Entities in the blueprint at `path`, or -1 when it is not a blueprint. */
function entityCount(envelope: BlueprintEnvelope, path: readonly number[]): number {
  const node = getNode(envelope, path)
  if (node?.kind !== 'blueprint') return -1
  const entities = node.payload['entities']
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
  if (!getNode(envelope, doc.activePath)) doc.activePath = [...defaultPath(envelope)]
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
