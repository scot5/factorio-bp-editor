import * as Dialog from '@radix-ui/react-dialog'
import { useRef, useState } from 'react'
import type { ReplaceChoice } from '@core/edit'
import { folderPath, type LibraryFolder, type Leftover } from '@core/library'
import { useLibrary } from '../store/library'
import {
  applyFolderReplace,
  outcomeText,
  prepareFolderReplace,
  type FolderChoices,
  type FolderReplaceOutcome,
  type PairReview,
  type PreparedFolderReplace
} from '../store/folder-replace'
import { ChoiceRow } from './ReplaceDialog'

/**
 * Replace a folder from a book string (docs/spec/08-library.md § Replacing a
 * folder): paste the book after changing it in the game. The review lists
 * what each item replaces, the sub-blueprints that need a choice, and the
 * folder's children the book does not have, each kept or deleted.
 */
export function FolderReplaceDialog({
  folder,
  onClose
}: Readonly<{ folder: LibraryFolder; onClose(): void }>): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<PreparedFolderReplace | null>(null)
  const [choices, setChoices] = useState<Record<string, Record<string, ReplaceChoice>>>({})
  const [remove, setRemove] = useState<ReadonlySet<string>>(new Set())
  const [done, setDone] = useState<FolderReplaceOutcome | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)

  const run = async (step: () => Promise<void>): Promise<void> => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      await step()
    } catch (e) {
      // A failure main did not answer with a message (a file error): it put its files back,
      // but the library is read again and the book must be reviewed again.
      setError(e instanceof Error ? e.message : 'The folder could not be replaced.')
      setPrepared(null)
      await useLibrary.getState().refresh()
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const review = (): Promise<void> =>
    run(async () => {
      const result = await prepareFolderReplace(folder.id, text)
      if (!result.ok) return setError(result.message)
      setError(null)
      setPrepared(result.value)
    })

  const apply = (ready: PreparedFolderReplace): Promise<void> =>
    run(async () => {
      const result = await applyFolderReplace(ready, choices, remove)
      if (!result.ok) return setError(result.message)
      setError(null)
      setDone(result.value)
    })

  const ready =
    prepared?.pairs.every((p) => p.rows.every((r) => choices[p.key]?.[r.id] !== undefined)) ?? false

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !pending.current && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          // While the replace runs, the dialog stays: its outcome is shown when it is done.
          onEscapeKeyDown={(e) => busy && e.preventDefault()}
          onInteractOutside={(e) => busy && e.preventDefault()}
          className="fixed top-1/2 left-1/2 flex max-h-[85vh] w-[min(640px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="folder-replace-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Replace “{folder.name}” from a book string
          </Dialog.Title>
          {done && <DoneStep outcome={done} />}
          {!done && prepared && (
            <ReviewStep
              prepared={prepared}
              choices={choices}
              onChoose={(key, id, choice) =>
                setChoices((s) => ({ ...s, [key]: { ...s[key], [id]: choice } }))
              }
              remove={remove}
              onRemove={(id, gone) =>
                setRemove((s) => {
                  const next = new Set(s)
                  if (gone) next.add(id)
                  else next.delete(id)
                  return next
                })
              }
            />
          )}
          {!done && !prepared && <PasteStep text={text} onText={setText} onSubmit={review} />}
          {error && (
            <p role="alert" className="m-0 text-danger" data-testid="folder-replace-error">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {done ? (
              <Dialog.Close className="btn btn-primary" data-testid="folder-replace-close">
                Close
              </Dialog.Close>
            ) : (
              <>
                <Dialog.Close className="btn" disabled={busy}>
                  Cancel
                </Dialog.Close>
                <button
                  className="btn btn-primary"
                  onClick={() => void (prepared ? apply(prepared) : review())}
                  disabled={busy || (prepared ? !ready : !text.trim())}
                  data-testid={prepared ? 'folder-replace-apply' : 'folder-replace-submit'}
                >
                  {prepared ? 'Replace' : 'Next'}
                </button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PasteStep({
  text,
  onText,
  onSubmit
}: Readonly<{ text: string; onText(text: string): void; onSubmit(): void }>): React.JSX.Element {
  return (
    <>
      <Dialog.Description className="m-0 text-ink-muted">
        Paste the book string after changing it in the game. Each blueprint and planner replaces the
        entry with its label (else the one in its slot), as Replace from string does, with an undo
        step in its history. Items that match nothing are added. Next shows what will change.
      </Dialog.Description>
      <textarea
        spellCheck={false}
        value={text}
        rows={6}
        placeholder="Paste a blueprint book string"
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) onSubmit()
        }}
        className="resize-y rounded border border-edge bg-panel-2 px-2 py-1 font-mono text-[11px] break-all outline-none focus:border-accent"
        data-testid="folder-replace-text"
      />
      <div>
        <button
          className="btn"
          onClick={() => void window.api.clipboard.readText().then(onText)}
          data-testid="folder-replace-paste"
        >
          Paste from clipboard
        </button>
      </div>
    </>
  )
}

const plural = (n: number, one: string, many: string): string =>
  n === 1 ? `1 ${one}` : `${n} ${many}`

function ReviewStep({
  prepared,
  choices,
  onChoose,
  remove,
  onRemove
}: Readonly<{
  prepared: PreparedFolderReplace
  choices: FolderChoices
  onChoose(key: string, id: string, choice: ReplaceChoice): void
  remove: ReadonlySet<string>
  onRemove(id: string, gone: boolean): void
}>): React.JSX.Element {
  const { pairs, added, leftovers } = prepared
  const adds = [
    added.entries ? plural(added.entries, 'entry', 'entries') : '',
    added.folders ? plural(added.folders, 'folder', 'folders') : ''
  ].filter(Boolean)
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
      <Dialog.Description className="m-0" data-testid="folder-replace-summary">
        {plural(pairs.length, 'entry is', 'entries are')} replaced
        {adds.length ? `, and ${adds.join(' and ')} added` : ''}.
      </Dialog.Description>
      {pairs.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {pairs.map((review) => (
            <PairRow
              key={review.key}
              review={review}
              choices={choices[review.key] ?? {}}
              onChoose={(id, choice) => onChoose(review.key, id, choice)}
            />
          ))}
        </ul>
      )}
      {leftovers.length > 0 && (
        <>
          <p className="m-0 text-ink-muted">
            Not in the book: keep them where they are, or delete them (with their variants).
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {leftovers.map((left) => (
              <LeftoverRow
                key={leftoverId(left)}
                left={left}
                gone={remove.has(leftoverId(left))}
                onChange={(gone) => onRemove(leftoverId(left), gone)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

const leftoverId = (left: Leftover): string =>
  left.child.type === 'folder' ? left.child.folder.id : left.child.entry.id

/** A matched entry: what replaces it, and anything to know or choose first. */
function PairRow({
  review,
  choices,
  onChoose
}: Readonly<{
  review: PairReview
  choices: Readonly<Record<string, ReplaceChoice>>
  onChoose(id: string, choice: ReplaceChoice): void
}>): React.JSX.Element {
  const { pair } = review
  const renamed = pair.part.title === pair.entry.title ? '' : ` ← “${pair.part.title}”`
  const notes = [
    ...(review.error ? [`${review.error} It is left as it is.`] : []),
    ...(review.unsaved ? ['It has unsaved changes: it is replaced in its tab, not saved.'] : []),
    ...review.orphans.map((o) => `Variant value no longer matches: ${o}`)
  ]
  return (
    <li
      className="rounded border border-edge px-2 py-1.5"
      data-testid="folder-replace-pair"
      data-entry={pair.entry.id}
    >
      <div className="flex gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">
          {pair.entry.title}
          {renamed}
        </span>
        <span className="text-[12px] text-ink-muted">
          {pair.by === 'label' ? 'by label' : `by slot ${pair.part.slot}`}
        </span>
      </div>
      {notes.map((note) => (
        <p key={note} className="m-0 text-[12px] text-accent" data-testid="folder-replace-note">
          {note}
        </p>
      ))}
      {review.rows.length > 0 && (
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
          {review.rows.map((row) => (
            <ChoiceRow
              key={row.id}
              row={row}
              group={`${review.key}-${row.id}`}
              checking={false}
              choice={choices[row.id]}
              onChoose={(c) => onChoose(row.id, c)}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/** A child of the folder the book does not have, with Keep / Delete. */
function LeftoverRow({
  left,
  gone,
  onChange
}: Readonly<{ left: Leftover; gone: boolean; onChange(gone: boolean): void }>): React.JSX.Element {
  const id = leftoverId(left)
  const where = useLibrary((s) => folderPath(s.index, left.folder.id))
  const name = left.child.type === 'folder' ? left.child.folder.name : left.child.entry.title
  const option = (value: boolean, label: string): React.JSX.Element => (
    <label className="flex items-center gap-1">
      <input
        type="radio"
        name={`leftover-${id}`}
        checked={gone === value}
        onChange={() => onChange(value)}
        data-testid={value ? 'folder-replace-delete' : 'folder-replace-keep'}
      />
      <span>{label}</span>
    </label>
  )
  return (
    <li
      className="flex items-center gap-3 rounded border border-edge px-2 py-1.5"
      data-testid="folder-replace-leftover"
      data-id={id}
    >
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{name}</span>
        <span className="text-ink-muted">
          {left.child.type === 'folder' ? ' (folder)' : ''} in {where}
        </span>
      </span>
      {option(false, 'Keep')}
      {option(true, 'Delete')}
    </li>
  )
}

function DoneStep({ outcome }: Readonly<{ outcome: FolderReplaceOutcome }>): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-col gap-1 overflow-y-auto" data-testid="folder-replace-done">
      <Dialog.Description className="m-0">{outcomeText(outcome.result)}</Dialog.Description>
      {outcome.notes.map((note) => (
        <p key={note} className="m-0 text-[12px] text-ink-muted">
          {note}
        </p>
      ))}
    </div>
  )
}
