import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { describeOp, type AgentOp, type OpNames } from '@core/agent'
import type { LibraryIndex } from '@core/library'
import type { Instance } from '@core/subbp'
import { Markdown } from '../components/Markdown'
import { useAnalysis } from '../store/analysis'
import { useAssets } from '../store/assets'
import { useProposalDeltas } from '../store/diff'
import { useDocuments } from '../store/documents'
import { useLibrary } from '../store/library'
import { draftOf, useProposals } from '../store/proposals'
import { DeltaSections } from './DeltaSections'
import { SMALL_BUTTON } from './form-styles'

/** The agent's open proposal for a document: review, preview and accept (07 § Proposal review). */
export function ProposalCard({ docId }: Readonly<{ docId: string }>): React.JSX.Element | null {
  const proposal = useProposals((s) => s.proposals[docId])
  const preview = useProposals((s) => s.preview)
  const doc = useDocuments((s) => s.documents.find((d) => d.id === docId))
  const db = useAssets((s) => s.db)
  const lookup = useAssets((s) => s.lookup)
  const settings = useAnalysis((s) => s.settings)
  const index = useLibrary((s) => s.index)
  const [error, setError] = useState<string | null>(null)
  const draft = proposal && doc ? draftOf(doc, proposal, db, lookup) : null
  const before = draft?.before ?? null
  const after = draft?.after ?? null
  // Power, production and material deltas come from the analysis worker (06 § 7).
  useEffect(
    () => useProposalDeltas.getState().run(before, after, db, settings),
    [before, after, db, settings]
  )
  const deltas = useProposalDeltas((s) => (s.after === after ? s.report : null))
  if (!proposal || !doc) return null
  const counts = draft?.diff.counts
  const okCount = draft?.results.filter((r) => r.ok).length ?? 0
  const selectedCount = proposal.selected.filter(Boolean).length
  const keys = opKeys(proposal.ops)
  const names = {
    ...opNames(index, [...(doc.links.instances ?? []), ...(draft?.links.instances ?? [])]),
    variant: doc.base !== undefined
  }
  const focusOp = (index: number | null): void => useProposals.getState().setFocus(index)
  const accept = (onlySelected: boolean): void => {
    const result = useProposals.getState().accept(docId, onlySelected)
    setError(result.ok ? null : result.message)
  }

  return (
    <div
      className="max-h-[45%] shrink-0 space-y-1.5 overflow-y-auto border-t border-accent/60 bg-panel-2 p-2"
      data-testid="proposal-card"
    >
      <div className="flex items-center gap-2">
        <span className="font-medium text-accent">Proposal</span>
        {counts && (
          <span className="text-[11px] text-ink-muted" data-testid="proposal-counts">
            +{counts.added} −{counts.removed} ~{counts.changed}
            {counts.wires_added + counts.wires_removed > 0 &&
              ` · wires +${counts.wires_added} −${counts.wires_removed}`}
          </span>
        )}
        <label className="ml-auto flex items-center gap-1 text-[11px] text-ink-muted">
          <input
            type="checkbox"
            checked={preview}
            onChange={(e) => useProposals.getState().setPreview(e.target.checked)}
            data-testid="proposal-preview"
          />
          <span>Show on canvas</span>
        </label>
      </div>
      <details open={proposal.summary.length < 400}>
        <summary className="cursor-pointer text-[11px] text-ink-muted select-none">Summary</summary>
        <div className="mt-1">
          <Markdown text={proposal.summary} />
        </div>
      </details>
      {proposal.kind === 'import' ? (
        <p data-testid="proposal-import">
          Replace the blueprint with a new one ({(draft?.after.entities ?? []).length} entities).
        </p>
      ) : (
        <ul className="space-y-0.5">
          {proposal.ops.map((op, i) => {
            const result = draft?.results[i]
            return (
              <li
                key={keys[i]}
                className="flex items-start gap-1.5"
                onMouseEnter={() => focusOp(i)}
                onMouseLeave={() => focusOp(null)}
                onFocus={() => focusOp(i)}
                onBlur={() => focusOp(null)}
                data-testid={`proposal-op-${i}`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={proposal.selected[i] ?? false}
                  onChange={() => useProposals.getState().toggle(docId, i)}
                  data-testid={`proposal-op-check-${i}`}
                />
                <div className="min-w-0 flex-1">
                  <div className={clsx(result && !result.ok && 'text-ink-muted line-through')}>
                    {describeOp(op, names, result)}
                  </div>
                  {result && !result.ok && (
                    <div className="text-[11px] text-danger">Cannot apply: {result.error}</div>
                  )}
                  {result?.warnings?.map((w) => (
                    <div key={w} className="text-[11px] text-accent">
                      {w}
                    </div>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {deltas && (
        <div className="-mx-2" data-testid="proposal-deltas">
          <DeltaSections report={deltas} prefix="proposal" />
        </div>
      )}
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        <button
          className="rounded bg-accent px-2 py-0.5 font-medium text-accent-ink disabled:opacity-40"
          disabled={proposal.kind === 'edits' && okCount === 0}
          onClick={() => accept(false)}
          data-testid="proposal-accept"
        >
          Accept
        </button>
        {proposal.kind === 'edits' && selectedCount < proposal.ops.length && (
          <button
            className={SMALL_BUTTON}
            disabled={selectedCount === 0}
            onClick={() => accept(true)}
            data-testid="proposal-accept-selected"
          >
            Accept selected ({selectedCount})
          </button>
        )}
        <button
          className={clsx(SMALL_BUTTON, 'text-danger')}
          onClick={() => useProposals.getState().reject(docId)}
          data-testid="proposal-reject"
        >
          Reject
        </button>
      </div>
    </div>
  )
}

/**
 * React keys for the ops: the op itself, numbered when it repeats. Ops are
 * only ever appended, so an op keeps its key while the proposal grows.
 */
function opKeys(ops: readonly AgentOp[]): string[] {
  const seen = new Map<string, number>()
  return ops.map((op) => {
    const text = JSON.stringify(op)
    const n = (seen.get(text) ?? 0) + 1
    seen.set(text, n)
    return `${text}#${n}`
  })
}

/** Titles for instance ops: library entries, and instances of the document or the draft. */
function opNames(index: LibraryIndex, instances: readonly Instance[]): OpNames {
  return {
    entry: (id) => index.entries.find((e) => e.id === id)?.title,
    instance: (id) => instances.find((i) => i.id === id)?.title
  }
}
