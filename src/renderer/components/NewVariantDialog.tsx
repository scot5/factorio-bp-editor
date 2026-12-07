import * as Dialog from '@radix-ui/react-dialog'
import { useRef, useState } from 'react'
import { newVariant } from '../store/library'

/**
 * New variant (docs/spec/10-variants.md § Library): asks for the variant's
 * name, prefilled with the base's title, then creates the variant with
 * nothing set and opens it. The name is the entry's title only; the variant's
 * label still follows the base until it sets its own.
 */
export function NewVariantDialog({
  base,
  title,
  onClose
}: Readonly<{ base: string; title: string; onClose(): void }>): React.JSX.Element {
  const [name, setName] = useState(title)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Enter and the button share it, so a second Enter cannot create a second variant.
  const pending = useRef(false)

  const submit = async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    const result = await newVariant(base, name)
    pending.current = false
    setBusy(false)
    if (result.ok) onClose()
    else setError(result.message)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="new-variant-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">New variant</Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            A variant of “{title}” with its own parameter values. It follows every change to the
            blueprint.
          </Dialog.Description>
          <label className="flex flex-col gap-1">
            <span className="text-ink-muted">Name</span>
            <input
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) void submit()
              }}
              className="rounded border border-edge bg-panel-2 px-2 py-1 outline-none focus:border-accent"
              data-testid="new-variant-name"
            />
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
              data-testid="new-variant-submit"
            >
              Create
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
