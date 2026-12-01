import { useEffect, useMemo, useState } from 'react'
import type { Blueprint } from '@core/model'
import { getNode } from '@core/model'
import { matchSlots, searchShared, type Scenario, type SlotEntity } from '@core/sim'
import { RichText } from '../components/RichText'
import { useAssets } from '../store/assets'
import { useDocuments } from '../store/documents'
import {
  applyShared,
  matchText,
  slotEntitiesOf,
  useShared,
  type SharedOutcome
} from '../store/shared-scenarios'
import { SELECT, SMALL_BUTTON } from './form-styles'

/**
 * The Library tool window's Scenarios list (docs/spec/09-circuit-debugger.md
 * § Scenario library): shared scenarios with search, Apply to the shown
 * blueprint through the slot mapping, and Delete.
 */
export function SharedScenarios(): React.JSX.Element {
  const index = useShared((s) => s.index)
  const [query, setQuery] = useState('')
  const [applying, setApplying] = useState<{ id: string; scenario: Scenario } | null>(null)
  const [note, setNote] = useState<SharedOutcome | null>(null)

  useEffect(() => {
    void useShared.getState().refresh()
  }, [])

  const list = searchShared(index, query)
  const startApply = async (id: string): Promise<void> => {
    setNote(null)
    const read = await window.api.library.readShared(id)
    if (read.ok) setApplying({ id, scenario: read.value })
    else setNote(read)
  }
  const remove = async (id: string): Promise<void> => {
    const result = await window.api.library.removeShared(id)
    await useShared.getState().refresh()
    setNote(result.ok ? null : result)
  }

  return (
    <div
      className="flex flex-col gap-1 border-t border-edge px-2 pt-1.5 pb-2 text-[12px]"
      data-testid="shared-scenarios"
    >
      <div className="font-medium">Scenarios</div>
      {index.entries.length > 0 && (
        <input
          type="search"
          className="rounded border border-edge bg-panel-2 px-2 py-1 outline-none focus:border-accent"
          placeholder="Search scenarios"
          aria-label="Search scenarios"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="shared-search"
        />
      )}
      {index.entries.length === 0 && (
        <p className="m-0 text-ink-muted">
          None yet. Share a scenario from the Debug tool window to apply it to other blueprints.
        </p>
      )}
      {index.entries.length > 0 && list.length === 0 && (
        <p className="m-0 text-ink-muted">Nothing matches.</p>
      )}
      {list.map((e) => (
        <div key={e.id} className="flex items-center gap-1" data-testid="shared-entry">
          <span className="min-w-0 flex-1 truncate" title={e.slots.join(', ')}>
            {e.title}
            {e.slots.length > 0 && (
              <span className="text-ink-muted">
                {' '}
                · {e.slots.length === 1 ? '1 slot' : `${e.slots.length} slots`}
              </span>
            )}
          </span>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => void startApply(e.id)}
            data-testid="shared-apply"
          >
            Apply
          </button>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => void remove(e.id)}
            aria-label={`Delete ${e.title}`}
            data-testid="shared-delete"
          >
            Delete
          </button>
        </div>
      ))}
      {applying && (
        <SlotMapping
          key={applying.id}
          sharedId={applying.id}
          scenario={applying.scenario}
          onDone={(outcome) => {
            setApplying(null)
            setNote(outcome)
          }}
        />
      )}
      {note && (
        <p
          className={note.ok ? 'm-0 text-ink-muted' : 'm-0 text-danger'}
          role={note.ok ? 'status' : 'alert'}
          data-testid="shared-note"
        >
          {note.message}
        </p>
      )}
    </div>
  )
}

/** The mapping dialog: each slot with its match, which the user confirms, changes or leaves unbound. */
function SlotMapping({
  sharedId,
  scenario,
  onDone
}: Readonly<{
  sharedId: string
  scenario: Scenario
  onDone(outcome: SharedOutcome | null): void
}>): React.JSX.Element {
  const doc = useDocuments((s) => s.documents.find((d) => d.id === s.activeId))
  const lookup = useAssets((s) => s.lookup)
  const node = doc ? getNode(doc.envelope, doc.activePath) : undefined
  const blueprint = node?.kind === 'blueprint' ? (node.payload as Blueprint) : undefined
  const entities = useMemo(
    () => slotEntitiesOf(blueprint?.entities ?? [], lookup),
    [blueprint, lookup]
  )
  const slots = scenario.slots ?? []
  const [mapping, setMapping] = useState(() => matchSlots(slots, entities))

  if (!doc || !blueprint)
    return (
      <div className="rounded border border-accent/50 p-2" data-testid="slot-mapping">
        <p className="m-0">Show a blueprint to apply “{scenario.name}” to it.</p>
        <div className="flex justify-end">
          <button type="button" className="btn" onClick={() => onDone(null)}>
            Close
          </button>
        </div>
      </div>
    )

  return (
    <form
      className="flex flex-col gap-1.5 rounded border border-accent/50 p-2"
      onSubmit={(e) => {
        e.preventDefault()
        onDone(applyShared(scenario, sharedId, mapping, doc.id, doc.activePath, entities))
      }}
      data-testid="slot-mapping"
    >
      <div className="font-medium">
        Apply “{scenario.name}” to {doc.title}
      </div>
      {slots.length === 0 && <p className="m-0 text-ink-muted">It has no slots to match.</p>}
      {slots.map((slot) => (
        <label key={slot.id} className="flex flex-col gap-0.5">
          <span>
            {slot.label} <span className="text-ink-muted">({matchText(slot.match)})</span>
          </span>
          <select
            className={SELECT}
            value={mapping.get(slot.id) ?? ''}
            onChange={(e) => {
              const next = new Map(mapping)
              next.set(slot.id, e.target.value === '' ? undefined : Number(e.target.value))
              setMapping(next)
            }}
            data-testid="slot-pick"
          >
            <option value="">leave unbound</option>
            {candidates(slot.match, entities).map((e) => (
              <option key={e.entity} value={e.entity}>
                #{e.entity} {e.name}
                {e.station === undefined ? '' : ` “${e.station}”`}
              </option>
            ))}
          </select>
          {slot.match.station !== undefined && slot.match.station.includes('[') && (
            <RichText text={slot.match.station} className="text-ink-muted" />
          )}
        </label>
      ))}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="slot-apply">
          Apply
        </button>
      </div>
    </form>
  )
}

/** The entities offered for a slot: stops for a station slot, else those of its type or name first, then the rest. */
function candidates(
  match: NonNullable<Scenario['slots']>[number]['match'],
  entities: readonly SlotEntity[]
): SlotEntity[] {
  if (match.station !== undefined) return entities.filter((e) => e.station !== undefined)
  const fits = (e: SlotEntity): boolean =>
    e.name === match.name || (match.type !== undefined && e.type === match.type)
  return [...entities.filter(fits), ...entities.filter((e) => !fits(e))]
}
