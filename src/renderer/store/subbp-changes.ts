import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { proposalDiff, type ProposalDiff } from '@core/agent'
import type { BlueprintEnvelope } from '@core/codec'
import type { DocumentLinks } from '@core/edit'
import { getNode, pathKey, type Blueprint } from '@core/model'
import type { PrototypeDb, PrototypeLookup } from '@core/prototypes'
import {
  usePreviewLayout,
  useProposalPreview,
  type ProposalPreview
} from '../agent/proposal-preview'
import type { SpriteResolver } from '../canvas/sprite-source'
import { useAssets } from './assets'
import type { CommandResult, OpenDocument } from './documents'
import { previewUpdate, updateInstances } from './subbp'

/**
 * Show changes of the out-of-date bar (docs/spec/11-sub-blueprints.md § Out of
 * date): the shown blueprint as it would be after Update all, previewed on
 * the canvas with the diff colours, read-only. The preview belongs to the
 * document state it was worked out from: any edit (links included), tab or
 * page change ends it, so coming back does not show it again.
 */
export interface UpdatePreview {
  docId: string
  /** The document's envelope and links the preview was worked out from. */
  envelope: BlueprintEnvelope
  links: DocumentLinks
  /** The shown blueprint's path, as a key. */
  path: string
  /** The instances it updates. */
  ids: readonly string[]
  after: Blueprint
  diff: ProposalDiff
}

export const useUpdatePreview = create<{ preview: UpdatePreview | null }>()(() => ({
  preview: null
}))

/** The preview when it still belongs to what `doc` shows, else null. */
export function previewOf(
  preview: UpdatePreview | null,
  doc: OpenDocument | undefined
): UpdatePreview | null {
  if (!preview || !doc) return null
  const same =
    preview.docId === doc.id &&
    preview.envelope === doc.envelope &&
    preview.links === doc.links &&
    preview.path === pathKey(doc.activePath)
  return same ? preview : null
}

/** Show changes: works out the update of `ids` on a copy and previews it. */
export async function showUpdateChanges(ids: readonly string[]): Promise<CommandResult> {
  const result = await previewUpdate(ids)
  if (!result.ok) return result
  const { doc, envelope } = result
  const before = getNode(doc.envelope, doc.activePath)
  const after = getNode(envelope, doc.activePath)
  if (before?.kind !== 'blueprint' || after?.kind !== 'blueprint')
    return { ok: false, message: 'Open a blueprint first.' }
  const { lookup } = useAssets.getState()
  const afterBlueprint = after.payload as Blueprint
  useUpdatePreview.setState({
    preview: {
      docId: doc.id,
      envelope: doc.envelope,
      links: doc.links,
      path: pathKey(doc.activePath),
      ids,
      after: afterBlueprint,
      diff: proposalDiff(before.payload as Blueprint, afterBlueprint, lookup)
    }
  })
  return { ok: true, warnings: result.warnings }
}

export function closeUpdateChanges(): void {
  useUpdatePreview.setState({ preview: null })
}

/** Update all: updates the instances (the previewed ones, while previewing) and ends the preview. */
export async function updateAll(ids: readonly string[]): Promise<CommandResult> {
  closeUpdateChanges()
  return updateInstances(ids)
}

/** What the canvas draws while Show changes is on for the shown blueprint, or null. */
export function useUpdatePreviewView(
  doc: OpenDocument | undefined,
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  spriteResolver: SpriteResolver | null
): ProposalPreview | null {
  const stored = useUpdatePreview((s) => s.preview)
  const preview = previewOf(stored, doc)
  useEffect(() => {
    if (stored && !preview) closeUpdateChanges()
  }, [stored, preview])
  const view = usePreviewLayout(preview?.after ?? null, db, lookup, spriteResolver)
  return useMemo(() => {
    if (!preview || !view) return null
    const { added, changed, removed } = preview.diff
    return { ...view, diff: { added, changed, removed }, selection: NONE }
  }, [preview, view])
}

const NONE: number[] = []

/**
 * What the canvas previews instead of the document: the agent's proposal
 * first, else Show changes. `proposal` says which, for the banners.
 */
export function useCanvasPreview(
  doc: OpenDocument | undefined,
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  spriteResolver: SpriteResolver | null
): { preview: ProposalPreview | null; proposal: boolean } {
  const proposal = useProposalPreview(doc, db, lookup, spriteResolver)
  const update = useUpdatePreviewView(doc, db, lookup, spriteResolver)
  return { preview: proposal ?? update, proposal: proposal !== null }
}
