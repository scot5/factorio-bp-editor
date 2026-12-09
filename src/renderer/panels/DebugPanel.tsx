import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { RichText } from '../components/RichText'
import type { BlueprintLayout } from '@core/model'
import { displayName } from '@core/prototypes'
import { freeColor, type NotSimulated } from '@core/sim'
import { useAssets } from '../store/assets'
import { scenariosOf, SPEEDS, useDebug, watchesOf, type DebugSessionState } from '../store/debug'
import type { Speed } from '../sim/protocol'
import { newDraft } from '../sim/breakpoint-draft'
import { connectorsOf, topSignal } from '../sim/view'
import { newTrackDraft, rowId, signalRow, type SignalRow } from '../sim/scenario-draft'
import { DebugBreakpoints, type Editing } from './DebugBreakpoints'
import { DebugLog } from './DebugLog'
import { DebugProbe } from './DebugProbe'
import { DebugWatches, type WatchEditing } from './DebugWatches'
import { DebugOverride, type OverrideEditing } from './DebugOverride'
import { DebugScenario, type PartEditing } from './DebugScenario'
import { DebugTrains } from './DebugTrains'
import { Section } from './Section'

/**
 * The Debug tool window (docs/spec/09-circuit-debugger.md § UI): the
 * controls, the probe, the scenario, trains, watches, breakpoints, the log
 * and what is not simulated.
 */

interface Props {
  docId: string | null
  layout: BlueprintLayout | null
  /** Starts debug mode on the blueprint shown. */
  onStart(): void
  onSelect(indexes: number[]): void
}

