import { useState } from 'react'
import { conditionText, placeText } from '@core/sim'
import { Markdown } from '../components/Markdown'
import { RichText } from '../components/RichText'
import { useConfigProposals, type ConfigProposal } from '../store/config-proposals'
import { SMALL_BUTTON } from './form-styles'

/**
 * The agent's circuit debugger config proposal for a document: a scenario,
 * or breakpoints and watches (09 § Agent access). Accept adds them to the
 * blueprint's debug config; the blueprint itself does not change.
 */
export function ConfigProposalCard({
  docId
}: Readonly<{ docId: string }>): React.JSX.Element | null {
  const proposal = useConfigProposals((s) => s.proposals[docId])
  const [error, setError] = useState<string | null>(null)
  if (!proposal) return null
  const accept = (): void => {
    const result = useConfigProposals.getState().accept(docId)
    setError(result.ok ? null : result.message)
  }
  return (
    <div
      className="max-h-[35%] shrink-0 space-y-1.5 overflow-y-auto border-t border-accent/60 bg-panel-2 p-2"
      data-testid="config-proposal"
      data-kind={proposal.kind}
    >
      <div className="font-medium text-accent">{title(proposal)}</div>
      <details open={proposal.summary.length < 400}>
        <summary className="cursor-pointer text-[11px] text-ink-muted select-none">Summary</summary>
        <div className="mt-1">
          <Markdown text={proposal.summary} />
        </div>
      </details>
      <Items proposal={proposal} />
      <p className="m-0 text-[11px] text-ink-muted">
        Accept adds this to the blueprint’s debug config; the blueprint does not change.
      </p>
      {error && (
        <p className="m-0 text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button className={SMALL_BUTTON} onClick={accept} data-testid="config-proposal-accept">
          Accept
        </button>
        <button
          className={SMALL_BUTTON}
          onClick={() => useConfigProposals.getState().reject(docId)}
          data-testid="config-proposal-reject"
        >
          Reject
        </button>
      </div>
    </div>
  )
}

function title(p: ConfigProposal): string {
  if (p.kind === 'scenario') return `${p.replaces ? 'Replace' : 'New'} scenario: ${p.scenario.name}`
  const parts = [
    p.breakpoints.length ? `${p.breakpoints.length} breakpoint(s)` : '',
    p.watches.length ? `${p.watches.length} watch(es)` : ''
  ].filter(Boolean)
  return `Debug config: ${parts.join(', ')}`
}

function Items({ proposal: p }: Readonly<{ proposal: ConfigProposal }>): React.JSX.Element {
  if (p.kind === 'scenario') {
    const s = p.scenario
    return (
      <p className="m-0" data-testid="config-proposal-scenario">
        <span>
          {s.sources.length} sources, {s.injections.length} injections, {s.overrides.length}{' '}
          overrides
          {s.description ? ` · ${s.description}` : ''}
        </span>
      </p>
    )
  }
  return (
    <ul className="m-0 space-y-0.5 p-0">
      {p.breakpoints.map((bp) => (
        <li key={`b-${bp.id}`} className="list-none" data-testid="config-proposal-item">
          <span className="text-ink-muted">Break </span>
          <RichText text={bp.label ?? conditionText(bp.when)} />
          {bp.log !== undefined && <span className="text-ink-muted"> (log)</span>}
        </li>
      ))}
      {p.watches.map((w) => (
        <li key={`w-${w.id}`} className="list-none" data-testid="config-proposal-item">
          <span className="text-ink-muted">Watch </span>
          <RichText text={w.label ?? placeText(w.target.at)} />
        </li>
      ))}
    </ul>
  )
}
