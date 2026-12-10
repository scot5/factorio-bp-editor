import { useDocuments } from '../store/documents'
import { useSimPersist } from '../store/sim-persist'

/**
 * Whether the debug config is kept (docs/spec/09-circuit-debugger.md §
 * Persistence): a library document saves it with its entry; others keep it
 * for the session. Also why a saved one could not be read or written.
 */
export function PersistNote({ docId }: Readonly<{ docId: string }>): React.JSX.Element | null {
  const doc = useDocuments((s) => s.documents.find((d) => d.id === docId))
  const broken = useSimPersist((s) => s.broken[docId])
  const failed = useSimPersist((s) => s.failed[docId])
  if (!doc) return null
  return (
    <>
      {!doc.libraryId && (
        <p className="m-0 text-ink-muted" data-testid="scenario-session-only">
          Save to the library to keep scenarios, breakpoints and watches.
        </p>
      )}
      {broken && (
        <p className="m-0 text-accent" role="alert" data-testid="scenario-broken">
          The saved debug config could not be read ({broken}). A change here replaces it.
        </p>
      )}
      {failed && (
        <p className="m-0 text-danger" role="alert" data-testid="scenario-save-failed">
          The debug config could not be saved: {failed}
        </p>
      )}
    </>
  )
}
