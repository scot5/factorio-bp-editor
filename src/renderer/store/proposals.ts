import { create } from 'zustand'
import {
  ToolError,
  applyAgentOps,
  proposalDiff,
  replaceItem,
  runOps,
  type AgentOp,
  type OpResult,
  type ProposalDiff,
  type ProposalHost
} from '@core/agent'
import type { AnalysisResult } from '@core/analysis'
import { decode, rootKind, rootPayload, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { getNode, type Blueprint, type BookPath, ROOT_PATH } from '@core/model'
import type { PrototypeDb, PrototypeLookup } from '@core/prototypes'
import { analyseBlueprint } from '../analysis/analyse'
import { useAssets } from './assets'
import { useDocuments, type CommandResult, type OpenDocument } from './documents'
import { lockedIn } from './subbp'

/**
 * Agent proposals (docs/spec/07-agent-acp.md § Write tools, § Proposal review).
 * A proposal is a list of ops (or a whole replacement item) for one blueprint
 * of a document. The draft is always the document as it is now plus the ops,
 * so the user can keep editing meanwhile; only Accept changes the document.
 */
export interface Proposal {
  id: number
  path: BookPath
  kind: 'edits' | 'import'
  ops: AgentOp[]
  /** Which ops Accept selected applies. */
  selected: boolean[]
  /** `propose_import`: the replacement item. */
  item?: JsonObject
  summary: string
}

interface ProposalState {
  proposals: Record<string, Proposal>
  /** Show the draft on the canvas (with the diff overlay) instead of the document. */
  preview: boolean
  /** The op the pointer (or focus) is on in the card; the preview highlights its entities. */
  focus: number | null
  /** What the user did with the last proposal, for the next prompt's context (07 § Proposal review). */
  outcomes: Record<string, string>
  setPreview(on: boolean): void
  setFocus(index: number | null): void
  toggle(docId: string, index: number): void
  /** Applies all ops (or only the selected ones) as one undo step. */
  accept(docId: string, onlySelected: boolean): CommandResult
  reject(docId: string): void
  /** The outcome note for the next prompt, once. */
  takeOutcome(docId: string): string | undefined
}

let nextProposal = 1

/** A copy of `record` without `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

export const useProposals = create<ProposalState>()((set, get) => ({
  proposals: {},
  preview: true,
  focus: null,
  outcomes: {},

  setPreview(preview) {
    set({ preview })
  },

  setFocus(focus) {
    if (get().focus !== focus) set({ focus })
  },

  toggle(docId, index) {
    const p = get().proposals[docId]
    if (!p || index < 0 || index >= p.selected.length) return
    const selected = p.selected.slice()
    selected[index] = !selected[index]
    set({ proposals: { ...get().proposals, [docId]: { ...p, selected } } })
  },

  accept(docId, onlySelected) {
    const p = get().proposals[docId]
    const doc = useDocuments.getState().documents.find((d) => d.id === docId)
    if (!p || !doc) return { ok: false, message: 'There is no proposal to accept.' }
    if (useDocuments.getState().activeId !== docId) {
      return { ok: false, message: 'Open the document to accept its proposal.' }
    }
    const { db, lookup } = useAssets.getState()
    if (p.kind === 'import') {
      const result = useDocuments.getState().runCommand(replaceItem, {
        path: p.path,
        item: p.item!,
        label: 'Agent: replace blueprint',
        lookup,
        db
      })
      if (result.ok) finish(docId, 'The user accepted the proposed replacement blueprint.')
      return result
    }
    const chosen = p.ops.filter((_, i) => !onlySelected || p.selected[i])
    const { results } = runOps(doc.envelope, chosen, { path: p.path, db, lookup }, doc.links)
    const ops = chosen.filter((_, i) => results[i]?.ok)
    if (ops.length === 0) return { ok: false, message: 'None of the chosen edits can be applied.' }
    const result = useDocuments.getState().runCommand(applyAgentOps, {
      path: p.path,
      db,
      lookup,
      locked: lockedIn(doc, p.path),
      ops,
      label: `Agent: ${ops.length} edit${ops.length === 1 ? '' : 's'}`
    })
    if (result.ok) {
      const skipped = chosen.length - ops.length
      finish(
        docId,
        `The user accepted ${ops.length} of ${p.ops.length} proposed edits` +
          (skipped > 0 ? ` (${skipped} chosen edits could not be applied)` : '') +
          '. The proposal is closed.'
      )
    }
    return result
  },

  reject(docId) {
    const p = get().proposals[docId]
    if (!p) return
    const what = p.kind === 'import' ? 'replacement blueprint' : `${p.ops.length} edits`
    finish(docId, `The user rejected the proposal (${what}). Nothing was applied.`)
  },

  takeOutcome(docId) {
    const outcome = get().outcomes[docId]
    if (outcome === undefined) return undefined
    const rest = without(get().outcomes, docId)
    set({ outcomes: rest })
    return outcome
  }
}))

function finish(docId: string, outcome: string): void {
  const proposals = without(useProposals.getState().proposals, docId)
  useProposals.setState({ proposals, focus: null })
  noteOutcome(docId, outcome)
}

/**
 * Keeps what the user did with a proposal for the next prompt's context;
 * a note not yet sent is kept before the new one.
 */
export function noteOutcome(docId: string, outcome: string): void {
  const outcomes = useProposals.getState().outcomes
  const earlier = outcomes[docId]
  useProposals.setState({
    outcomes: { ...outcomes, [docId]: earlier ? `${earlier}\n${outcome}` : outcome }
  })
}

export interface Draft {
  envelope: BlueprintEnvelope
  /** One result per op (edits proposals). */
  results: OpResult[]
  before: Blueprint
  after: Blueprint
  diff: ProposalDiff
}

/** Drafts by envelope, proposal and lookup; each kept with the links it was made with (locking). */
const drafts = new WeakMap<
  BlueprintEnvelope,
  WeakMap<Proposal, Map<PrototypeLookup, { links: OpenDocument['links']; draft: Draft }>>
>()

/** The document plus the proposal; cached per document state (envelope and links), proposal and lookup. */
export function draftOf(
  doc: OpenDocument,
  p: Proposal,
  db: PrototypeDb | null,
  lookup: PrototypeLookup
): Draft | null {
  let byProposal = drafts.get(doc.envelope)
  if (!byProposal) {
    byProposal = new WeakMap()
    drafts.set(doc.envelope, byProposal)
  }
  let byLookup = byProposal.get(p)
  if (!byLookup) {
    byLookup = new Map()
    byProposal.set(p, byLookup)
  }
  const cached = byLookup.get(lookup)
  if (cached?.links === doc.links) return cached.draft

  const beforeNode = getNode(doc.envelope, p.path)
  if (beforeNode?.kind !== 'blueprint') return null
  let envelope: BlueprintEnvelope
  let results: OpResult[] = []
  if (p.kind === 'import') {
    envelope = withItem(doc.envelope, p.path, p.item!)
  } else {
    ;({ envelope, results } = runOps(doc.envelope, p.ops, { path: p.path, db, lookup }, doc.links))
  }
  const after = getNode(envelope, p.path)!.payload as Blueprint
  const before = beforeNode.payload as Blueprint
  const draft = { envelope, results, before, after, diff: proposalDiff(before, after, lookup) }
  byLookup.set(lookup, { links: doc.links, draft })
  return draft
}

/** A copy of `envelope` with the item at `path` replaced (preview only; not a command). */
function withItem(
  envelope: BlueprintEnvelope,
  path: BookPath,
  item: JsonObject
): BlueprintEnvelope {
  const copy = structuredClone(envelope)
  const node = getNode(copy, path)!
  for (const key of Object.keys(node.payload)) delete node.payload[key]
  Object.assign(node.payload, item)
  return copy
}

function byCode(result: AnalysisResult): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const w of result.validation.warnings) counts[w.code] = (counts[w.code] ?? 0) + w.count
  return counts
}

