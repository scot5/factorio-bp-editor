import { create } from 'zustand'
import {
  ToolError,
  applyAgentOps,
  pinVariantOps,
  proposalDiff,
  replaceItem,
  runOps,
  type AgentOp,
  type EntityPin,
  type OpContext,
  type OpResult,
  type ParameterEntryOp,
  type PlaceInstanceOp,
  type ProposalDiff,
  type ProposalHost
} from '@core/agent'
import { VARIANT_READ_ONLY, type DocumentLinks } from '@core/edit'
import type { AnalysisResult } from '@core/analysis'
import { rootKind, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { rootNode, type Blueprint } from '@core/model'
import type { PrototypeDb, PrototypeLookup } from '@core/prototypes'
import type { SyncSource } from '@core/subbp'
import type { BaseParameter } from '@core/variants'
import { analyseBlueprint } from '../analysis/analyse'
import { useAssets } from './assets'
import { useDocuments, type CommandResult, type OpenDocument } from './documents'
import { loadedLibrary, useLibrary } from './library'
import { freshSource } from './subbp-sources'

/**
 * Agent proposals (docs/spec/07-agent-acp.md § Write tools, § Proposal review).
 * A proposal is a list of ops (or a whole replacement blueprint) for a
 * document's blueprint. The draft is always the document as it is now plus the ops,
 * so the user can keep editing meanwhile; only Accept changes the document.
 */
export interface Proposal {
  id: number
  kind: 'edits' | 'import'
  ops: AgentOp[]
  /** Which ops Accept selected applies. */
  selected: boolean[]
  /** `propose_import`: the replacement item. */
  item?: JsonObject
  summary: string
  /**
   * Library entries the instance ops use, read and materialised when they
   * were proposed (07 § Write tools), and why others could not be, by entry id.
   */
  sources: Record<string, SyncSource>
  problems: Record<string, string>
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
        item: p.item!,
        label: 'Agent: replace blueprint',
        lookup,
        db
      })
      if (result.ok) finish(docId, 'The user accepted the proposed replacement blueprint.')
      return result
    }
    const chosen = p.ops.filter((_, i) => !onlySelected || p.selected[i])
    const ctx = opContext(doc, p, db, lookup)
    const { results } = runOps(doc.envelope, chosen, ctx, doc.links)
    const ops = chosen.filter((_, i) => results[i]?.ok)
    if (ops.length === 0) return { ok: false, message: 'None of the chosen edits can be applied.' }
    const result = useDocuments.getState().runCommand(applyAgentOps, {
      ...ctx,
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

/** The id each `place_instance` op gives its instance, the same in every draft and at Accept. */
const instanceIds = new WeakMap<PlaceInstanceOp, string>()

function instanceId(op: PlaceInstanceOp): string {
  let id = instanceIds.get(op)
  if (id === undefined) {
    id = crypto.randomUUID()
    instanceIds.set(op, id)
  }
  return id
}

/** The parameter each op was proposed on, so a partial Accept or a later edit finds it again. */
const proposedParameters = new WeakMap<ParameterEntryOp, BaseParameter>()

function proposedOn(
  op: ParameterEntryOp,
  found: BaseParameter | undefined
): BaseParameter | undefined {
  const kept = proposedParameters.get(op)
  if (kept || !found) return kept
  proposedParameters.set(op, found)
  return found
}

/** On a variant, the base entities each op names: later exclusions number the blueprint again. */
const pinnedEntities = new WeakMap<AgentOp, EntityPin>()

/** Pins new ops with the numbers the agent read: the open draft's, or the document's. */
function pinOps(doc: OpenDocument, links: DocumentLinks, ops: readonly AgentOp[]): void {
  const variant = links.variant ?? doc.links.variant
  if (!doc.base || !variant) return
  for (const [op, pin] of pinVariantOps(doc.base.envelope, variant, ops))
    pinnedEntities.set(op, pin)
}

/** What a proposal's ops run with: the game data, and the library for instance ops. */
function opContext(
  doc: OpenDocument,
  p: Proposal,
  db: PrototypeDb | null,
  lookup: PrototypeLookup
): OpContext {
  return {
    db,
    lookup,
    instanceId,
    proposedOn,
    ...(doc.base ? { base: doc.base.envelope, pinned: (op) => pinnedEntities.get(op) } : {}),
    library: {
      index: useLibrary.getState().index,
      ...(doc.libraryId ? { parent: doc.libraryId } : {}),
      sources: p.sources,
      problems: p.problems
    }
  }
}

export interface Draft {
  envelope: BlueprintEnvelope
  /** The document's links plus the proposal: instances placed, moved or removed (edits). */
  links: DocumentLinks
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

  const beforeNode = rootNode(doc.envelope)
  if (beforeNode.kind !== 'blueprint') return null
  let envelope: BlueprintEnvelope
  // An import replaces every entity: the document's members do not carry over by number.
  let links: DocumentLinks = {}
  let results: OpResult[] = []
  if (p.kind === 'import') {
    envelope = withItem(doc.envelope, p.item!)
  } else {
    const ctx = opContext(doc, p, db, lookup)
    ;({ envelope, links, results } = runOps(doc.envelope, p.ops, ctx, doc.links))
  }
  const after = rootNode(envelope).payload as Blueprint
  const before = beforeNode.payload as Blueprint
  const diff = proposalDiff(before, after, lookup)
  const draft = { envelope, links, results, before, after, diff }
  byLookup.set(lookup, { links: doc.links, draft })
  return draft
}

/** A copy of `envelope` with its item replaced (preview only; not a command). */
function withItem(envelope: BlueprintEnvelope, item: JsonObject): BlueprintEnvelope {
  return { ...envelope, [rootKind(envelope)]: item }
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
    proposal: { kind: p.kind, ops: p.ops.length },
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

/** Refuses a document that is not a blueprint. */
function checkBlueprint(doc: OpenDocument): void {
  const node = rootNode(doc.envelope)
  if (node.kind !== 'blueprint') {
    throw new ToolError('not-a-blueprint', `The document is a ${node.kind}, not a blueprint.`)
  }
}

function store(docId: string, p: Proposal): void {
  const outcomes = without(useProposals.getState().outcomes, docId)
  useProposals.setState({
    proposals: { ...useProposals.getState().proposals, [docId]: p },
    outcomes
  })
}

/**
 * Reads the library entries instance ops use (the entry of a place or swap,
 * the source of an instance an op names), once each, as Update and swap in
 * the inspector read them (`freshSource`). An entry that is not in the
 * library is left to the op to refuse.
 */
async function readSources(
  ops: readonly AgentOp[],
  instances: readonly { id: string; source: string }[]
): Promise<{ sources: Record<string, SyncSource>; problems: Record<string, string> }> {
  const wanted = new Set<string>()
  for (const op of ops) {
    if (op.op === 'place_instance' || op.op === 'swap_instance') wanted.add(op.entry)
    if (op.op === 'update_instance' || op.op === 'set_instance_parameters')
      for (const i of instances) if (i.id === op.id) wanted.add(i.source)
  }
  if (!wanted.size) return { sources: {}, problems: {} }
  const index = await loadedLibrary()
  const entries = index.entries.filter((e) => wanted.has(e.id))
  const loaded = await Promise.all(entries.map((entry) => freshSource(entry)))
  const sources: Record<string, SyncSource> = {}
  const problems: Record<string, string> = {}
  entries.forEach((entry, i) => {
    const result = loaded[i]!
    if (result.ok) sources[entry.id] = result.value
    else problems[entry.id] = result.message
  })
  return { sources, problems }
}

/** Library reads an append tries before giving up on a proposal that keeps changing. */
const MAX_READS = 3

/** The write tools of one document (07 § Write tools). */
export function proposalHost(docId: string): ProposalHost {
  return {
    draft() {
      const doc = useDocuments.getState().documents.find((d) => d.id === docId)
      const p = useProposals.getState().proposals[docId]
      if (!doc || !p) return null
      const { db, lookup } = useAssets.getState()
      const draft = draftOf(doc, p, db, lookup)
      if (!draft) return null
      const instances = draft.links.instances
      return { envelope: draft.envelope, ...(instances?.length ? { instances } : {}) }
    },
    async edits(ops, summary) {
      // The library read yields: the user may accept or reject the proposal, or another
      // call change it, meanwhile. Then read again from the state as it is now.
      let old: Proposal | undefined
      let read: Awaited<ReturnType<typeof readSources>>
      for (let attempt = 1; ; attempt++) {
        const doc = documentOf(docId)
        checkBlueprint(doc)
        old = useProposals.getState().proposals[docId]
        const ready = old?.kind === 'edits' ? old : undefined
        const { db, lookup } = useAssets.getState()
        const earlier = ready ? draftOf(doc, ready, db, lookup)?.links.instances : undefined
        read = await readSources(ops, [...(doc.links.instances ?? []), ...(earlier ?? [])])
        if (useProposals.getState().proposals[docId] === old) break
        if (attempt === MAX_READS)
          throw new ToolError('internal', 'The proposal kept changing while the library was read.')
      }
      const keep = old?.kind === 'edits' ? old : undefined
      const { db, lookup } = useAssets.getState()
      const now = documentOf(docId)
      checkBlueprint(now)
      const p: Proposal = {
        id: nextProposal++,
        kind: 'edits',
        ops: [...(keep?.ops ?? []), ...ops],
        selected: [...(keep?.selected ?? []), ...ops.map(() => true)],
        summary: keep ? `${keep.summary}\n\n${summary}` : summary,
        sources: { ...keep?.sources, ...read.sources },
        problems: { ...keep?.problems, ...read.problems }
      }
      const open = keep ? draftOf(now, keep, db, lookup) : null
      pinOps(now, open?.links ?? now.links, ops)
      store(docId, p)
      const first = keep?.ops.length ?? 0
      const results = draftOf(now, p, db, lookup)?.results.slice(first) ?? []
      return report(now, p, {
        results: results.map((r, i) => ({ op: first + i, ...r })),
        ...(old && !keep
          ? { replaced: 'The earlier proposal, a replacement blueprint, was replaced.' }
          : {})
      })
    },

    async importBlueprint(item, summary) {
      const doc = documentOf(docId)
      checkBlueprint(doc)
      if (doc.base) throw new ToolError('invalid-input', VARIANT_READ_ONLY)
      const p: Proposal = {
        id: nextProposal++,
        kind: 'import',
        ops: [],
        selected: [],
        item,
        summary,
        sources: {},
        problems: {}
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
