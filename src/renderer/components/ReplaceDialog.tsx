import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import type { ReplaceChoice } from '@core/edit'
import { differsText, type SyncSource } from '@core/subbp'
import type { CommandResult } from '../store/documents'
import {
  applyReplace,
  prepareReplace,
  reviewReplace,
  type PreparedReplace,
  type ReplaceRow
} from '../store/replace-actions'

/**
 * Replace from string (docs/spec/10-variants.md § Updating the base): paste a
 * blueprint exported from the game to replace the shown one, in one undo
 * step. Variants follow the new blueprint once it is saved. When sub-blueprints
 * were partly removed or changed in the game, a second step asks, for each,
 * whether to unmark it or re-add it in full (11 § Replacing the parent).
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
  const [prepared, setPrepared] = useState<PreparedReplace | null>(null)
  const [review, setReview] = useState<{
    rows: ReplaceRow[]
    sources: Record<string, SyncSource>
  } | null>(null)
  const [choices, setChoices] = useState<Record<string, ReplaceChoice>>({})

  const finish = (result: CommandResult): void => {
    if (!result.ok) {
      setError(result.message)
      return
    }
    onResult(result)
    onClose()
  }

  const submit = (): void => {
    const result = prepareReplace(text)
    if (!result.ok) {
      setError(result.message)
      return
    }
    if (!result.value.differs.length) {
      finish(applyReplace(result.value))
      return
    }
    setError(null)
    setPrepared(result.value)
    void reviewReplace(result.value).then(setReview, (e: unknown) =>
      setError(e instanceof Error ? e.message : 'The sub-blueprints could not be read.')
    )
  }

  const rows = review?.rows ?? prepared?.differs ?? []
  const ready = review !== null && rows.every((r) => choices[r.id] !== undefined)

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex max-h-[85vh] w-[min(640px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="replace-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Replace “{title}” from a string
          </Dialog.Title>
          {prepared ? (
            <>
              <Dialog.Description className="m-0 text-ink-muted">
                Some sub-blueprints were changed in the game. Choose for each: <b>Unmark</b> keeps
                its entities as they are, without the link to its source; <b>Re-add in full</b> puts
                back what was removed or changed, from its source.
              </Dialog.Description>
              <ul className="m-0 flex min-h-0 list-none flex-col gap-1 overflow-y-auto p-0">
                {rows.map((row) => (
                  <ChoiceRow
                    key={row.id}
                    row={row}
                    checking={review === null}
                    choice={choices[row.id]}
                    onChoose={(c) => setChoices((s) => ({ ...s, [row.id]: c }))}
                  />
                ))}
              </ul>
            </>
          ) : (
            <>
              <Dialog.Description className="m-0 text-ink-muted">
                Paste the blueprint string after changing it in the game. It replaces the shown
                blueprint, with its label, description and icons, as one step you can undo. Variants
                follow it once you save.
              </Dialog.Description>
              <textarea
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
            </>
          )}
          {error && (
            <p role="alert" className="m-0 text-danger" data-testid="replace-error">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            {prepared ? (
              <button
                className="btn btn-primary"
                onClick={() => finish(applyReplace(prepared, choices, review?.sources))}
                disabled={!ready}
                data-testid="replace-apply"
              >
                Replace
              </button>
            ) : (
              <button
                className="btn btn-primary"
                onClick={submit}
                disabled={!text.trim()}
                data-testid="replace-submit"
              >
                Replace
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** One sub-blueprint changed in the game, with its Unmark / Re-add choice. */
export function ChoiceRow({
  row,
  group = row.id,
  checking,
  choice,
  onChoose
}: Readonly<{
  row: ReplaceRow
  /** The radio group's name: unique in the dialog. */
  group?: string
  checking: boolean
  choice: ReplaceChoice | undefined
  onChoose(choice: ReplaceChoice): void
}>): React.JSX.Element {
  const option = (value: ReplaceChoice, label: string, disabled: boolean): React.JSX.Element => (
    <label className={`flex items-center gap-1 ${disabled ? 'opacity-50' : ''}`}>
      <input
        type="radio"
        name={`replace-${group}`}
        checked={choice === value}
        disabled={disabled}
        onChange={() => onChoose(value)}
        data-testid={`replace-${value}`}
      />
      <span>{label}</span>
    </label>
  )
  return (
    <li
      className="rounded border border-edge px-2 py-1.5"
      data-testid="replace-row"
      data-instance={row.id}
    >
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{row.title}</span>
          <span className="text-ink-muted">: {differsText(row)}</span>
        </span>
        {option('unmark', 'Unmark', false)}
        {option('restore', 'Re-add in full', checking || row.blocked !== undefined)}
      </div>
      {checking && <p className="m-0 text-[12px] text-ink-muted">Checking the source…</p>}
      {row.blocked && (
        <p role="alert" className="m-0 text-[12px] text-danger" data-testid="replace-blocked">
          {row.blocked}
        </p>
      )}
    </li>
  )
}
