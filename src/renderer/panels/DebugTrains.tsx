import type { BlueprintLayout } from '@core/model'
import { RichText } from '../components/RichText'
import { signalsText } from '../sim/scenario-draft'
import { trainStatus } from '../sim/train-draft'
import { newDraft } from '../sim/breakpoint-draft'
import { useDebug, type DebugSessionState } from '../store/debug'
import type { Editing } from './DebugBreakpoints'
import { Section } from './Section'

/**
 * The scenario's trains in the Debug tool window (docs/spec/09-circuit-debugger.md
 * § Trains): where each one is, its cargo, and Leave for a train that waits
 * for a click.
 */

export function DebugTrains({
  session,
  layout,
  onSelect,
  onBreak
}: Readonly<{
  session: DebugSessionState
  layout: BlueprintLayout | null
  onSelect(indexes: number[]): void
  /** Opens the breakpoint form on a train event. */
  onBreak(editing: Editing): void
}>): React.JSX.Element | null {
  const trains = session.frame?.trains ?? []
  const events = session.frame?.events ?? []
  if (trains.length === 0) return null
  const select = (stop: number | undefined): void => {
    const e = layout?.entities.find((x) => x.entity.entity_number === stop)
    if (e) onSelect([e.index])
  }
  return (
    <Section
      id="debug.trains"
      title="Trains"
      summary={trains.length}
      actions={
        <button
          className="text-[11px] text-ink-muted hover:text-ink"
          onClick={() =>
            onBreak({
              id: crypto.randomUUID(),
              enabled: true,
              draft: { ...newDraft(0, undefined), kind: 'train' }
            })
          }
          title="Pause when a train sets off, is held, arrives or leaves"
          data-testid="debug-train-break"
        >
          Break on…
        </button>
      }
    >
      <div className="flex flex-col gap-1 px-3 text-[12px]" data-testid="debug-trains">
        {trains.map((t) => (
          <div
            key={t.id}
            className="flex items-start gap-1.5 rounded px-1.5 py-0.5 hover:bg-white/5"
            data-testid="debug-train"
            data-phase={t.phase}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-col text-left"
              onClick={() => select(t.stop)}
              disabled={t.stop === undefined}
              title={t.stop === undefined ? undefined : 'Select its stop'}
            >
              <span className="font-medium">
                #{t.id}
                {t.name ? ` ${t.name}` : ''}
              </span>
              <span className="text-ink-muted" data-testid="debug-train-status">
                <RichText text={trainStatus(t)} />
              </span>
              {t.cargo.length > 0 && <RichText text={signalsText(t.cargo)} className="truncate" />}
            </button>
            {t.manual && (
              <button
                type="button"
                className="btn"
                onClick={() => useDebug.getState().override(session.docId, { leave: t.id }, null)}
                title="Its leave condition waits for this click; it leaves on the next tick"
                data-testid="debug-train-leave"
              >
                Leave
              </button>
            )}
          </div>
        ))}
        {events.length > 0 && (
          <div
            className="flex flex-col border-t border-edge/60 pt-1"
            data-testid="debug-train-events"
          >
            {events.map((e) => (
              <RichText key={e} text={e} className="text-ink-muted" />
            ))}
          </div>
        )}
        <p className="m-0 text-ink-muted">
          Destinations are simplified: an enabled stop with a free slot, the highest priority first,
          then the lowest entity number. The game also weighs path length and blocks.
        </p>
      </div>
    </Section>
  )
}
