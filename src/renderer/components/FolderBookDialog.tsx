import * as Dialog from '@radix-ui/react-dialog'
import { useRef, useState } from 'react'
import { iconsOf, type SignalValue } from '@core/edit'
import type { LibraryFolder } from '@core/library'
import { IconSlots } from '../panels/ItemForms'
import { saveFolderBook } from '../store/library-books'

/**
 * A folder's book details (docs/spec/08-library.md § Folders and books): the
 * description and icons the folder exports with. The name is the label;
 * rename the folder to change it.
 */
export function FolderBookDialog({
  folder,
  onClose
}: Readonly<{ folder: LibraryFolder; onClose(): void }>): React.JSX.Element {
  const book = folder.book
  const initial = typeof book?.['description'] === 'string' ? book['description'] : ''
  const [description, setDescription] = useState(initial)
  const [icons, setIcons] = useState<(SignalValue | undefined)[]>(() =>
    book ? iconsOf({ kind: 'blueprint_book', payload: book, path: [] }) : []
  )
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)

  const submit = async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    const result = await saveFolderBook(folder.id, { description, icons })
    pending.current = false
    if (result.ok) onClose()
    else setError(result.message)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex max-h-[92vh] w-[min(480px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="folder-book-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Book details of “{folder.name}”
          </Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            The folder exports as a blueprint book with this description and these icons. Its name
            is the book’s label.
          </Dialog.Description>
          <label className="flex flex-col gap-1">
            <span className="text-ink-muted">Description</span>
            <textarea
              value={description}
              rows={5}
              onChange={(e) => setDescription(e.target.value)}
              className="resize-y rounded border border-edge bg-panel-2 px-2 py-1 font-mono text-[12px] outline-none focus:border-accent"
              data-testid="folder-book-description"
            />
          </label>
          <div className="flex flex-col gap-1">
            <span className="text-ink-muted">Icons</span>
            <IconSlots
              icons={icons}
              onChange={setIcons}
              testId="folder-book-icons"
              slotTestId="folder-book-icon"
            />
          </div>
          {error && (
            <p role="alert" className="m-0 text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            <button
              className="btn btn-primary"
              onClick={() => void submit()}
              data-testid="folder-book-save"
            >
              Save
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
