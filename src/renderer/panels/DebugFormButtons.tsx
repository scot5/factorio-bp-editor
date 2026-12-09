import { freeColor } from '@core/sim'
import { useDebug, watchesOf, type DebugFormRequest } from '../store/debug'
import { usePanels } from '../store/panels'

/**
 * "Break when…", "Watch…", "Set value…" and "Inject…" for an entity in the inspector's Debug section
 * (09 § UI): they open the Debug tool window with the form filled in, as the
 * same buttons on its Probe section do.
 */
export function DebugFormButtons({
  docId,
  entity
}: Readonly<{ docId: string; entity: number }>): React.JSX.Element | null {
  const session = useDebug((s) => s.sessions[docId])
  const color = useDebug((s) =>
    session ? freeColor(watchesOf(s, session.docId, session.path)) : undefined
  )
  if (!session) return null
  const hasReadings = session?.compiled?.readings.some((r) => r.entity === entity) ?? false
  const open = (form: DebugFormRequest['form']): void => {
    useDebug.getState().requestForm({ docId, entity, form })
    usePanels.getState().show('right', 'debug')
  }
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      <button className="btn" onClick={() => open('break')} data-testid="inspector-debug-break">
        Break when…
      </button>
      <button
        className="btn"
        disabled={color === undefined}
        title={
          color === undefined ? 'At most 8 watches' : 'Watch a signal here and on the timeline'
        }
        onClick={() => open('watch')}
        data-testid="inspector-debug-watch"
      >
        Watch…
      </button>
      {hasReadings && (
        <button className="btn" onClick={() => open('set')} data-testid="inspector-debug-set">
          Set value…
        </button>
      )}
      <button className="btn" onClick={() => open('inject')} data-testid="inspector-debug-inject">
        Inject…
      </button>
    </div>
  )
}
