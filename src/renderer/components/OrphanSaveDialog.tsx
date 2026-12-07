import * as Dialog from '@radix-ui/react-dialog'
import { textKeys } from './keys'

const title = (n: number): string => {
  if (n === 0) return 'Some variants could not be checked'
  return n === 1
    ? '1 variant value no longer matches a parameter'
    : `${n} variant values no longer match a parameter`
}

/** At most this many values are named; the rest are counted. */
const SHOWN = 8

/**
 * Before a base is saved (docs/spec/10-variants.md § Updating the base): the
 * variant values that would no longer match a parameter, with Save anyway
 * and Cancel. The values are kept in their variants as orphans. Variants
 * that could not be read are listed too, since their values were not checked.
 */
export function OrphanSaveDialog({
  lines,
  unchecked,
  onSave,
  onClose
}: Readonly<{
  /** "Iron unloader › Train Limit", one per value. */
  lines: readonly string[]
  /** Variants that could not be checked, with the reason. */
  unchecked: readonly string[]
  onSave(): void
  onClose(): void
}>): React.JSX.Element {
  const n = lines.length
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex w-[min(480px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="orphan-save-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">{title(n)}</Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            {n > 0
              ? 'After this save, these values are kept in their variants but not used. Open a variant to assign them to another parameter or remove them.'
              : 'Saving may leave values of these variants unused.'}
          </Dialog.Description>
          {n > 0 && (
            <ul className="m-0 space-y-0.5 pl-4 text-[12px]" data-testid="orphan-save-list">
              {textKeys(lines.slice(0, SHOWN)).map(({ key, text }) => (
                <li key={key}>{text}</li>
              ))}
              {n > SHOWN && <li className="list-none text-ink-muted">and {n - SHOWN} more</li>}
            </ul>
          )}
          {unchecked.length > 0 && (
            <div className="text-[12px]" data-testid="orphan-save-unchecked">
              <p className="m-0 text-danger">These variants could not be checked:</p>
              <ul className="m-0 space-y-0.5 pl-4">
                {textKeys(unchecked).map(({ key, text }) => (
                  <li key={key}>{text}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            <button
              className="btn btn-primary"
              onClick={() => {
                onClose()
                onSave()
              }}
              data-testid="orphan-save-anyway"
            >
              Save anyway
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
