import { useState } from 'react'
import type { BlueprintLayout } from '@core/model'
import { displayName } from '@core/prototypes'
import {
  placeText,
  type ReadingKind,
  type Scenario,
  type SignalId,
  type Track,
  type Unbound
} from '@core/sim'
import { RichText } from '../components/RichText'
import {
  applyPart,
  draftToTrack,
  type PartDraft,
  overrideText,
  trackText,
  trackToDraft,
  trackOnSignal,
  type TrackDraft
} from '../sim/scenario-draft'
import { connectorsOf } from '../sim/view'
import { useAssets } from '../store/assets'
import {
  activeScenario,
  blankScenario,
  nextScenarioName,
  scenariosOf,
  useDebug,
  type DebugSessionState
} from '../store/debug'
import { exportScenario, importScenario } from '../store/sim-persist'
import { SELECT, SMALL_BUTTON } from './form-styles'
import { PersistNote } from './PersistNote'
import { ShareScenario } from './ShareScenario'
import { SHARED_OPTION, useSharedApply } from '../sim/shared-apply'
import { SharedOptions } from './SharedOptions'
import { PartRow } from './PartRow'
import { ScenarioTrains } from './ScenarioTrains'
import { Section } from './Section'
import { TrackEditor } from './TrackEditor'

/**
 * The Scenario section of the Debug tool window (09 § Scenarios,
 * § Overrides, § Trains): the blueprint's scenarios and the active one, its
 * sources, injections, saved overrides, trains and arrivals, and the values
 * set by hand in this run.
 */

/** A source or injection being edited (see `applyPart`). */
export type PartEditing = PartDraft & { track: TrackDraft }

const NUMBER = 'w-24 rounded border border-edge bg-panel-2 px-1.5 py-0.5 tabular-nums'

