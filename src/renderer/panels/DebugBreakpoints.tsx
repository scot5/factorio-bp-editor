import clsx from 'clsx'
import type { BlueprintLayout } from '@core/model'
import { displayName } from '@core/prototypes'
import { conditionText, type Breakpoint } from '@core/sim'
import { RichText } from '../components/RichText'
import { breakpointToDraft, type Draft } from '../sim/breakpoint-draft'
import { useAssets } from '../store/assets'
import { breakpointsOf, useDebug, type DebugSessionState } from '../store/debug'
import { BreakpointEditor } from './BreakpointEditor'
import { SMALL_BUTTON } from './form-styles'
import { Section } from './Section'

/**
 * The Breakpoints section of the Debug tool window (09 § Breakpoints): the
 * list with enable toggles and hit counts, and the editor.
 */

export interface Editing {
  id: string
  enabled: boolean
  draft: Draft
}

function hitText(bp: Breakpoint): string {
  switch (bp.hit?.mode) {
    case 'nth':
      return ` · only hit ${bp.hit.n}`
    case 'from':
      return ` · from hit ${bp.hit.n}`
    case 'multiple':
      return ` · every ${bp.hit.n} hits`
    default:
      return ''
  }
}

/** Whether an entity's output has its own networks (connectors 3 and 4). */
const isCombinator = (name: string): boolean =>
  name.endsWith('-combinator') && name !== 'constant-combinator'

export function DebugBreakpoints({
  session,
  layout,
  editing,
  onEdit
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  editing: Editing | null
  onEdit(editing: Editing | null): void
}>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const { docId, path, frame } = session
  const breakpoints = useDebug((s) => breakpointsOf(s, docId, path))
  const save = (list: readonly Breakpoint[]): void =>
    useDebug.getState().setBreakpoints(docId, path, list)
  const byNumber = new Map(layout?.entities.map((e) => [e.entity.entity_number, e.entity.name]))
  const nameOf = (entity: number): string | undefined => {
    const name = byNumber.get(entity)
    return name === undefined ? undefined : displayName(db, 'entity', name)
  }
  const status = new Map(frame?.breakpoints.map((b) => [b.id, b]))
  const hitIds = new Set(frame?.hits?.map((h) => h.id))
  const entity = editing
    ? layout?.entities.find((e) => e.entity.entity_number === editing.draft.entity)
    : undefined
  const states = editing ? Object.keys(session.entities.get(editing.draft.entity)?.state ?? {}) : []

  return (
    <Section id="debug.breakpoints" title="Breakpoints" summary={breakpoints.length || undefined}>
      <div className="flex flex-col gap-1 px-1.5 text-[12px]" data-testid="debug-breakpoints">
        {breakpoints.length === 0 && !editing && (
          <p className="m-0 px-1.5 text-ink-muted">
            Probe an entity and use “Break when…” to pause the run when its signals do something.
          </p>
        )}
        {breakpoints.map((bp) => {
          const s = status.get(bp.id)
          const draft = breakpointToDraft(bp)
          return (
            <div
              key={bp.id}
              className={clsx(
                'flex items-start gap-1.5 rounded px-1.5 py-0.5',
                hitIds.has(bp.id) && 'bg-accent/15'
              )}
              data-testid="breakpoint-row"
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={bp.enabled}
                onChange={(e) =>
                  save(
                    breakpoints.map((b) =>
                      b.id === bp.id ? { ...b, enabled: e.target.checked } : b
                    )
                  )
                }
                aria-label="Enabled"
                data-testid="breakpoint-enabled"
              />
              <span className="min-w-0 flex-1 break-words">
                {bp.label && <span className="font-medium">{bp.label}: </span>}
                <RichText text={conditionText(bp.when, nameOf)} />
                <span className="text-ink-muted">
                  {hitText(bp)}
                  {bp.log !== undefined && ' · logs'}
                </span>
                {s && !s.bound && <span className="text-danger"> · target missing</span>}
              </span>
              <span
                className="text-ink-muted tabular-nums"
                title="Hits so far"
                data-testid="breakpoint-hits"
              >
                {s?.hits ?? 0}
              </span>
              {draft && (
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  onClick={() => onEdit({ id: bp.id, enabled: bp.enabled, draft })}
                  data-testid="breakpoint-edit"
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => save(breakpoints.filter((b) => b.id !== bp.id))}
                aria-label="Remove breakpoint"
                title="Remove breakpoint"
                data-testid="breakpoint-remove"
              >
                ×
              </button>
            </div>
          )
        })}
        {editing && (
          <BreakpointEditor
            key={editing.id}
            initial={editing.draft}
            id={editing.id}
            enabled={editing.enabled}
            entityName={entity ? displayName(db, 'entity', entity.entity.name) : 'entity'}
            combinator={entity ? isCombinator(entity.entity.name) : false}
            states={states}
            onSave={(bp) => {
              const exists = breakpoints.some((b) => b.id === bp.id)
              save(
                exists ? breakpoints.map((b) => (b.id === bp.id ? bp : b)) : [...breakpoints, bp]
              )
              onEdit(null)
            }}
            onCancel={() => onEdit(null)}
          />
        )}
      </div>
    </Section>
  )
}
