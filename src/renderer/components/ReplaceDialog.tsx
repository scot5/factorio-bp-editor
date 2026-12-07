import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import type { CommandResult } from '../store/documents'
import { replaceFromString } from '../store/replace-actions'

/**
 * Replace from string (docs/spec/10-variants.md § Updating the base): paste a
 * blueprint exported from the game to replace the shown one, in one undo
 * step. Variants follow the new blueprint once it is saved.
 */
export function ReplaceDialog({
  title,
  onResult,
  onClose
}: Readonly<{
  /** The document's title. */
  title: string
  onResult(result: CommandResult): void
  onClose(): void
}>): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = (): void => {
    const result = replaceFromString(text)
    if (!result.ok) {
      setError(result.message)
      return
    }
    onResult(result)
    onClose()
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex w-[min(640px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="replace-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Replace “{title}” from a string
          </Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            Paste the blueprint string after changing it in the game. It replaces the shown
            blueprint, with its label, description and icons, as one step you can undo. Variants
            follow it once you save.
          </Dialog.Description>
          <textarea
            autoFocus
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) submit()
            }}
            data-testid="replace-text"
            className="h-48 resize-none rounded border border-edge bg-panel-2 p-2 font-mono text-[11px] break-all outline-none focus:border-accent"
            placeholder="0eNq…"
          />
          {error && (
            <p role="alert" className="m-0 text-danger" data-testid="replace-error">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            <button
              className="btn btn-primary"
              onClick={submit}
              disabled={!text.trim()}
              data-testid="replace-submit"
            >
              Replace
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