export function DebugScenario({
  session,
  layout,
  editing,
  onEdit
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  editing: PartEditing | null
  onEdit(editing: PartEditing | null): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const { docId, path, frame, compiled } = session
  const config = useDebug((s) => scenariosOf(s, docId, path))
  const active = activeScenario(config)
  const byNumber = new Map(layout?.entities.map((e) => [e.entity.entity_number, e.entity.name]))
  const names = (entity: number): string | undefined => {
    const name = byNumber.get(entity)
    return name === undefined ? undefined : displayName(db, 'entity', name)
  }
  const store = useDebug.getState()
  const saveConfig = (list: readonly Scenario[], activeId: string | null): void =>
    store.setScenarios(docId, path, { list, active: activeId })
  const update = (s: Scenario): void =>
    saveConfig(
      config.list.map((x) => (x.id === s.id ? s : x)),
      s.id
    )
  const unbound = (part: Unbound['part'], index: number): boolean =>
    compiled?.unbound.some((u) => u.part === part && u.index === index) ?? false
  const manual = frame?.manual ?? []
  const [fileError, setFileError] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)
  const [shareNote, setShareNote] = useState<string | null>(null)
  const shared = useSharedApply()

  return (
    <Section id="debug.scenario" title="Scenario" summary={active?.name}>
      <div className="flex flex-col gap-1.5 px-3 text-[12px]" data-testid="debug-scenario">
        <div className="flex flex-wrap items-center gap-1">
          <select
            className={SELECT}
            value={config.active ?? ''}
            onChange={(e) => {
              // An open form belongs to the scenario it was opened on.
              onEdit(null)
              const value = e.target.value
              if (value.startsWith(SHARED_OPTION)) shared.start(value.slice(SHARED_OPTION.length))
              else saveConfig(config.list, value || null)
            }}
            aria-label="Active scenario"
            data-testid="scenario-select"
          >
            <option value="">None: circuits only</option>
            {config.list.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <SharedOptions />
          </select>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => {
              const s = blankScenario(nextScenarioName(config.list))
              saveConfig([...config.list, s], s.id)
            }}
            data-testid="scenario-new"
          >
            New
          </button>
          {active && (
            <>
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => {
                  const copy = { ...active, id: crypto.randomUUID(), name: `${active.name} (copy)` }
                  saveConfig([...config.list, copy], copy.id)
                }}
                data-testid="scenario-duplicate"
              >
                Duplicate
              </button>
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() =>
                  saveConfig(
                    config.list.filter((s) => s.id !== active.id),
                    null
                  )
                }
                data-testid="scenario-delete"
              >
                Delete
              </button>
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => {
                  setFileError(null)
                  void exportScenario(active).catch((e: unknown) =>
                    setFileError(e instanceof Error ? e.message : 'The file could not be saved.')
                  )
                }}
                title="Save this scenario to a .fbe-scenario.json file"
                data-testid="scenario-export"
              >
                Export…
              </button>
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => {
                  setShareNote(null)
                  setSharing(true)
                }}
                title="Save this scenario to the shared scenario library, to apply it to other blueprints"
                data-testid="scenario-share"
              >
                Share…
              </button>
            </>
          )}
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => {
              setFileError(null)
              void importScenario(config.list).then((r) => {
                if (!r.ok) setFileError(r.message)
                else if (r.scenario) {
                  onEdit(null)
                  saveConfig([...config.list, r.scenario], r.scenario.id)
                }
              })
            }}
            title="Add a scenario from a .fbe-scenario.json file"
            data-testid="scenario-import"
          >
            Import…
          </button>
        </div>
        {fileError && (
          <p className="m-0 text-danger" role="alert" data-testid="scenario-file-error">
            {fileError}
          </p>
        )}
        <PersistNote docId={docId} />
        {sharing && active && (
          <ShareScenario
            key={`share:${active.id}`}
            scenario={active}
            layout={layout}
            onDone={(message) => {
              setSharing(false)
              setShareNote(message)
            }}
          />
        )}
        {shareNote && (
          <output className="m-0 block text-ink-muted" data-testid="scenario-share-note">
            {shareNote}
          </output>
        )}
        {shared.view}
        {active?.from !== undefined && (
          <p className="m-0 text-ink-muted" data-testid="scenario-from">
            Applied from the scenario library.
          </p>
        )}
        {active && (
          <ScenarioFields key={`fields:${active.id}`} scenario={active} onChange={update} />
        )}
        {active && (
          <PartsList
            scenario={active}
            names={names}
            unbound={unbound}
            onEdit={onEdit}
            onChange={update}
          />
        )}
        {active && (
          <ScenarioTrains
            key={`trains:${active.id}`}
            scenario={active}
            stops={compiled?.stops ?? []}
            railSignals={compiled?.railSignals ?? []}
            missing={(i) => unbound('arrival', i)}
            onChange={update}
          />
        )}
        {editing && editing.scenario === (active?.id ?? null) && (
          <PartEditor
            key={`${editing.part}:${editing.original ? 'edit' : 'new'}:${editing.entity}`}
            editing={editing}
            entityName={names(editing.entity) ?? 'entity'}
            readings={compiled?.readings.find((r) => r.entity === editing.entity)?.readings ?? []}
            signals={compiled?.readings.find((r) => r.entity === editing.entity)?.signals ?? {}}
            connectors={connectorsOf(byNumber.get(editing.entity) ?? '')}
            onSave={(next, track) => {
              const base =
                next.scenario === null
                  ? blankScenario(nextScenarioName(config.list))
                  : config.list.find((x) => x.id === next.scenario)
              if (!base) return 'This scenario was deleted.'
              const s = applyPart(base, next, track)
              if (typeof s === 'string') return s
              saveConfig(
                config.list.some((x) => x.id === s.id)
                  ? config.list.map((x) => (x.id === s.id ? s : x))
                  : [...config.list, s],
                s.id
              )
              onEdit(null)
              return undefined
            }}
            onCancel={() => onEdit(null)}
          />
        )}
        <div className="flex flex-col gap-0.5" data-testid="scenario-manual">
          <div className="flex items-center gap-1.5">
            <span className="text-ink-muted">Set by hand in this run</span>
            <span className="flex-1" />
            {manual.length > 0 && (
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => store.saveManual(docId)}
                title="Keep these values in the active scenario (a new one when none is active)"
                data-testid="scenario-save-manual"
              >
                Save to scenario
              </button>
            )}
          </div>
          {manual.length === 0 && (
            <span className="text-ink-muted">
              Nothing. Use “Set value…” or “Inject…” on the probe.
            </span>
          )}
          {manual.map((o, i) => (
            <RichText key={`${o.tick}:${i}`} text={overrideText(o, names)} className="block" />
          ))}
        </div>
        <p className="m-0 text-ink-muted">Scenarios last until the app closes.</p>
      </div>
    </Section>
  )
}

