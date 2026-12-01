import { useId, useState } from 'react'
import type { Scenario } from '@core/sim'
import { RichText } from '../components/RichText'
import {
  arrivalText,
  arrivalToDraft,
  COMPARATORS,
  draftToArrival,
  draftToTrain,
  entryChoice,
  LEAVE_KINDS,
  newArrivalDraft,
  newLeaveDraft,
  newTrainDraft,
  renamed,
  SLOT_PREFIX,
  trainText,
  trainToDraft,
  withEntryChoice,
  type Arrival,
  type ArrivalDraft,
  type LeaveDraft,
  type LeaveKind,
  type TrainDef,
  type TrainDraft
} from '../sim/train-draft'
import { AddButton, RemoveButton } from './FormParts'
import { SELECT, SMALL_BUTTON } from './form-styles'
import { PartRow } from './PartRow'
import { SignalListEditor, SignalPick } from './TrackEditor'

/**
 * A scenario's trains and arrivals in the Scenario section
 * (docs/spec/09-circuit-debugger.md § Trains): lists with Edit and remove,
 * and their forms.
 */

const NUMBER = 'w-20 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums'
const TEXT = 'min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5'

type Editing =
  | { kind: 'train'; original?: TrainDef; draft: TrainDraft }
  | { kind: 'arrival'; original?: Arrival; draft: ArrivalDraft }

/** Replaces `original` in `list` (found by identity), or appends; undefined when it is gone. */
function replaced<T>(list: readonly T[], original: T | undefined, next: T): T[] | undefined {
  if (original === undefined) return [...list, next]
  const i = list.indexOf(original)
  return i < 0 ? undefined : list.map((x, j) => (j === i ? next : x))
}

export interface StopInfo {
  entity: number
  station: string
  /** The guessed entry signal. */
  entrySignal?: number
}

