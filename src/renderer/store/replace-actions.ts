import { decode, DecodeError, type BlueprintEnvelope } from '@core/codec'
import { replaceItem } from '@core/agent'
import { migrate1to2 } from '@core/migrate'
import { getNode } from '@core/model'
import { migrateOptions, useAssets } from './assets'
import { useDocuments, VARIANT_READ_ONLY, type CommandResult, type OpenDocument } from './documents'

/**
 * Replace from string (docs/spec/10-variants.md § Updating the base): a
 * library document's shown blueprint is replaced with one pasted from the
 * game, in one undo step. Its label, description, icons and snapping come
 * from the new string.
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

export function replaceFromString(text: string): CommandResult {
  const store = useDocuments.getState()
  const doc = store.documents.find((d) => d.id === store.activeId)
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
  return store.runCommand(replaceItem, {
    path: doc.activePath,
    item: envelope.blueprint,
    label: REPLACE_LABEL,
    lookup: useAssets.getState().lookup
  })
}