/** Name, description, seed and end: each saved when the field is left. */
function ScenarioFields({
  scenario,
  onChange
}: Readonly<{ scenario: Scenario; onChange(s: Scenario): void }>): React.JSX.Element {
  const [name, setName] = useState(scenario.name)
  const [description, setDescription] = useState(scenario.description ?? '')
  const [seed, setSeed] = useState(String(scenario.seed))
  const [end, setEnd] = useState(scenario.end === undefined ? '' : String(scenario.end))
  const commit = (): void => {
    const seedValue = Number.parseInt(seed, 10)
    const endValue = Number.parseInt(end, 10)
    const next: Scenario = {
      ...scenario,
      name: name.trim() || scenario.name,
      seed: Number.isInteger(seedValue) ? seedValue : scenario.seed
    }
    if (description.trim()) next.description = description.trim()
    else delete next.description
    if (Number.isInteger(endValue) && endValue > 0) next.end = endValue
    else delete next.end
    if (JSON.stringify(next) !== JSON.stringify(scenario)) onChange(next)
  }
  return (
    <div className="flex flex-col gap-1">
      <input
        className="rounded border border-edge bg-panel-2 px-1.5 py-0.5"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        aria-label="Scenario name"
        data-testid="scenario-name"
      />
      <textarea
        className="min-h-10 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
        value={description}
        placeholder="Description"
        onChange={(e) => setDescription(e.target.value)}
        onBlur={commit}
        aria-label="Scenario description"
      />
      <div className="flex items-center gap-1.5">
        <span className="text-ink-muted">Seed</span>
        <input
          className={NUMBER}
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          onBlur={commit}
          aria-label="Seed"
        />
        <span className="text-ink-muted">End tick</span>
        <input
          className={NUMBER}
          value={end}
          placeholder="none"
          onChange={(e) => setEnd(e.target.value)}
          onBlur={commit}
          aria-label="End tick"
        />
      </div>
    </div>
  )
}

function PartsList({
  scenario: s,
  names,
  unbound,
  onEdit,
  onChange
}: Readonly<{
  scenario: Scenario
  names(entity: number): string | undefined
  unbound(part: Unbound['part'], index: number): boolean
  onEdit(editing: PartEditing): void
  onChange(s: Scenario): void
}>): React.JSX.Element {
  const entityText = (ref: { entity: number } | { slot: string }): string =>
    'entity' in ref ? `${names(ref.entity) ?? ''} #${ref.entity}`.trim() : `slot ${ref.slot}`
  return (
    <div className="flex flex-col gap-1">
      <span className="text-ink-muted">Sources ({s.sources.length})</span>
      {s.sources.map((src, i) => (
        <PartRow
          key={`s${i}:${JSON.stringify(src.target)}:${src.reading}`}
          text={`${entityText(src.target)} ${src.reading}: ${trackText(src.track)}`}
          missing={unbound('source', i)}
          {...('entity' in src.target
            ? {
                onEdit: () =>
                  onEdit({
                    part: 'source',
                    scenario: s.id,
                    original: src,
                    entity: (src.target as { entity: number }).entity,
                    reading: src.reading,
                    track: trackToDraft(src.track)
                  })
              }
            : {})}
          onRemove={() => onChange({ ...s, sources: s.sources.filter((_, j) => j !== i) })}
          testId="scenario-source"
        />
      ))}
      <span className="text-ink-muted">Injections ({s.injections.length})</span>
      {s.injections.map((inj, i) => (
        <PartRow
          key={`i${i}:${JSON.stringify(inj.network)}`}
          text={`${placeText({ network: inj.network }, names)}: ${trackText(inj.track)}`}
          missing={unbound('injection', i)}
          {...('entity' in inj.network.entity
            ? {
                onEdit: () =>
                  onEdit({
                    part: 'injection',
                    scenario: s.id,
                    original: inj,
                    entity: (inj.network.entity as { entity: number }).entity,
                    connector: inj.network.connector,
                    track: trackToDraft(inj.track)
                  })
              }
            : {})}
          onRemove={() => onChange({ ...s, injections: s.injections.filter((_, j) => j !== i) })}
          testId="scenario-injection"
        />
      ))}
      {s.overrides.length > 0 && (
        <span className="text-ink-muted">Saved values set by hand ({s.overrides.length})</span>
      )}
      {s.overrides.map((o, i) => (
        <PartRow
          key={`o${i}:${o.tick}`}
          text={overrideText(o, names)}
          missing={unbound('override', i)}
          onRemove={() => onChange({ ...s, overrides: s.overrides.filter((_, j) => j !== i) })}
          testId="scenario-override"
        />
      ))}
    </div>
  )
}

