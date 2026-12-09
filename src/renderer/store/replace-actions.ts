import { decode, DecodeError, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { replaceItem } from '@core/agent'
import { emptyHistory, execute, type ReplaceChoice } from '@core/edit'
import { migrate1to2 } from '@core/migrate'
import { getNode, pathKey, type Blueprint, type BookPath } from '@core/model'
import { relinkInstances, type RelinkDiffers, type SyncSource } from '@core/subbp'
import { migrateOptions, useAssets } from './assets'
import { useDocuments, VARIANT_READ_ONLY, type CommandResult, type OpenDocument } from './documents'
import { useLibrary } from './library'
import { freshSource, shownInstances } from './subbp-sources'

/**
 * Replace from string (docs/spec/10-variants.md § Updating the base): a
 * library document's shown blueprint is replaced with one pasted from the
 * game, in one undo step. Its label, description and icons come from the new
 * string. Sub-blueprints whose parts were removed or changed in the game are
 * unmarked or re-added as the user chooses (11 § Replacing the parent).
 */

/** Whether Replace from string applies to a document: a library document showing a blueprint. */
export function canReplace(doc: OpenDocument | undefined): doc is OpenDocument {
  return (
    doc?.libraryId !== undefined &&
    doc.base === undefined &&
    getNode(doc.envelope, doc.activePath)?.kind === 'blueprint'
  )
}

export const REPLACE_LABEL = 'Replace from string'

/** A pasted string ready to replace the shown blueprint, with the sub-blueprints that need a choice. */
export interface PreparedReplace {
  docId: string
  path: BookPath
  item: JsonObject
  /** Sub-blueprints whose parts were removed or changed in the game. */
  differs: RelinkDiffers[]
}

type Prepared = { ok: true; value: PreparedReplace } | { ok: false; message: string }

const activeDoc = (): OpenDocument | undefined => {
  const store = useDocuments.getState()
  return store.documents.find((d) => d.id === store.activeId)
}

/** Decodes `text` for the shown blueprint and finds the sub-blueprints changed in the game. */
export function prepareReplace(text: string): Prepared {
  const doc = activeDoc()
  if (doc?.base) return { ok: false, message: VARIANT_READ_ONLY }
  if (!canReplace(doc))
    return { ok: false, message: 'Replace from string works on a blueprint saved in the library.' }
  let envelope: BlueprintEnvelope
  try {
    envelope = migrate1to2(decode(text), migrateOptions()).envelope
  } catch (error) {
    return {
      ok: false,
      message: error instanceof DecodeError ? error.userMessage : String(error)
    }
  }
  if (!('blueprint' in envelope))
    return { ok: false, message: 'Paste a single blueprint, not a book or a planner.' }
  const item = envelope.blueprint
  const instances = shownInstances(doc)
  const before = getNode(doc.envelope, doc.activePath)!.payload as Blueprint
  const differs = instances.length
    ? relinkInstances(before, item as unknown as Blueprint, instances, useAssets.getState().lookup)
        .differs
    : []
  return { ok: true, value: { docId: doc.id, path: doc.activePath, item, differs } }
}

/** One sub-blueprint to choose for, and why it cannot be re-added, if it cannot. */
export interface ReplaceRow extends RelinkDiffers {
  blocked?: string
}

/**
 * Reads the sources of the sub-blueprints that need a choice, and tries each
 * re-add on a copy, so the dialog can show why one cannot be re-added
 * (missing source, or something standing where it builds).
 */
export async function reviewReplace(
  prepared: PreparedReplace
): Promise<{ rows: ReplaceRow[]; sources: Record<string, SyncSource> }> {
  const index = useLibrary.getState().index
  const sources: Record<string, SyncSource> = {}
  const missing = new Map<string, string>()
  const ids = [...new Set(prepared.differs.map((d) => d.source))]
  const loaded = await Promise.all(
    ids.map((id) => {
      const entry = index.entries.find((e) => e.id === id)
      return entry ? freshSource(entry) : undefined
    })
  )
  ids.forEach((id, i) => {
    const read = loaded[i]
    if (read?.ok) sources[id] = read.value
    else missing.set(id, read?.message ?? 'Its source is no longer in the library.')
  })
  const doc = useDocuments.getState().documents.find((d) => d.id === prepared.docId)
  const rows = prepared.differs.map((d): ReplaceRow => {
    const why = missing.get(d.source)
    if (why) return { ...d, blocked: why }
    if (!doc) return { ...d, blocked: 'The document was closed.' }
    const tried = execute(
      doc.envelope,
      emptyHistory(),
      replaceItem,
      argsFor(prepared, { [d.id]: 'restore' }, sources),
      { links: doc.links }
    )
    return tried.ok ? d : { ...d, blocked: tried.message }
  })
  return { rows, sources }
}

function argsFor(
  prepared: PreparedReplace,
  choices: Readonly<Record<string, ReplaceChoice>>,
  sources: Readonly<Record<string, SyncSource>>
): Parameters<typeof replaceItem.run>[1] {
  const { lookup, db } = useAssets.getState()
  return {
    path: prepared.path,
    item: prepared.item,
    label: REPLACE_LABEL,
    choices,
    sources,
    lookup,
    db
  }
}

/** Replaces the shown blueprint as prepared, with a choice for each sub-blueprint that needs one. */
export function applyReplace(
  prepared: PreparedReplace,
  choices: Readonly<Record<string, ReplaceChoice>> = {},
  sources: Readonly<Record<string, SyncSource>> = {}
): CommandResult {
  const doc = activeDoc()
  if (doc?.id !== prepared.docId || pathKey(doc.activePath) !== pathKey(prepared.path))
    return { ok: false, message: 'The document changed; paste the string again.' }
  return useDocuments.getState().runCommand(replaceItem, argsFor(prepared, choices, sources))
}

/**
 * Replace from string without a dialog: sub-blueprints changed in the game
 * are unmarked, with a warning.
 */
export function replaceFromString(text: string): CommandResult {
  const prepared = prepareReplace(text)
  return prepared.ok ? applyReplace(prepared.value) : prepared
}
