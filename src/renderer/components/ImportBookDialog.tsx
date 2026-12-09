import * as Dialog from '@radix-ui/react-dialog'
import { useRef, useState } from 'react'
import { folderPath } from '@core/library'
import { useLibrary, type LibraryOutcome } from '../store/library'
import { importBookString } from '../store/library-books'

/**
 * Import a blueprint book into the library as folders (docs/spec/08-library.md
 * § Folders and books): the book becomes a folder at the end of the selected
 * folder, with an entry for each blueprint and planner.
 */
export function ImportBookDialog({
  initial,
  onClose,
  onDone
}: Readonly<{
  /** The string to import, when it came from Import, a paste or a file. */
  initial: string
  onClose(): void
  onDone(result: LibraryOutcome): void
}>): React.JSX.Element {
  const parent = useLibrary((s) => s.folder)
  const where = useLibrary((s) => folderPath(s.index, s.folder))
  const [text, setText] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)

  const submit = async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    const result = await importBookString(text, parent)
    pending.current = false
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    onDone(result)
    onClose()
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex w-[min(520px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="import-book-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">Import a book</Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            A blueprint book is kept in the library as a folder: it goes into{' '}
            {where ? `“${where}”` : 'the top of the library'}, with an entry for each blueprint and
            planner, in the book’s order.
          </Dialog.Description>
          <textarea
            value={text}
            rows={6}
            placeholder="Paste a blueprint book string"
            onChange={(e) => setText(e.target.value)}
            className="resize-y rounded border border-edge bg-panel-2 px-2 py-1 font-mono text-[11px] break-all outline-none focus:border-accent"
            data-testid="import-book-text"
          />
          {error && (
            <p role="alert" className="m-0 text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-between gap-2">
            <button
              className="btn"
              onClick={() => void window.api.clipboard.readText().then(setText)}
              data-testid="import-book-paste"
            >
              Paste from clipboard
            </button>
            <span className="flex gap-2">
              <Dialog.Close className="btn">Cancel</Dialog.Close>
              <button
                className="btn btn-primary"
                onClick={() => void submit()}
                disabled={!text.trim() || busy}
                data-testid="import-book-submit"
              >
                Import
              </button>
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
