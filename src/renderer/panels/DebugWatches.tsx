import { useState } from 'react'
import type { BlueprintLayout } from '@core/model'
import { displayName } from '@core/prototypes'
import { MAX_WATCHES, type Watch } from '@core/sim'
import { RichText } from '../components/RichText'
import { draftToWatch, type Draft } from '../sim/breakpoint-draft'
import { WATCH_COLORS, watchText } from '../sim/view'
import { useAssets } from '../store/assets'
import { useDebug, watchesOf, type DebugSessionState } from '../store/debug'
import { SignalRow } from './DebugProbe'
import { SMALL_BUTTON } from './form-styles'
import { Section } from './Section'
import { SignalAtFields, type SignalMode } from './SignalAtFields'

/**
 * The Watches section of the Debug tool window (09 § Watches and the
 * timeline): each watch's value at the current tick, its colour on the
 * timeline, and the form that adds one.
 */

export interface WatchEditing {
  id: string
  color: number
  draft: Draft
}

const MODES: readonly SignalMode[] = [
  ['signal', 'signal'],
  ['everything', 'all signals']
]

/** Whether an entity's output has its own networks (connectors 3 and 4). */
const isCombinator = (name: string): boolean =>
  name.endsWith('-combinator') && name !== 'constant-combinator'

export function DebugWatches({
  session,
  layout,
  editing,
  onEdit
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  editing: WatchEditing | null
  onEdit(editing: WatchEditing | null): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const { docId, path, frame } = session
  const watches = useDebug((s) => watchesOf(s, docId, path))
  const save = (list: readonly Watch[]): void => useDebug.getState().setWatches(docId, path, list)
  const values = new Map(frame?.watches.map((w) => [w.id, w]))
  const byNumber = new Map(layout?.entities.map((e) => [e.entity.entity_number, e.entity.name]))
  const nameOf = (entity: number): string | undefined => {
    const name = byNumber.get(entity)
    return name === undefined ? undefined : displayName(db, 'entity', name)
  }

  return (
    <Section
      id="debug.watches"
      title="Watches"
      summary={watches.length ? `${watches.length} / ${MAX_WATCHES}` : undefined}
    >
      <div className="flex flex-col gap-1 px-1.5 text-[12px]" data-testid="debug-watches">
        {watches.length === 0 && !editing && (
          <p className="m-0 px-1.5 text-ink-muted">
            Probe an entity and use “Watch…” to follow a signal here and on the timeline.
          </p>
        )}
        {watches.map((w) => {
          const v = values.get(w.id)
          return (
            <div key={w.id} className="flex flex-col rounded px-1.5 py-0.5" data-testid="watch-row">
              <div className="flex items-start gap-1.5">
                <span
                  className="mt-1 size-2.5 shrink-0 rounded-sm"
                  style={{ background: WATCH_COLORS[w.color] }}
                  aria-hidden
                />
                <RichText text={watchText(w, nameOf)} className="min-w-0 flex-1 break-words" />
                <span className="tabular-nums" data-testid="watch-value">
                  {v?.value === null || v === undefined ? (
                    <span className="text-danger">target missing</span>
                  ) : (
                    v.value.toLocaleString('en')
                  )}
                </span>
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  onClick={() => save(watches.filter((x) => x.id !== w.id))}
                  aria-label="Remove watch"
                  title="Remove watch"
                  data-testid="watch-remove"
                >
                  ×
                </button>
              </div>
              {v?.values && <SignalRow label="" values={v.values} testId="watch-signals" />}
            </div>
          )
        })}
        {editing && (
          <WatchEditor
            key={editing.id}
            editing={editing}
            entityName={nameOf(editing.draft.entity) ?? 'entity'}
            combinator={isCombinator(byNumber.get(editing.draft.entity) ?? '')}
            onSave={(w) => {
              save([...watches.filter((x) => x.id !== w.id), w])
              onEdit(null)
            }}
            onCancel={() => onEdit(null)}
          />
        )}
      </div>
    </Section>
  )
}

function WatchEditor({
  editing,
  entityName,
  combinator,
  onSave,
  onCancel
}: Readonly<{
  editing: WatchEditing
  entityName: string
  combinator: boolean
  onSave(w: Watch): void
  onCancel(): void
}>): React.JSX.Element {
  const [d, setD] = useState(editing.draft)
  const [error, setError] = useState<string | null>(null)
  const set = (change: Partial<Draft>): void => {
    setD((prev) => ({ ...prev, ...change }))
    setError(null)
  }
  return (
    <form
      className="flex flex-col gap-1.5 rounded border border-accent/50 p-2"
      onSubmit={(e) => {
        e.preventDefault()
        const result = draftToWatch(d, editing.id, editing.color)
        if (result.ok) onSave(result.watch)
        else setError(result.message)
      }}
      data-testid="watch-editor"
    >
      <div className="font-medium">
        Watch {entityName} #{d.entity}
      </div>
      <SignalAtFields draft={d} set={set} combinator={combinator} modes={MODES} testId="watch" />
      <label className="flex items-center gap-1.5">
        <span className="w-14 text-ink-muted">Label</span>
        <input
          className="min-w-0 flex-1 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
          value={d.label}
          onChange={(e) => set({ label: e.target.value })}
          data-testid="watch-label"
        />
      </label>
      {error && (
        <p className="m-0 text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="watch-save">
          Save
        </button>
      </div>
    </form>
  )
}