/** Each stop's entry signal: the guess, another rail signal, or none (§ Train stops). */
function EntrySignals({
  scenario: s,
  stops,
  railSignals,
  onChange
}: Readonly<{
  scenario: Scenario
  stops: readonly StopInfo[]
  railSignals: readonly number[]
  onChange(s: Scenario): void
}>): React.JSX.Element | null {
  if (stops.length === 0) return null
  return (
    <div className="flex flex-col gap-1" data-testid="scenario-entry-signals">
      <span className="text-ink-muted" title="Red while a train is in the stop's block">
        Entry signals
      </span>
      {stops.map((st) => {
        const choice = entryChoice(s, st.entity)
        const missing = typeof choice === 'number' && !railSignals.includes(choice)
        return (
          <label key={st.entity} className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate">
              stop #{st.entity} <RichText text={st.station} className="inline" />
            </span>
            <select
              className={SELECT}
              value={String(choice)}
              onChange={(e) => {
                const v = e.target.value
                const next = v === 'guess' || v === 'none' ? v : Number(v)
                onChange(withEntryChoice(s, st.entity, next))
              }}
              data-testid="entry-signal"
            >
              <option value="guess">
                {st.entrySignal === undefined ? 'none found' : `#${st.entrySignal} (nearest)`}
              </option>
              <option value="none">none</option>
              {missing && <option value={choice}>#{choice} (missing)</option>}
              {railSignals.map((e) => (
                <option key={e} value={e}>
                  #{e}
                </option>
              ))}
            </select>
          </label>
        )
      })}
    </div>
  )
}

export function ScenarioTrains({
  scenario: s,
  stops,
  railSignals,
  missing,
  onChange
}: Readonly<{
  scenario: Scenario
  stops: readonly StopInfo[]
  railSignals: readonly number[]
  /** Whether arrival `i` is unbound. */
  missing(index: number): boolean
  onChange(s: Scenario): void
}>): React.JSX.Element {
  const [editing, setEditing] = useState<Editing | null>(null)
  const [error, setError] = useState<string | null>(null)
  const edit = (e: Editing | null): void => {
    setEditing(e)
    setError(null)
  }
  const names = new Map(s.trains.map((t) => [t.id, t.name]))
  const stations = [...new Set(stops.map((x) => x.station))]

  const saveTrain = (e: Extract<Editing, { kind: 'train' }>): void => {
    const taken = s.trains.filter((t) => t !== e.original).map((t) => t.id)
    const parsed = draftToTrain(e.draft, taken)
    if (!parsed.ok) return setError(parsed.message)
    const trains = replaced(s.trains, e.original, parsed.value)
    if (!trains) return setError('This train was removed meanwhile.')
    onChange(renamed({ ...s, trains }, e.original?.id, parsed.value.id))
    edit(null)
  }
  const saveArrival = (e: Extract<Editing, { kind: 'arrival' }>): void => {
    const parsed = draftToArrival(e.draft)
    if (!parsed.ok) return setError(parsed.message)
    const arrivals = replaced(s.arrivals, e.original, parsed.value)
    if (!arrivals) return setError('This arrival was removed meanwhile.')
    onChange({ ...s, arrivals })
    edit(null)
  }

  return (
    <div className="flex flex-col gap-1" data-testid="scenario-trains">
      <div className="flex items-center gap-1.5">
        <span className="text-ink-muted">Trains ({s.trains.length})</span>
        <span className="flex-1" />
        <button
          type="button"
          className={SMALL_BUTTON}
          onClick={() =>
            edit({
              kind: 'train',
              draft: newTrainDraft(Math.max(0, ...s.trains.map((t) => t.id)) + 1)
            })
          }
          data-testid="scenario-train-add"
        >
          Add train
        </button>
      </div>
      {s.trains.map((t, i) => (
        <PartRow
          key={`t${t.id}:${i}`}
          text={trainText(t)}
          missing={false}
          onEdit={() => edit({ kind: 'train', original: t, draft: trainToDraft(t) })}
          onRemove={() => onChange({ ...s, trains: s.trains.filter((_, j) => j !== i) })}
          testId="scenario-train"
        />
      ))}
      <EntrySignals scenario={s} stops={stops} railSignals={railSignals} onChange={onChange} />
      <div className="flex items-center gap-1.5">
        <span className="text-ink-muted">Arrivals ({s.arrivals.length})</span>
        <span className="flex-1" />
        <button
          type="button"
          className={SMALL_BUTTON}
          disabled={s.trains.length === 0}
          title={s.trains.length === 0 ? 'Add a train first' : undefined}
          onClick={() =>
            edit({
              kind: 'arrival',
              draft: newArrivalDraft(
                s.trains[0]?.id ?? 1,
                stations[0] ?? '',
                Math.max(60, ...s.arrivals.map((a) => a.tick + 600))
              )
            })
          }
          data-testid="scenario-arrival-add"
        >
          Add arrival
        </button>
      </div>
      {s.arrivals.map((a, i) => (
        <PartRow
          key={`a${i}:${a.train}:${a.tick}`}
          text={arrivalText(a, names.get(a.train))}
          missing={missing(i)}
          onEdit={() => edit({ kind: 'arrival', original: a, draft: arrivalToDraft(a) })}
          onRemove={() => onChange({ ...s, arrivals: s.arrivals.filter((_, j) => j !== i) })}
          testId="scenario-arrival"
        />
      ))}
      {editing && (
        <form
          className="flex flex-col gap-1.5 rounded border border-accent/50 p-2"
          onSubmit={(ev) => {
            ev.preventDefault()
            if (editing.kind === 'train') saveTrain(editing)
            else saveArrival(editing)
          }}
          data-testid={`scenario-${editing.kind}-editor`}
        >
          {editing.kind === 'train' ? (
            <TrainForm
              draft={editing.draft}
              onChange={(draft) => {
                setEditing({ ...editing, draft })
                setError(null)
              }}
            />
          ) : (
            <ArrivalForm
              draft={editing.draft}
              trains={s.trains}
              stations={stations}
              stops={stops}
              onChange={(draft) => {
                setEditing({ ...editing, draft })
                setError(null)
              }}
            />
          )}
          {error && (
            <p className="m-0 text-danger" role="alert" data-testid="scenario-train-error">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <button type="button" className="btn" onClick={() => edit(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" data-testid="scenario-train-save">
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function TrainForm({
  draft: d,
  onChange
}: Readonly<{ draft: TrainDraft; onChange(d: TrainDraft): void }>): React.JSX.Element {
  return (
    <>
      <div className="font-medium">Train</div>
      <div className="flex items-center gap-1.5">
        <span className="text-ink-muted">Id</span>
        <input
          className={NUMBER}
          value={d.id}
          onChange={(e) => onChange({ ...d, id: e.target.value })}
          aria-label="Train id"
          title="The id a stop reads as its stopped train"
          data-testid="train-id"
        />
        <input
          className={TEXT}
          value={d.name}
          maxLength={200}
          placeholder="Name"
          onChange={(e) => onChange({ ...d, name: e.target.value })}
          aria-label="Train name"
          data-testid="train-name"
        />
      </div>
      <span className="text-ink-muted">Cargo at the start</span>
      <SignalListEditor
        rows={d.cargo}
        onChange={(cargo) => onChange({ ...d, cargo })}
        testId="train-cargo"
      />
      <label className="flex items-center gap-1.5">
        <span className="text-ink-muted">Holds</span>
        <input
          className={NUMBER}
          value={d.capacity}
          placeholder="any"
          onChange={(e) => onChange({ ...d, capacity: e.target.value })}
          title="Total cargo when full (for the “cargo full” condition)"
          data-testid="train-capacity"
        />
      </label>
    </>
  )
}

function ArrivalForm({
  draft: d,
  trains,
  stations,
  stops,
  onChange
}: Readonly<{
  draft: ArrivalDraft
  trains: readonly TrainDef[]
  stations: readonly string[]
  stops: readonly { entity: number; station: string }[]
  onChange(d: ArrivalDraft): void
}>): React.JSX.Element {
  const listId = useId()
  const set = (change: Partial<ArrivalDraft>): void => onChange({ ...d, ...change })
  const field = (
    key: 'tick' | 'travel' | 'approach' | 'entering',
    label: string,
    title?: string
  ): React.JSX.Element => (
    <label className="flex items-center gap-1" title={title}>
      <span className="text-ink-muted">{label}</span>
      <input
        className={NUMBER}
        value={d[key]}
        onChange={(e) => set({ [key]: e.target.value })}
        data-testid={`arrival-${key}`}
      />
    </label>
  )
  return (
    <>
      <div className="font-medium">Arrival</div>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Train</span>
        <select
          className={SELECT}
          value={d.train}
          onChange={(e) => set({ train: e.target.value })}
          data-testid="arrival-train"
        >
          {!trains.some((t) => String(t.id) === d.train) && (
            <option value={d.train}>#{d.train}</option>
          )}
          {trains.map((t) => (
            <option key={t.id} value={t.id}>
              #{t.id}
              {t.name ? ` ${t.name}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Station</span>
        <input
          className={TEXT}
          value={d.station}
          list={listId}
          maxLength={500}
          onChange={(e) => set({ station: e.target.value, stop: '' })}
          data-testid="arrival-station"
        />
        <datalist id={listId}>
          {stations.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </label>
      {/* Rich text names ("[item=iron-plate] Unload") shown as the game does. */}
      {d.station.includes('[') && <RichText text={d.station} className="pl-16 text-ink-muted" />}
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Stop</span>
        <select
          className={SELECT}
          value={d.stop}
          onChange={(e) => set({ stop: e.target.value })}
          data-testid="arrival-stop"
        >
          <option value="">any stop of that name</option>
          {d.stop && !stops.some((x) => String(x.entity) === d.stop) && (
            <option value={d.stop}>{stopLabel(d.stop)} (missing)</option>
          )}
          {stops
            .filter((x) => x.station === d.station || String(x.entity) === d.stop)
            .map((x) => (
              <option key={x.entity} value={x.entity}>
                stop #{x.entity}
              </option>
            ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        {field('tick', 'Sets off at tick')}
        {field('travel', 'Ticks on the way')}
        {field(
          'entering',
          'Starts entering station',
          'Ticks before it stops that it passes the entry signal, which turns red (at most its time on the way)'
        )}
        {field(
          'approach',
          'Moves in after waiting',
          'When it waited for the stop: ticks after the stop frees up before it moves in (at least 1; the entry signal is green meanwhile)'
        )}
      </div>
      <span className="text-ink-muted">Leaves when</span>
      <LeaveEditor list={d.leave} onChange={(leave) => set({ leave })} />
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={d.load}
          onChange={(e) => set({ load: e.target.checked })}
          data-testid="arrival-load"
        />
        <span>Cargo changes while stopped</span>
      </label>
      {d.load && (
        <>
          <span className="text-ink-muted">Per tick</span>
          <SignalListEditor
            rows={d.perTick}
            onChange={(perTick) => set({ perTick })}
            testId="arrival-per-tick"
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
        </>
      )}
    </>
  )
}

/** A stored stop: "stop #12", or a shared scenario's "slot a". */
const stopLabel = (stop: string): string =>
  stop.startsWith(SLOT_PREFIX) ? `slot ${stop.slice(SLOT_PREFIX.length)}` : `stop #${stop}`

const COUNT_KINDS: ReadonlySet<LeaveKind> = new Set(['item', 'fluid', 'circuit'])

function LeaveEditor({
  list,
  onChange
}: Readonly<{
  list: readonly LeaveDraft[]
  onChange(list: LeaveDraft[]): void
}>): React.JSX.Element {
  const set = (i: number, c: LeaveDraft): void => onChange(list.map((x, j) => (j === i ? c : x)))
  return (
    <div className="flex flex-col gap-1" data-testid="arrival-leave">
      {list.length === 0 && <span className="text-ink-muted">At once (no condition)</span>}
      {list.map((c, i) => (
        <div key={c.row} className="flex flex-wrap items-center gap-1">
          {i > 0 && (
            <select
              className={SELECT}
              value={c.join}
              onChange={(e) => set(i, { ...c, join: e.target.value as LeaveDraft['join'] })}
              aria-label="Join"
              title="AND binds before OR, as in the game"
            >
              <option value="and">and</option>
              <option value="or">or</option>
            </select>
          )}
          <select
            className={SELECT}
            value={c.kind}
            onChange={(e) => set(i, { ...c, kind: e.target.value as LeaveKind })}
            aria-label="Condition"
            data-testid="leave-kind"
          >
            {LEAVE_KINDS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          {(c.kind === 'time' || c.kind === 'inactivity') && (
            <>
              <input
                className={NUMBER}
                value={c.ticks}
                onChange={(e) => set(i, { ...c, ticks: e.target.value })}
                aria-label="Ticks"
                data-testid="leave-ticks"
              />
              <span className="text-ink-muted">ticks</span>
            </>
          )}
          {COUNT_KINDS.has(c.kind) && <CountFields c={c} onChange={(x) => set(i, x)} />}
          <span className="flex-1" />
          <RemoveButton
            label="Remove condition"
            onClick={() => onChange(list.filter((_, j) => j !== i))}
            testId="leave-remove"
          />
        </div>
      ))}
      <div>
        <AddButton
          label="condition"
          onClick={() => onChange([...list, { ...newLeaveDraft('time'), join: 'and' }])}
          testId="leave-add"
        />
      </div>
    </div>
  )
}

function CountFields({
  c,
  onChange
}: Readonly<{ c: LeaveDraft; onChange(c: LeaveDraft): void }>): React.JSX.Element {
  return (
    <div className="flex w-full items-center gap-1">
      <SignalPick
        row={c.first}
        onChange={(first) => onChange({ ...c, first })}
        testId="leave-signal"
      />
      <select
        className={SELECT}
        value={c.comparator}
        onChange={(e) => onChange({ ...c, comparator: e.target.value })}
        aria-label="Comparator"
      >
        {COMPARATORS.map((op) => (
          <option key={op} value={op}>
            {op}
          </option>
        ))}
      </select>
      <input
        className={NUMBER}
        value={c.constant}
        placeholder="signal"
        onChange={(e) => onChange({ ...c, constant: e.target.value })}
        aria-label="Value"
        title="A number; leave it empty to compare with a second signal"
        data-testid="leave-constant"
      />
      {!c.constant.trim() && (
        <SignalPick
          row={c.second}
          onChange={(second) => onChange({ ...c, second })}
          testId="leave-second"
          placeholder="Second signal"
        />
      )}
    </div>
  )
}