const NOTE = 'Nothing is applied until the user accepts. The user sees the draft on the canvas.'

/** The tool result for a proposal change: diff counts and validation warnings before and after. */
async function report(
  doc: OpenDocument,
  p: Proposal,
  extra: Record<string, unknown>
): Promise<unknown> {
  const { db, lookup } = useAssets.getState()
  const draft = draftOf(doc, p, db, lookup)
  if (!draft) throw new ToolError('not-a-blueprint', 'The proposal target is not a blueprint.')
  const [before, after] = await Promise.all([
    analyseBlueprint(draft.before, db),
    analyseBlueprint(draft.after, db)
  ])
  return {
    proposal: { path: p.path, kind: p.kind, ops: p.ops.length },
    ...extra,
    diff: draft.diff.counts,
    warnings_before: byCode(before),
    warnings_after: byCode(after),
    note: NOTE
  }
}

function documentOf(docId: string): OpenDocument {
  const doc = useDocuments.getState().documents.find((d) => d.id === docId)
  if (!doc) throw new ToolError('no-document', 'The document was closed in the app.')
  return doc
}

function blueprintPath(doc: OpenDocument, path: BookPath | undefined): BookPath {
  const at = path ?? ROOT_PATH
  const node = getNode(doc.envelope, at)
  if (!node) throw new ToolError('bad-path', `No book slot at path [${at.join(', ')}]`)
  if (node.kind !== 'blueprint') {
    throw new ToolError('not-a-blueprint', `The item at [${at.join(', ')}] is a ${node.kind}`)
  }
  return at
}

