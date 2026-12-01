import { signalKey, signalOfKey } from '@core/edit'
import { STATE_KINDS, type SignalId } from '@core/sim'
import { useAssets } from '../store/assets'
import {
  rowId,
  signalRow,
  TRACK_KINDS,
  type FrameRow,
  type SignalRow,
  type TrackDraft,
  type TrackKind
} from '../sim/scenario-draft'
import { AddButton, RemoveButton, SignalField } from './FormParts'
import { SELECT } from './form-styles'

/**
 * Editing a scenario track (docs/spec/09-circuit-debugger.md § Scenarios):
 * its kind and, per kind, its signal lists, frames, ticks and rate fields.
 * Without game data, signals are typed as `iron-plate`, `virtual/signal-A`
 * or `fluid/water`, since the picker needs the prototypes.
 */

const NUMBER = 'w-20 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums'
const TEXT = 'min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5'

/** One signal: the picker with game data, else a typed key. */
export function SignalPick({
  row,
  onChange,
  testId,
  placeholder = 'Signal'
}: Readonly<{
  row: SignalRow
  onChange(row: SignalRow): void
  testId: string
  placeholder?: string
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  if (db) {
    const value = row.key
      ? { ...signalOfKey(row.key), ...(row.quality ? { quality: row.quality } : {}) }
      : undefined
    return (
      <SignalField
        db={db}
        value={value}
        onPick={(s) =>
          // The pick replaces the whole signal, quality included.
          onChange({
            id: row.id,
            count: row.count,
            key: s ? signalKey(s.type, s.name) : '',
            ...(s?.quality ? { quality: s.quality } : {})
          })
        }
        placeholder={placeholder}
        testId={testId}
      />
    )
  }
  return (
    <input
      className={TEXT}
      value={row.key}
      placeholder={placeholder === 'Signal' ? 'iron-plate, virtual/signal-A' : placeholder}
      onChange={(e) => onChange({ ...row, key: e.target.value })}
      aria-label={placeholder}
      data-testid={testId}
    />
  )
}

/**
 * A value on the one signal a reading outputs on (a stop's train count on
 * `signal-C`, …): the signal is shown, only the count is asked for. The
 * rows are kept as at most one row on that signal (`rowsOnSignal`).
 */
function FixedSignalEditor({
  rows,
  signal,
  onChange,
  testId
}: Readonly<{
  rows: readonly SignalRow[]
  signal: SignalId
  onChange(rows: SignalRow[]): void
  testId: string
}>): React.JSX.Element {
  const row = rows[0]
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <span className="text-ink-muted">On</span>
      <SignalField db={null} value={signal} onPick={() => undefined} testId={`${testId}-fixed`} />
      <input
        className={NUMBER}
        value={row?.count ?? '0'}
        onChange={(e) =>
          onChange([{ ...signalRow(signal, 0), id: row?.id ?? rowId(), count: e.target.value }])
        }
        aria-label="Count"
        data-testid={`${testId}-count`}
      />
    </div>
  )
}

export function SignalListEditor({
  rows,
  onChange,
  testId,
  fixed
}: Readonly<{
  rows: readonly SignalRow[]
  onChange(rows: SignalRow[]): void
  testId: string
  /** The one signal the value is output on: only a count is asked for. */
  fixed?: SignalId
}>): React.JSX.Element {
  if (fixed)
    return <FixedSignalEditor rows={rows} signal={fixed} onChange={onChange} testId={testId} />
  const set = (i: number, row: SignalRow): void => onChange(rows.map((r, j) => (j === i ? row : r)))
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {rows.map((row, i) => (
        <div key={row.id} className="flex items-center gap-1">
          <SignalPick row={row} onChange={(r) => set(i, r)} testId={`${testId}-signal`} />
          <input
            className={NUMBER}
            value={row.count}
            onChange={(e) => set(i, { ...row, count: e.target.value })}
            aria-label="Count"
            data-testid={`${testId}-count`}
          />
          <RemoveButton
            label="Remove signal"
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
            testId={`${testId}-remove`}
          />
        </div>
      ))}
      <div>
        <AddButton
          label="signal"
          onClick={() => onChange([...rows, { id: rowId(), key: '', count: '1' }])}
          testId={`${testId}-add`}
        />
      </div>
    </div>
  )
}

function FramesEditor({
  frames,
  onChange,
  fixed
}: Readonly<{
  frames: readonly FrameRow[]
  onChange(frames: FrameRow[]): void
  fixed: SignalId | undefined
}>): React.JSX.Element {
  const set = (i: number, f: FrameRow): void => onChange(frames.map((x, j) => (j === i ? f : x)))
  return (
    <div className="flex flex-col gap-1.5">
      {frames.map((f, i) => (
        <div key={f.id} className="flex flex-col gap-1 rounded border border-edge/60 p-1">
          <div className="flex items-center gap-1">
            <span className="text-ink-muted">From tick</span>
            <input
              className={NUMBER}
              value={f.tick}
              onChange={(e) => set(i, { ...f, tick: e.target.value })}
              aria-label="Frame tick"
              data-testid="track-frame-tick"
            />
            <span className="flex-1" />
            <RemoveButton
              label="Remove frame"
              onClick={() => onChange(frames.filter((_, j) => j !== i))}
              testId="track-frame-remove"
            />
          </div>
          <SignalListEditor
            rows={f.signals}
            onChange={(signals) => set(i, { ...f, signals })}
            testId="track-frame-signals"
            fixed={fixed}
          />
        </div>
      ))}
      <div>
        <AddButton
          label="frame"
          onClick={() => {
            const last = frames.at(-1)
            const tick = last ? String((Number(last.tick) || 0) + 60) : '0'
            onChange([
              ...frames,
              {
                id: rowId(),
                tick,
                signals: last ? last.signals.map((s) => ({ ...s, id: rowId() })) : []
              }
            ])
          }}
          testId="track-frame-add"
        />
      </div>
    </div>
  )
}

