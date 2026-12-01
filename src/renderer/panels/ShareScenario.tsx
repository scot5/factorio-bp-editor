import { useState } from 'react'
import type { BlueprintLayout } from '@core/model'
import type { Scenario } from '@core/sim'
import { useAssets } from '../store/assets'
import { matchText, saveShared, sharedDraft, slotEntitiesOf } from '../store/shared-scenarios'

/**
 * Save to scenario library (docs/spec/09-circuit-debugger.md § Scenario
 * library): the scenario's entity references become slots, which the user
 * can rename before saving.
 */
export function ShareScenario({
  scenario,
  layout,
  onDone
}: Readonly<{
  scenario: Scenario
  layout: BlueprintLayout | null
  onDone(message: string | null): void
}>): React.JSX.Element {
  const lookup = useAssets((s) => s.lookup)
  const [draft, setDraft] = useState(() =>
    sharedDraft(scenario, slotEntitiesOf(layout?.entities.map((e) => e.entity) ?? [], lookup))
  )
  const [error, setError] = useState<string | null>(null)
  const slots = draft.slots ?? []
  const setLabel = (i: number, label: string): void =>
    setDraft({ ...draft, slots: slots.map((s, j) => (j === i ? { ...s, label } : s)) })

  return (
    <form
      className="flex flex-col gap-1.5 rounded border border-accent/50 p-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (slots.some((s) => !s.label.trim())) return setError('Name every slot.')
        const clean = { ...draft, slots: slots.map((s) => ({ ...s, label: s.label.trim() })) }
        void saveShared(clean).then((r) => (r.ok ? onDone(r.message ?? null) : setError(r.message)))
      }}
      data-testid="share-form"
    >
      <div className="font-medium">Save “{scenario.name}” to the scenario library</div>
      {slots.length === 0 ? (
        <p className="m-0 text-ink-muted">
          It refers to no entity, so it applies to any blueprint as is.
        </p>
      ) : (
        <>
          <p className="m-0 text-ink-muted">
            Each entity it refers to becomes a slot, matched again when it is applied.
          </p>
          {slots.map((s, i) => (
            <label key={s.id} className="flex items-center gap-1.5">
              <input
                className="min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
                value={s.label}
                maxLength={100}
                onChange={(e) => setLabel(i, e.target.value)}
                aria-label="Slot name"
                data-testid="share-slot-label"
              />
              <span className="shrink-0 text-ink-muted">{matchText(s.match)}</span>
            </label>
          ))}
        </>
      )}
      {error && (
        <p className="m-0 text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="share-save">
          Save
        </button>
      </div>
    </form>
  )
}