function store(docId: string, p: Proposal): void {
  const outcomes = without(useProposals.getState().outcomes, docId)
  useProposals.setState({
    proposals: { ...useProposals.getState().proposals, [docId]: p },
    outcomes
  })
}

/** The write tools of one document (07 § Write tools). */
export function proposalHost(docId: string): ProposalHost {
  return {
    async edits(ops, summary, path) {
      const doc = documentOf(docId)
      const at = blueprintPath(doc, path)
      const old = useProposals.getState().proposals[docId]
      const keep = old?.kind === 'edits' && old.path.join('/') === at.join('/') ? old : undefined
      const p: Proposal = {
        id: nextProposal++,
        path: at,
        kind: 'edits',
        ops: [...(keep?.ops ?? []), ...ops],
        selected: [...(keep?.selected ?? []), ...ops.map(() => true)],
        summary: keep ? `${keep.summary}\n\n${summary}` : summary
      }
      store(docId, p)
      const { db, lookup } = useAssets.getState()
      const first = keep?.ops.length ?? 0
      const results = draftOf(doc, p, db, lookup)?.results.slice(first) ?? []
      return report(doc, p, {
        results: results.map((r, i) => ({ op: first + i, ...r })),
        ...(old && !keep
          ? { replaced: 'The earlier proposal was for another item and was replaced.' }
          : {})
      })
    },

    async importString(text, summary, path) {
      const doc = documentOf(docId)
      const at = blueprintPath(doc, path)
      let envelope: BlueprintEnvelope
      try {
        envelope = decode(text)
      } catch (error) {
        throw new ToolError('invalid-input', error instanceof Error ? error.message : String(error))
      }
      if (rootKind(envelope) !== 'blueprint') {
        throw new ToolError(
          'invalid-input',
          'propose_import takes a blueprint string, not a book or planner.'
        )
      }
      const p: Proposal = {
        id: nextProposal++,
        path: at,
        kind: 'import',
        ops: [],
        selected: [],
        item: rootPayload(envelope),
        summary
      }
      store(docId, p)
      return report(doc, p, {})
    },

    discard() {
      const had = docId in useProposals.getState().proposals
      const proposals = without(useProposals.getState().proposals, docId)
      useProposals.setState({ proposals })
      return { discarded: had }
    }
  }
}