function PartEditor({
  editing,
  entityName,
  readings,
  signals,
  connectors,
  onSave,
  onCancel
}: Readonly<{
  editing: PartEditing
  entityName: string
  readings: readonly ReadingKind[]
  /** The one signal a reading outputs on, where its settings choose one. */
  signals: Partial<Record<ReadingKind, SignalId>>
  connectors: readonly [number, string][]
  /** Returns why it could not be saved, or undefined. */
  onSave(editing: PartEditing, track: Track): string | undefined
  onCancel(): void
}>): React.JSX.Element {
  const fixedOf = (p: PartEditing): SignalId | undefined =>
    p.part === 'source' ? signals[p.reading] : undefined
  // A saved source's values add up on the signal; a new one starts from the output's value on it.
  const [e, setE] = useState(() => {
    const on = fixedOf(editing)
    return on
      ? { ...editing, track: trackOnSignal(editing.track, on, !!editing.original) }
      : editing
  })
  const [error, setError] = useState<string | null>(null)
  // Saved without a change, a source keeps its track as it was (summing can change a bounded rate).
  const [touched, setTouched] = useState(false)
  const fixed = fixedOf(e)
  const save = (): void => {
    const track = draftToTrack(touched || !editing.original ? e.track : editing.track)
    if (track.ok) setError(onSave(e, track.value) ?? null)
    else setError(track.message)
  }
  return (
    <form
      className="flex flex-col gap-1.5 rounded border border-accent/50 p-2"
      onSubmit={(ev) => {
        ev.preventDefault()
        save()
      }}
      data-testid="scenario-part-editor"
    >
      <div className="font-medium">
        {e.part === 'source' ? 'Source for' : 'Inject at'} {entityName} #{e.entity}
      </div>
      {e.part === 'source' ? (
        <label className="flex items-center gap-1.5">
          <span className="w-14 text-ink-muted">Reading</span>
          <select
            className={SELECT}
            value={e.reading}
            onChange={(ev) => {
              const next = { ...e, reading: ev.target.value as ReadingKind }
              const on = fixedOf(next)
              setE(on ? { ...next, track: trackOnSignal(e.track, on, true) } : next)
              setTouched(true)
            }}
            data-testid="scenario-reading"
          >
            {(readings.includes(e.reading) ? readings : [e.reading, ...readings]).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label className="flex items-center gap-1.5">
          <span className="w-14 text-ink-muted">On</span>
          <select
            className={SELECT}
            value={e.connector}
            onChange={(ev) => setE({ ...e, connector: Number(ev.target.value) })}
            data-testid="scenario-connector"
          >
            {connectors.map(([c, label]) => (
              <option key={c} value={c}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <TrackEditor
        draft={e.track}
        onChange={(track) => {
          setE({ ...e, track })
          setTouched(true)
          setError(null)
        }}
        fixed={fixed}
      />
      {error && (
        <p className="m-0 text-danger" role="alert" data-testid="scenario-part-error">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="scenario-part-save">
          Save
        </button>
      </div>
    </form>
  )
}