function RateFields({
  d,
  set,
  fixed
}: Readonly<{
  d: TrackDraft
  set(change: Partial<TrackDraft>): void
  fixed: SignalId | undefined
}>): React.JSX.Element {
  return (
    <>
      <span className="text-ink-muted">Start with</span>
      <SignalListEditor
        rows={d.start}
        onChange={(start) => set({ start })}
        testId="track-start"
        fixed={fixed}
      />
      <span className="text-ink-muted">Add per tick</span>
      <SignalListEditor
        rows={d.perTick}
        onChange={(perTick) => set({ perTick })}
        testId="track-per-tick"
        fixed={fixed}
      />
      <div className="flex items-center gap-1">
        <span className="text-ink-muted">Min</span>
        <input
          className={NUMBER}
          value={d.min}
          onChange={(e) => set({ min: e.target.value })}
          aria-label="Min"
        />
        <span className="text-ink-muted">Max</span>
        <input
          className={NUMBER}
          value={d.max}
          onChange={(e) => set({ max: e.target.value })}
          aria-label="Max"
        />
      </div>
      {d.whileOther ? (
        <span className="text-ink-muted">
          Changes while a condition holds (set in the scenario file).{' '}
          <button
            type="button"
            className="underline"
            onClick={() => set({ whileOther: undefined })}
          >
            Remove it
          </button>
        </span>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-ink-muted">Only while entity #</span>
          <input
            className={NUMBER}
            value={d.whileEntity}
            placeholder="any"
            onChange={(e) => set({ whileEntity: e.target.value })}
            aria-label="While entity"
            data-testid="track-while-entity"
          />
          <select
            className={SELECT}
            value={d.whileState}
            onChange={(e) => set({ whileState: e.target.value })}
            aria-label="While state"
          >
            {STATE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select
            className={SELECT}
            value={d.whileTo}
            onChange={(e) => set({ whileTo: e.target.value as TrackDraft['whileTo'] })}
            aria-label="While state value"
          >
            <option value="any">is set</option>
            <option value="true">is true</option>
            <option value="false">is false</option>
          </select>
        </div>
      )}
    </>
  )
}

export function TrackEditor({
  draft: d,
  onChange,
  fixed
}: Readonly<{
  draft: TrackDraft
  onChange(draft: TrackDraft): void
  /** The one signal a reading outputs on, when its settings choose one. */
  fixed?: SignalId
}>): React.JSX.Element {
  const set = (change: Partial<TrackDraft>): void => onChange({ ...d, ...change })
  return (
    <div className="flex flex-col gap-1.5" data-testid="track-editor">
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Value</span>
        <select
          className={SELECT}
          value={d.kind}
          onChange={(e) => set({ kind: e.target.value as TrackKind })}
          data-testid="track-kind"
        >
          {TRACK_KINDS.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {d.kind === 'constant' && (
        <SignalListEditor
          rows={d.signals}
          onChange={(signals) => set({ signals })}
          testId="track-signals"
          fixed={fixed}
        />
      )}
      {(d.kind === 'keyframes' || d.kind === 'periodic') && (
        <div className="flex items-center gap-1.5">
          {d.kind === 'keyframes' ? (
            <select
              className={SELECT}
              value={d.interpolate}
              onChange={(e) => set({ interpolate: e.target.value as TrackDraft['interpolate'] })}
              aria-label="Between keyframes"
            >
              <option value="hold">hold each frame</option>
              <option value="linear">linear between frames</option>
            </select>
          ) : (
            <>
              <span className="text-ink-muted">Repeat every</span>
              <input
                className={NUMBER}
                value={d.period}
                onChange={(e) => set({ period: e.target.value })}
                aria-label="Period"
                data-testid="track-period"
              />
              <span className="text-ink-muted">ticks</span>
            </>
          )}
        </div>
      )}
      {(d.kind === 'keyframes' || d.kind === 'periodic') && (
        <FramesEditor frames={d.frames} onChange={(frames) => set({ frames })} fixed={fixed} />
      )}
      {d.kind === 'pulse' && (
        <>
          <label className="flex items-center gap-1.5">
            <span className="w-14 text-ink-muted">On ticks</span>
            <input
              className={TEXT}
              value={d.ticks}
              placeholder="60, 120, 180"
              onChange={(e) => set({ ticks: e.target.value })}
              data-testid="track-ticks"
            />
          </label>
          <SignalListEditor
            rows={d.signals}
            onChange={(signals) => set({ signals })}
            testId="track-signals"
            fixed={fixed}
          />
        </>
      )}
      {d.kind === 'rate' && <RateFields d={d} set={set} fixed={fixed} />}
    </div>
  )
}