export function DebugPanel({
  docId,
  layout,
  onStart,
  onSelect
}: Readonly<Props>): React.JSX.Element {
  const session = useDebug((s) => (docId ? s.sessions[docId] : undefined))
  const [editing, setEditing] = useState<Editing | null>(null)
  const [watchEditing, setWatchEditing] = useState<WatchEditing | null>(null)
  const [partEditing, setPartEditing] = useState<PartEditing | null>(null)
  const [override, setOverride] = useState<OverrideEditing | null>(null)
  // "Break when…" / "Watch…" / "Set value…" / "Inject…" from the inspector's Debug section open their form here.
  const request = useDebug((s) => s.formRequest)
  useEffect(() => {
    if (!request || !session || request.docId !== session.docId) return
    useDebug.getState().requestForm(null)
    // The request is an event from another panel (a store), not state derived during render.
    /* eslint-disable react-hooks/set-state-in-effect */
    const { entity, form } = request
    if (form === 'break') setEditing(breakHere(session, entity))
    else if (form === 'set') setOverride(readingHere(session, entity))
    else if (form === 'inject') setOverride(injectHere(entity))
    else {
      const color = freeColor(watchesOf(useDebug.getState(), session.docId, session.path))
      if (color !== undefined) setWatchEditing(watchHere(session, entity, color))
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [request, session])
  if (!session)
    return (
      <div className="flex flex-col gap-2 p-3" data-testid="debug-idle">
        <p className="m-0 text-ink-muted">
          Debug mode runs the blueprint’s circuit networks tick by tick, with run, pause and step
          forward and back. Edits keep working while it runs.
        </p>
        <p className="m-0 text-ink-muted">
          Readings of the world (chest contents, tank levels, trains) are empty until a scenario
          sets them.
        </p>
        <button
          className="btn btn-primary self-start"
          disabled={!layout}
          onClick={onStart}
          data-testid="debug-start"
          title="Start debugging (F5)"
        >
          Start debugging
        </button>
        {!layout && <p className="m-0 text-ink-muted">Select a blueprint to debug.</p>}
      </div>
    )
  return (
    <div className="flex flex-col pb-3" data-testid="debug-panel">
      <Controls session={session} />
      <ProbeSection
        session={session}
        layout={layout}
        override={override}
        onOverride={setOverride}
        onBreak={setEditing}
        onWatch={setWatchEditing}
        onPart={setPartEditing}
      />
      <DebugScenario
        session={session}
        layout={layout}
        editing={partEditing}
        onEdit={setPartEditing}
      />
      <DebugTrains session={session} layout={layout} onSelect={onSelect} onBreak={setEditing} />
      <DebugWatches
        session={session}
        layout={layout}
        editing={watchEditing}
        onEdit={setWatchEditing}
      />
      <DebugBreakpoints session={session} layout={layout} editing={editing} onEdit={setEditing} />
      <Section
        id="debug.log"
        title="Log"
        summary={session.log.length || undefined}
        actions={
          session.log.length > 0 && (
            <button
              className="text-[11px] text-ink-muted hover:text-ink"
              onClick={() => useDebug.getState().clearLog(session.docId)}
              data-testid="debug-log-clear"
            >
              Clear
            </button>
          )
        }
      >
        <DebugLog lines={session.log} />
      </Section>
      <NotSimulatedSection session={session} layout={layout} onSelect={onSelect} />
    </div>
  )
}

/** A new breakpoint on an entity: its largest output signal (or input), its first state. */
function breakHere(session: DebugSessionState, entity: number): Editing {
  const frame = session.entities.get(entity)
  const top =
    topSignal(frame?.output ?? []) ?? topSignal([...(frame?.red ?? []), ...(frame?.green ?? [])])
  const state = Object.keys(frame?.state ?? {})[0]
  const draft = newDraft(entity, top?.signal, state)
  return {
    id: crypto.randomUUID(),
    enabled: true,
    // The input only when the entity has values there and none on its output.
    draft: frame?.output.length === 0 && top ? { ...draft, place: 'input' } : draft
  }
}

/** A new watch on an entity: its largest signal, or all its signals when it has none yet. */
function watchHere(session: DebugSessionState, entity: number, color: number): WatchEditing {
  // Built on click: the entity's values arrive a moment after it is probed.
  const { draft } = breakHere(useDebug.getState().sessions[session.docId] ?? session, entity)
  return {
    id: crypto.randomUUID(),
    color,
    draft: draft.signal ? draft : { ...draft, signalMode: 'everything' }
  }
}

/** "Set value…": the entity's reading, filled with its output signals now. */
function readingHere(session: DebugSessionState, entity: number): OverrideEditing {
  const now = useDebug.getState().sessions[session.docId]?.entities.get(entity)?.output ?? []
  return { mode: 'reading', entity, rows: now.map((v) => signalRow(v.signal, v.count)) }
}

/** "Inject…": one empty signal row on the entity's network. */
function injectHere(entity: number): OverrideEditing {
  return { mode: 'inject', entity, rows: [{ id: rowId(), key: '', count: '1' }] }
}

/** The Probe section: the pinned entity's signals and what can be done with them. */
function ProbeSection({
  session,
  layout,
  override,
  onOverride: setOverride,
  onBreak,
  onWatch,
  onPart
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  /** The open Set value… / Inject… form. */
  override: OverrideEditing | null
  onOverride(editing: OverrideEditing | null): void
  onBreak(editing: Editing): void
  onWatch(editing: WatchEditing): void
  onPart(editing: PartEditing): void
}>): React.JSX.Element {
  const probe = session.probe
  if (probe === null)
    return (
      <Section id="debug.probe" title="Probe">
        <p className="m-0 px-3 text-[12px] text-ink-muted">
          Click an entity to probe it. Hover shows its signals too.
        </p>
      </Section>
    )
  const name = layout?.entities.find((e) => e.entity.entity_number === probe)?.entity.name ?? ''
  const entry = session.compiled?.readings.find((r) => r.entity === probe)
  const readings = entry?.readings ?? []
  const rowsNow = (): SignalRow[] =>
    (useDebug.getState().sessions[session.docId]?.entities.get(probe)?.output ?? []).map((v) =>
      signalRow(v.signal, v.count)
    )
  return (
    <Section id="debug.probe" title="Probe">
      <div className="px-3 text-[12px]">
        <ProbeHeader layout={layout} entity={probe} />
        <DebugProbe docId={session.docId} entity={probe} />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <button
            className="btn"
            onClick={() => onBreak(breakHere(session, probe))}
            data-testid="probe-break"
          >
            Break when…
          </button>
          <WatchButton session={session} entity={probe} onEdit={onWatch} />
          {readings.length > 0 && (
            <button
              className="btn"
              onClick={() => setOverride(readingHere(session, probe))}
              data-testid="probe-set"
            >
              Set value…
            </button>
          )}
          <button
            className="btn"
            onClick={() => setOverride(injectHere(probe))}
            data-testid="probe-inject"
          >
            Inject…
          </button>
          {readings.length > 0 && (
            <button
              className="btn"
              onClick={() =>
                onPart({
                  part: 'source',
                  scenario: scenariosOf(useDebug.getState(), session.docId, session.path).active,
                  entity: probe,
                  reading: readings[0]!,
                  track: newTrackDraft('constant', rowsNow())
                })
              }
              data-testid="probe-source"
            >
              Add source…
            </button>
          )}
        </div>
        {override?.entity === probe && (
          <DebugOverride
            key={`${override.mode}:${probe}`}
            docId={session.docId}
            editing={override}
            readings={readings}
            signals={entry?.signals ?? {}}
            connectors={connectorsOf(name)}
            onClose={() => setOverride(null)}
          />
        )}
      </div>
    </Section>
  )
}

/** "Watch…" on the probe: a new watch of the entity's largest signal, in the next free colour. */
function WatchButton({
  session,
  entity,
  onEdit
}: Readonly<{
  session: DebugSessionState
  entity: number
  onEdit(editing: WatchEditing): void
}>): React.JSX.Element {
  const color = useDebug((s) => freeColor(watchesOf(s, session.docId, session.path)))
  const watch = (c: number): void => onEdit(watchHere(session, entity, c))
  return (
    <button
      className="btn"
      disabled={color === undefined}
      title={color === undefined ? 'At most 8 watches' : 'Watch a signal here and on the timeline'}
      onClick={() => color !== undefined && watch(color)}
      data-testid="probe-watch"
    >
      Watch…
    </button>
  )
}

function ProbeHeader({
  layout,
  entity
}: Readonly<{ layout: BlueprintLayout | null; entity: number }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const e = layout?.entities.find((x) => x.entity.entity_number === entity)
  return (
    <div className="pb-1 font-medium" data-testid="probe-entity">
      {e ? displayName(db, 'entity', e.entity.name) : 'Entity'} #{entity}
    </div>
  )
}

const speedLabel = (speed: Speed): string => (speed === 'max' ? 'max' : `×${speed}`)

function Controls({ session }: Readonly<{ session: DebugSessionState }>): React.JSX.Element {
  const { docId, frame } = session
  const store = useDebug.getState()
  const speed = useDebug((s) => s.speed)
  const stepN = useDebug((s) => s.stepN)
  const overlays = useDebug((s) => s.overlays)
  const [until, setUntil] = useState('')
  const running = frame?.running ?? false
  const tick = frame?.tick ?? 0
  const untilTick = Number.parseInt(until, 10)
  const canRunTo = Number.isFinite(untilTick) && untilTick > tick

  return (
    <div
      className="flex flex-col gap-1.5 border-b border-edge px-3 py-2"
      data-testid="debug-controls"
    >
      <div className="flex flex-wrap items-center gap-1">
        {running ? (
          <button
            className="btn"
            onClick={() => store.pause(docId)}
            title="Pause (F6)"
            data-testid="debug-pause"
          >
            Pause
          </button>
        ) : (
          <button
            className="btn"
            onClick={() => store.run(docId)}
            title="Run (F5)"
            data-testid="debug-run"
          >
            Run
          </button>
        )}
        <button
          className="btn"
          onClick={() => store.step(docId, 1)}
          title="Step one tick (F10)"
          data-testid="debug-step"
        >
          Step
        </button>
        <button
          className="btn"
          disabled={!frame || tick <= frame.historyStart}
          onClick={() => store.step(docId, -1)}
          title="Step back one tick (F9)"
          data-testid="debug-back"
        >
          Back
        </button>
        <button
          className="btn"
          onClick={() => store.reset(docId)}
          title="Reset to tick 0 (Ctrl+F5)"
          data-testid="debug-reset"
        >
          Reset
        </button>
        <button
          className="btn"
          onClick={() => store.stop(docId)}
          title="Stop debugging (Shift+F5)"
          data-testid="debug-stop"
        >
          Stop
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <input
          type="number"
          min={1}
          className="w-16 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums"
          value={stepN}
          onChange={(e) => store.setStepN(Number.parseInt(e.target.value, 10))}
          aria-label="Ticks per Step N"
          data-testid="debug-step-n"
        />
        <button
          className="btn"
          onClick={() => store.step(docId, stepN)}
          title="Step N ticks (Shift+F10)"
          data-testid="debug-step-forward-n"
        >
          Step N
        </button>
        <button
          className="btn"
          disabled={!frame || tick <= frame.historyStart}
          onClick={() => store.step(docId, -stepN)}
          title="Step back N ticks (Shift+F9)"
          data-testid="debug-step-back-n"
        >
          Back N
        </button>
        <label className="ml-auto flex items-center gap-1 text-ink-muted">
          <span>Speed</span>
          <select
            className="rounded border border-edge bg-panel-2 px-1 py-0.5 text-ink"
            value={String(speed)}
            onChange={(e) =>
              store.setSpeed(e.target.value === 'max' ? 'max' : Number(e.target.value))
            }
            data-testid="debug-speed"
          >
            {SPEEDS.map((s) => (
              <option key={String(s)} value={String(s)}>
                {speedLabel(s)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          if (canRunTo) store.run(docId, untilTick)
        }}
      >
        <input
          type="number"
          min={tick + 1}
          className="w-24 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums"
          value={until}
          placeholder="tick"
          onChange={(e) => setUntil(e.target.value)}
          aria-label="Run to tick"
          data-testid="debug-until"
        />
        <button className="btn" type="submit" disabled={!canRunTo} data-testid="debug-run-to">
          Run to tick
        </button>
      </form>
      <Status session={session} />
      <div className="flex items-center gap-3 text-[12px] text-ink-muted">
        <span>Canvas</span>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={overlays.wires}
            onChange={(e) => store.setOverlay('wires', e.target.checked)}
            data-testid="debug-overlay-wires"
          />
          <span>active wires</span>
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={overlays.states}
            onChange={(e) => store.setOverlay('states', e.target.checked)}
            data-testid="debug-overlay-states"
          />
          <span>entity state</span>
        </label>
      </div>
    </div>
  )
}

function Status({ session }: Readonly<{ session: DebugSessionState }>): React.JSX.Element {
  const { frame, error } = session
  const tick = frame?.tick ?? 0
  return (
    <div className="flex flex-col gap-0.5 text-[12px]">
      <div className="flex items-baseline gap-2">
        <span
          className="font-mono text-[15px] text-ink tabular-nums"
          data-testid="debug-tick"
          data-tick={tick}
        >
          Tick {tick.toLocaleString('en')}
        </span>
        <span
          className={clsx(frame?.running ? 'text-accent' : 'text-ink-muted')}
          data-testid="debug-state"
        >
          {frame?.running ? `running ${speedLabel(frame.speed)}` : 'paused'}
        </span>
        {frame && frame.head > tick && (
          <span className="text-ink-muted" title="The latest tick run">
            latest {frame.head.toLocaleString('en')}
          </span>
        )}
      </div>
      {frame?.pause === 'breakpoint' &&
        frame.hits?.map((h) => (
          <span key={h.id} className="text-accent" data-testid="debug-hit">
            <RichText text={h.reason} />
          </span>
        ))}
      {frame?.pause === 'until' && (
        <span className="text-ink-muted" data-testid="debug-pause-reason">
          Paused: reached tick {tick.toLocaleString('en')}.
        </span>
      )}
      {frame?.replayed && (
        <span className="text-accent" data-testid="debug-replayed">
          Replaying with the edited blueprint.
        </span>
      )}
      {frame && frame.historyStart > 0 && (
        <span className="text-ink-muted">
          Step back reaches tick {frame.historyStart.toLocaleString('en')}.
        </span>
      )}
      {error && (
        <span className="text-danger" role="alert" data-testid="debug-error">
          {error}
        </span>
      )}
    </div>
  )
}

const REASONS: Readonly<Record<NotSimulated['reason'], string>> = {
  'unsupported-type': 'not modelled',
  'unknown-prototype': 'unknown prototype',
  'unsupported-mode': 'mode not modelled',
  'needs-game-data': 'needs game data'
}

function NotSimulatedSection({
  session,
  layout,
  onSelect
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  onSelect(indexes: number[]): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const compiled = session.compiled
  const notSimulated = compiled?.notSimulated ?? []
  const noSource = compiled?.noSource ?? []
  const byNumber = new Map(layout?.entities.map((e) => [e.entity.entity_number, e]))
  const select = (entity: number): void => {
    const e = byNumber.get(entity)
    if (e) onSelect([e.index])
  }
  const nameOf = (entity: number): string => {
    const e = byNumber.get(entity)
    return e ? displayName(db, 'entity', e.entity.name) : `#${entity}`
  }
  const total = notSimulated.length + noSource.length
  return (
    <Section
      id="debug.not-simulated"
      title="Not simulated"
      summary={total || undefined}
      defaultOpen={total > 0}
    >
      <div className="flex flex-col px-1.5 text-[12px]" data-testid="debug-not-simulated">
        {total === 0 && (
          <p className="m-0 px-1.5 text-ink-muted">Every wired entity is simulated.</p>
        )}
        {notSimulated.map((n) => (
          <button
            key={`n${n.entity}`}
            className="flex gap-2 rounded px-1.5 py-0.5 text-left hover:bg-white/5"
            onClick={() => select(n.entity)}
            data-testid="debug-not-simulated-row"
          >
            <span className="min-w-0 flex-1 truncate">{nameOf(n.entity)}</span>
            <span className="text-ink-muted">{REASONS[n.reason]}</span>
          </button>
        ))}
        {noSource.map((n) => (
          <button
            key={`s${n.entity}:${n.reading}`}
            className="flex gap-2 rounded px-1.5 py-0.5 text-left hover:bg-white/5"
            onClick={() => select(n.entity)}
            data-testid="debug-no-source-row"
          >
            <span className="min-w-0 flex-1 truncate">{nameOf(n.entity)}</span>
            <span className="text-ink-muted">{n.reading}: no source</span>
          </button>
        ))}
      </div>
    </Section>
  )
}
