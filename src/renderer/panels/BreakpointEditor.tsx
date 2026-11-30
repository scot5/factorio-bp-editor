import { useState } from 'react'
import type { Breakpoint, SimComparator } from '@core/sim'
import { draftToBreakpoint, type Draft, type DraftKind } from '../sim/breakpoint-draft'
import { SignalAtFields, type SignalMode } from './SignalAtFields'
import { SELECT } from './form-styles'

/**
 * The breakpoint form (docs/spec/09-circuit-debugger.md § Breakpoints): one
 * condition on one place of an entity, the hit mode, and an optional
 * tracepoint message.
 */

const KINDS: readonly [DraftKind, string][] = [
  ['compare', 'compares'],
  ['crosses', 'crosses'],
  ['changed', 'changes'],
  ['state', 'state'],
  ['train', 'train event']
]

const TRAIN_EVENTS: readonly [Draft['trainEvent'], string][] = [
  ['sets-off', 'sets off'],
  ['held', 'is held'],
  ['arrives', 'arrives'],
  ['leaves', 'leaves']
]

const OPS: readonly SimComparator[] = ['<', '>', '=', '≠', '≤', '≥']

const HIT_MODES: readonly [Draft['hitMode'], string][] = [
  ['every', 'every hit'],
  ['nth', 'only hit n'],
  ['from', 'from hit n on'],
  ['multiple', 'every n-th hit']
]

const SIGNAL_ONLY: readonly SignalMode[] = [['signal', 'signal']]
const ANY_SIGNAL: readonly SignalMode[] = [
  ['signal', 'signal'],
  ['anything', 'anything'],
  ['everything', 'everything']
]

const INPUT = 'w-20 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums'

