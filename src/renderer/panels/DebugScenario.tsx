import { useState } from 'react'
import type { BlueprintLayout } from '@core/model'
import { displayName } from '@core/prototypes'
import { placeText, type ReadingKind, type Scenario, type Unbound } from '@core/sim'
import { RichText } from '../components/RichText'
import {
  draftToTrack,
  overrideText,
  trackText,
  trackToDraft,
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
import { SELECT, SMALL_BUTTON } from './form-styles'
import { Section } from './Section'
import { TrackEditor } from './TrackEditor'

/**
 * The Scenario section of the Debug tool window (09 § Scenarios,
 * § Overrides): the blueprint's scenarios and the active one, its sources,
 * injections and saved overrides, and the values set by hand in this run.
 */

/** A source or injection being edited: `index` null for a new one. */
export type PartEditing =
  | {
      part: 'source'
      index: number | null
      entity: number
      reading: ReadingKind
      track: TrackDraft
    }
  | {
      part: 'injection'
      index: number | null
      entity: number
      connector: number
      track: TrackDraft
    }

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

  return (
    <Section id="debug.scenario" title="Scenario" summary={active?.name}>
      <div className="flex flex-col gap-1.5 px-3 text-[12px]" data-testid="debug-scenario">
        <div className="flex flex-wrap items-center gap-1">
          <select
            className={SELECT}
            value={config.active ?? ''}
            onChange={(e) => saveConfig(config.list, e.target.value || null)}
            aria-label="Active scenario"
            data-testid="scenario-select"
          >
            <option value="">None: circuits only</option>
            {config.list.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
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
            </>
          )}
        </div>
        {active && <ScenarioFields key={active.id} scenario={active} onChange={update} />}
        {active && (
          <PartsList
            scenario={active}
            names={names}
            unbound={unbound}
            onEdit={onEdit}
            onChange={update}
          />
        )}
        {editing && (
          <PartEditor
            key={`${editing.part}:${editing.index ?? 'new'}:${editing.entity}`}
            editing={editing}
            entityName={names(editing.entity) ?? 'entity'}
            readings={compiled?.readings.find((r) => r.entity === editing.entity)?.readings ?? []}
            connectors={connectorsOf(byNumber.get(editing.entity) ?? '')}
            onSave={(next) => {
              const base = active ?? blankScenario(nextScenarioName(config.list))
              const s = applyPart(base, next)
              saveConfig(
                config.list.some((x) => x.id === s.id)
                  ? config.list.map((x) => (x.id === s.id ? s : x))
                  : [...config.list, s],
                s.id
              )
              onEdit(null)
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

/** The scenario with a source or injection added or replaced. */
function applyPart(
  s: Scenario,
  e: { editing: PartEditing; track: Scenario['sources'][number]['track'] }
): Scenario {
  const { editing, track } = e
  if (editing.part === 'source') {
    const part = { target: { entity: editing.entity }, reading: editing.reading, track }
    const sources =
      editing.index === null
        ? [...s.sources, part]
        : s.sources.map((x, i) => (i === editing.index ? part : x))
    return { ...s, sources }
  }
  const part = {
    network: { entity: { entity: editing.entity }, connector: editing.connector },
    track
  }
  const injections =
    editing.index === null
      ? [...s.injections, part]
      : s.injections.map((x, i) => (i === editing.index ? part : x))
  return { ...s, injections }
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

function PartRow({
  text,
  missing,
  onEdit,
  onRemove,
  testId
}: Readonly<{
  text: string
  missing: boolean
  onEdit?: () => void
  onRemove(): void
  testId: string
}>): React.JSX.Element {
  return (
    <div className="flex items-start gap-1.5" data-testid={testId}>
      <span className="min-w-0 flex-1 break-words">
        <RichText text={text} />
        {missing && <span className="text-danger"> · target missing</span>}
      </span>
      {onEdit && (
        <button
          type="button"
          className={SMALL_BUTTON}
          onClick={onEdit}
          data-testid={`${testId}-edit`}
        >
          Edit
        </button>
      )}
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={onRemove}
        aria-label="Remove"
        title="Remove"
        data-testid={`${testId}-remove`}
      >
        ×
      </button>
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
                    index: i,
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
                    index: i,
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
  connectors,
  onSave,
  onCancel
}: Readonly<{
  editing: PartEditing
  entityName: string
  readings: readonly ReadingKind[]
  connectors: readonly [number, string][]
  onSave(e: { editing: PartEditing; track: Scenario['sources'][number]['track'] }): void
  onCancel(): void
}>): React.JSX.Element {
  const [e, setE] = useState(editing)
  const [error, setError] = useState<string | null>(null)
  const save = (): void => {
    const track = draftToTrack(e.track)
    if (track.ok) onSave({ editing: e, track: track.value })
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
            onChange={(ev) => setE({ ...e, reading: ev.target.value as ReadingKind })}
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
          setError(null)
        }}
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
