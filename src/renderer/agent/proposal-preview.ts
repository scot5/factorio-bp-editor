import { useEffect, useMemo } from 'react'
import { opEntities } from '@core/agent'
import { layoutBlueprint, type BlueprintLayout } from '@core/model'
import type { PrototypeDb, PrototypeLookup } from '@core/prototypes'
import { wireSegments, type WireSegment } from '@core/sprites'
import type { DiffOverlay } from '../canvas/scene'
import { spriteSourceFor, type SpriteResolver } from '../canvas/sprite-source'
import { useDocuments, type OpenDocument } from '../store/documents'
import { draftOf, useProposals } from '../store/proposals'

/** What the canvas draws while it previews an agent proposal. */
export interface ProposalPreview {
  layout: BlueprintLayout
  spriteSource: ReturnType<typeof spriteSourceFor> | null
  wires: WireSegment[]
  diff: DiffOverlay
  /** Indexes of the entities of the op in focus in the card, drawn as a selection. */
  selection: number[]
}

const NONE: number[] = []

/**
 * The preview of the agent proposal for the blueprint on screen, or null when
 * there is none or the preview is off (docs/spec/07-agent-acp.md § Proposal
 * review). The selection is cleared while a preview shows.
 */
export function useProposalPreview(
  doc: OpenDocument | undefined,
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  spriteResolver: SpriteResolver | null
): ProposalPreview | null {
  const proposal = useProposals((s) => (doc ? s.proposals[doc.id] : undefined))
  const previewOn = useProposals((s) => s.preview)
  const focus = useProposals((s) => s.focus)
  const draft = useMemo(
    () => (doc && proposal ? draftOf(doc, proposal, db, lookup) : null),
    [doc, proposal, db, lookup]
  )
  const onScreen =
    doc !== undefined &&
    proposal !== undefined &&
    proposal.path.join('/') === doc.activePath.join('/')
  const shown = previewOn && onScreen ? draft : null

  const layout = useMemo(
    () => (shown ? layoutBlueprint(shown.after, lookup) : null),
    [shown, lookup]
  )
  const spriteSource = useMemo(
    () => (layout && spriteResolver ? spriteSourceFor(spriteResolver, layout) : null),
    [layout, spriteResolver]
  )
  const wires = useMemo(() => (layout ? wireSegments(db, layout) : []), [layout, db])
  const selection = useMemo(() => {
    const op = focus === null ? undefined : proposal?.ops[focus]
    if (!op || !layout || !shown) return NONE
    const numbers = new Set(opEntities(op, shown.results[focus!]))
    return layout.entities.flatMap((e, i) => (numbers.has(e.entity.entity_number) ? [i] : []))
  }, [focus, proposal, layout, shown])
  const previewing = layout !== null
  useEffect(() => {
    if (previewing) useDocuments.getState().clearSelection()
  }, [previewing])

  return useMemo(() => {
    if (!shown || !layout) return null
    const { added, changed, removed } = shown.diff
    return { layout, spriteSource, wires, diff: { added, changed, removed }, selection }
  }, [shown, layout, spriteSource, wires, selection])
}
