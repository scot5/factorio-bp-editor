import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { folderPath } from '@core/library'
import { useLibrary, saveDocument } from '../store/library'

/**
 * Save to library (docs/spec/08-library.md § Saving and opening): a title,
 * prefilled with the document title, and a folder. The parent mounts it with
 * a `key` per opening, so the fields start fresh each time.
 */
export function SaveDialog({
  docId,
  title,
  onClose,
  onSaved
}: Readonly<{
  docId: string
  title: string
  onClose(): void
  onSaved(title: string): void
}>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const [name, setName] = useState(title)
  const [folder, setFolder] = useState(useLibrary.getState().folder ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const folders = index.folders
    .map((f) => ({ id: f.id, path: folderPath(index, f.id) }))
    .toSorted((a, b) => a.path.localeCompare(b.path))

  const submit = async (): Promise<void> => {
    setBusy(true)
    const result = await saveDocument(docId, { title: name, folder: folder || null })
    setBusy(false)
    if (result.ok) onSaved(name.trim())
    else setError(result.message)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="save-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">Save to library</Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            The library keeps the blueprint, its undo history and its agent chat on this computer.
          </Dialog.Description>
          <label className="flex flex-col gap-1">
            <span className="text-ink-muted">Title</span>
            <input
              autoFocus
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) void submit()
              }}
              className="rounded border border-edge bg-panel-2 px-2 py-1 outline-none focus:border-accent"
              data-testid="save-title"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-muted">Folder</span>
            <select
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              className="rounded border border-edge bg-panel-2 px-1 py-1 outline-none focus:border-accent"
              data-testid="save-folder"
            >
              <option value="">Library (no folder)</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.path}
                </option>
              ))}
            </select>
          </label>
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
              disabled={!name.trim() || busy}
              data-testid="save-submit"
            >
              Save
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