export function BreakpointEditor({
  initial,
  id,
  enabled,
  entityName,
  combinator,
  states,
  onSave,
  onCancel
}: Readonly<{
  initial: Draft
  id: string
  enabled: boolean
  entityName: string
  combinator: boolean
  /** State fields the entity has (for state conditions). */
  states: readonly string[]
  onSave(bp: Breakpoint): void
  onCancel(): void
}>): React.JSX.Element {
  const [d, setD] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const set = (change: Partial<Draft>): void => {
    setD((prev) => ({ ...prev, ...change }))
    setError(null)
  }
  const save = (): void => {
    const result = draftToBreakpoint(d, id, enabled)
    if (result.ok) onSave(result.breakpoint)
    else setError(result.message)
  }
  const stateChoices = states.includes(d.state) ? states : [d.state, ...states]

  return (
    <form
      className="flex flex-col gap-1.5 rounded border border-accent/50 p-2 text-[12px]"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      data-testid="breakpoint-editor"
    >
      <div className="font-medium">
        {d.kind === 'train' ? 'Break on a train event' : `Break on ${entityName} #${d.entity}`}
      </div>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">When</span>
        <select
          className={SELECT}
          value={d.kind}
          onChange={(e) => set({ kind: e.target.value as DraftKind })}
          data-testid="breakpoint-kind"
        >
          {KINDS.map(([k, label]) => (
            <option
              key={k}
              value={k}
              disabled={(k === 'state' && states.length === 0) || (k !== 'train' && d.entity === 0)}
            >
              {label}
            </option>
          ))}
        </select>
      </label>
      {d.kind === 'train' && <TrainFields d={d} set={set} />}
      {d.kind === 'state' && <StateFields d={d} set={set} choices={stateChoices} />}
      {d.kind !== 'train' && d.kind !== 'state' && (
        <SignalFields d={d} set={set} combinator={combinator} />
      )}
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Hits</span>
        <select
          className={SELECT}
          value={d.hitMode}
          onChange={(e) => set({ hitMode: e.target.value as Draft['hitMode'] })}
          data-testid="breakpoint-hit-mode"
        >
          {HIT_MODES.map(([m, label]) => (
            <option key={m} value={m}>
              {label}
            </option>
          ))}
        </select>
        {d.hitMode !== 'every' && (
          <input
            className={INPUT}
            value={d.hitN}
            onChange={(e) => set({ hitN: e.target.value })}
            aria-label="n"
            data-testid="breakpoint-hit-n"
          />
        )}
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-ink-muted">
          Log message instead of pausing (signals as {'{[item=iron-plate]}'})
        </span>
        <input
          className="rounded border border-edge bg-panel-2 px-1.5 py-0.5"
          value={d.log}
          onChange={(e) => set({ log: e.target.value })}
          data-testid="breakpoint-log"
        />
      </label>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Label</span>
        <input
          className="min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
          value={d.label}
          onChange={(e) => set({ label: e.target.value })}
          data-testid="breakpoint-label"
        />
      </label>
      {error && (
        <p className="m-0 text-danger" role="alert" data-testid="breakpoint-error">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="breakpoint-save">
          Save
        </button>
      </div>
    </form>
  )
}

type SetDraft = (change: Partial<Draft>) => void

function StateFields({
  d,
  set,
  choices
}: Readonly<{ d: Draft; set: SetDraft; choices: readonly string[] }>): React.JSX.Element {
  return (
    <label className="flex items-center gap-1.5">
      <span className="w-14 text-ink-muted">State</span>
      <select
        className={SELECT}
        value={d.state}
        onChange={(e) => set({ state: e.target.value })}
        data-testid="breakpoint-state"
      >
        {choices.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      <select
        className={SELECT}
        value={d.stateTo}
        onChange={(e) => set({ stateTo: e.target.value as Draft['stateTo'] })}
        data-testid="breakpoint-state-to"
      >
        <option value="any">is set</option>
        <option value="true">is true</option>
        <option value="false">is false</option>
      </select>
    </label>
  )
}

function SignalFields({
  d,
  set,
  combinator
}: Readonly<{ d: Draft; set: SetDraft; combinator: boolean }>): React.JSX.Element {
  return (
    <>
      <SignalAtFields
        draft={d}
        set={set}
        combinator={combinator}
        modes={d.kind === 'crosses' ? SIGNAL_ONLY : ANY_SIGNAL}
        testId="breakpoint"
      />
      {d.kind === 'compare' && (
        <label className="flex items-center gap-1.5">
          <span className="w-14 text-ink-muted">Is</span>
          <select
            className={SELECT}
            value={d.op}
            onChange={(e) => set({ op: e.target.value as SimComparator })}
            data-testid="breakpoint-op"
          >
            {OPS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          <input
            className={INPUT}
            value={d.value}
            onChange={(e) => set({ value: e.target.value })}
            aria-label="Value"
            data-testid="breakpoint-value"
          />
        </label>
      )}
      {d.kind === 'crosses' && (
        <label className="flex items-center gap-1.5">
          <span className="w-14 text-ink-muted">Crosses</span>
          <input
            className={INPUT}
            value={d.threshold}
            onChange={(e) => set({ threshold: e.target.value })}
            aria-label="Threshold"
            data-testid="breakpoint-threshold"
          />
          <select
            className={SELECT}
            value={d.direction}
            onChange={(e) => set({ direction: e.target.value as Draft['direction'] })}
            data-testid="breakpoint-direction"
          >
            <option value="up">upwards</option>
            <option value="down">downwards</option>
            <option value="either">either way</option>
          </select>
        </label>
      )}
    </>
  )
}

function TrainFields({ d, set }: Readonly<{ d: Draft; set: SetDraft }>): React.JSX.Element {
  return (
    <>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">A train</span>
        <select
          className={SELECT}
          value={d.trainEvent}
          onChange={(e) => set({ trainEvent: e.target.value as Draft['trainEvent'] })}
          data-testid="breakpoint-train-event"
        >
          {TRAIN_EVENTS.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Train #</span>
        <input
          className={INPUT}
          value={d.train}
          placeholder="any"
          onChange={(e) => set({ train: e.target.value })}
          data-testid="breakpoint-train"
        />
      </label>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Station</span>
        <input
          className="min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
          value={d.station}
          placeholder="any"
          onChange={(e) => set({ station: e.target.value })}
          data-testid="breakpoint-station"
        />
      </label>
    </>
  )
}
