import { useState } from 'react'
import type { ReadingKind, SignalId } from '@core/sim'
import { draftToTrack, newTrackDraft, rowsOnSignal, type SignalRow } from '../sim/scenario-draft'
import { useDebug } from '../store/debug'
import { SELECT } from './form-styles'
import { SignalListEditor } from './TrackEditor'

/**
 * Setting a value by hand (docs/spec/09-circuit-debugger.md § Overrides): a
 * reading's value, or signals injected on a network, from the next tick on
 * until cleared. Recorded in the run's manual track.
 */

export interface OverrideEditing {
  mode: 'reading' | 'inject'
  entity: number
  rows: SignalRow[]
}

export function DebugOverride({
  docId,
  editing,
  readings,
  signals,
  connectors,
  onClose
}: Readonly<{
  docId: string
  editing: OverrideEditing
  readings: readonly ReadingKind[]
  /** The one signal a reading outputs on, where its settings choose one. */
  signals: Partial<Record<ReadingKind, SignalId>>
  connectors: readonly [number, string][]
  onClose(): void
}>): React.JSX.Element {
  const [reading, setReading] = useState<ReadingKind | undefined>(readings[0])
  const [connector, setConnector] = useState(connectors[0]?.[0] ?? 1)
  const fixedOf = (r: ReadingKind | undefined): SignalId | undefined =>
    editing.mode === 'reading' && r ? signals[r] : undefined
  // The value now on the reading's signal, from the entity's output.
  const [rows, setRows] = useState(() => {
    const fixed = fixedOf(readings[0])
    return fixed ? rowsOnSignal(editing.rows, fixed, false) : editing.rows
  })
  const fixed = fixedOf(reading)
  const [error, setError] = useState<string | null>(null)
  const target =
    editing.mode === 'reading'
      ? reading && { entity: { entity: editing.entity }, reading }
      : { network: { entity: { entity: editing.entity }, connector } }
  const apply = (clear: boolean): void => {
    if (!target) return
    if (clear) {
      useDebug.getState().override(docId, target, null)
      onClose()
      return
    }
    const parsed = draftToTrack({ ...newTrackDraft('constant'), signals: rows })
    if (!parsed.ok || parsed.value.kind !== 'constant') {
      setError(parsed.ok ? null : parsed.message)
      return
    }
    useDebug.getState().override(docId, target, parsed.value.signals)
    onClose()
  }
  return (
    <form
      className="mt-1.5 flex flex-col gap-1.5 rounded border border-accent/50 p-2"
      onSubmit={(e) => {
        e.preventDefault()
        apply(false)
      }}
      data-testid="override-editor"
    >
      <div className="font-medium">
        {editing.mode === 'reading' ? 'Set a reading' : 'Inject signals'}
      </div>
      {editing.mode === 'reading' ? (
        <select
          className={SELECT}
          value={reading ?? ''}
          onChange={(e) => {
            const next = e.target.value as ReadingKind
            const on = fixedOf(next)
            // The value moves to the new reading's signal, as the simulator would sum it.
            if (on) setRows(rowsOnSignal(rows, on, true))
            setReading(next)
          }}
          aria-label="Reading"
          data-testid="override-reading"
        >
          {readings.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      ) : (
        <select
          className={SELECT}
          value={connector}
          onChange={(e) => setConnector(Number(e.target.value))}
          aria-label="Network"
          data-testid="override-connector"
        >
          {connectors.map(([c, label]) => (
            <option key={c} value={c}>
              {label}
            </option>
          ))}
        </select>
      )}
      <SignalListEditor rows={rows} onChange={setRows} testId="override-signals" fixed={fixed} />
      <p className="m-0 text-ink-muted">
        From the next tick on, until cleared. Stepping back before it and running on forgets it.
      </p>
      {error && (
        <p className="m-0 text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => apply(true)}
          data-testid="override-clear"
        >
          Clear
        </button>
        <button type="submit" className="btn btn-primary" data-testid="override-set">
          Set
        </button>
      </div>
    </form>
  )
}
