import * as Dialog from '@radix-ui/react-dialog'
import { useMemo, useState } from 'react'
import { entryPath } from '@core/library'
import type { OpenDocument } from '../store/documents'
import { useLibrary } from '../store/library'
import { relinkChoices } from '../store/subbp'

/**
 * Relink… (docs/spec/11-sub-blueprints.md § Out of date): picks another
 * blueprint or variant from the library for the selected instances. Entries
 * that would put the shown entry inside itself are not offered.
 */
export function RelinkDialog({
  doc,
  onPick,
  onClose
}: Readonly<{
  doc: OpenDocument
  onPick(source: string): void
  onClose(): void
}>): React.JSX.Element {
  const index = useLibrary((s) => s.index)
  const [query, setQuery] = useState('')
  const choices = useMemo(() => relinkChoices(doc, index), [doc, index])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? choices.filter((e) => e.title.toLowerCase().includes(q)) : choices
  }, [choices, query])

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex max-h-[80vh] w-[min(460px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="subbp-relink-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">
            Relink sub-blueprint
          </Dialog.Title>
          <Dialog.Description className="m-0 text-ink-muted">
            Pick the blueprint or variant it comes from. It is rebuilt from that entry, in the same
            place.
          </Dialog.Description>
          <input
            value={query}
            placeholder="Search"
            onChange={(e) => setQuery(e.target.value)}
            className="rounded border border-edge bg-panel-2 px-2 py-1 outline-none focus:border-accent"
            data-testid="subbp-relink-search"
          />
          <ul className="m-0 min-h-0 flex-1 overflow-y-auto p-0">
            {shown.map((entry) => (
              <li key={entry.id} className="list-none">
                <button
                  className="flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left hover:bg-panel-2"
                  onClick={() => onPick(entry.id)}
                  data-testid="subbp-relink-entry"
                >
                  <span className="truncate">
                    {entry.title}
                    {entry.kind === 'variant' && <span className="text-ink-muted"> · variant</span>}
                  </span>
                  <span className="truncate text-[11px] text-ink-muted">
                    {entryPath(index, entry)}
                  </span>
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="list-none px-2 py-1 text-ink-muted">No blueprint fits.</li>
            )}
          </ul>
          <div className="flex justify-end">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
