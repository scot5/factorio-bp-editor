import { useEffect, useMemo, useState } from 'react'
import {
  hasVariants,
  type FolderTree,
  type LibraryFolder,
  type LibraryResult,
  type VariantExport
} from '@core/library'
import { useAssets } from '../store/assets'
import { exportFolderAs, readFolder } from '../store/library-books'
import { ExportBody, ExportShell } from './ExportDialog'

/** The choices for variants (decided by the user, 2026-12-09: asked at every export). */
const VARIANT_CHOICES: { value: VariantExport; label: string; detail: string }[] = [
  { value: 'base', label: 'Blueprints only', detail: 'Leave the variants out.' },
  {
    value: 'nested',
    label: 'Each with its variants, as a book',
    detail: 'A blueprint with variants becomes a book of it and its variants, in its slot.'
  },
  {
    value: 'alongside',
    label: 'Variants next to their blueprint',
    detail: 'Each variant gets its own slot after its blueprint; later slots move up.'
  }
]

/**
 * Export a folder as a blueprint book (docs/spec/08-library.md § Folders and
 * books), from what is saved in the library. When the folder holds variants,
 * the user picks what to do with them first.
 */
export function FolderExportDialog({
  folder,
  onClose
}: Readonly<{ folder: LibraryFolder; onClose(): void }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const [read, setRead] = useState<LibraryResult<FolderTree> | null>(null)
  const [choice, setChoice] = useState<VariantExport | null>(null)

  useEffect(() => {
    let current = true
    void readFolder(folder.id).then((result) => {
      if (current) setRead(result)
    })
    return () => {
      current = false
    }
  }, [folder.id])

  const tree = read?.ok ? read.value : null
  const asks = tree ? hasVariants(tree) : false
  const mode = asks ? choice : 'base'
  const book = useMemo(
    () => (tree && mode ? exportFolderAs(tree, mode, db ?? undefined) : null),
    [tree, mode, db]
  )
  const error = read && !read.ok ? read.message : null

  return (
    <ExportShell
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Export “${folder.name}” as a book`}
      testId="folder-export-dialog"
    >
      <p className="m-0 text-[12px] text-ink-muted">
        Made from what is saved in the library; unsaved changes in open tabs are not included.
      </p>
      {error && (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      )}
      {!read && <p className="m-0 text-ink-muted">Reading the folder…</p>}
      {asks && (
        <fieldset
          className="m-0 flex flex-col gap-1 border-0 p-0"
          data-testid="folder-export-variants"
        >
          <legend className="pb-1">This folder holds variants. What should the book hold?</legend>
          {VARIANT_CHOICES.map((c) => (
            <label key={c.value} className="flex items-start gap-2">
              <input
                type="radio"
                name="folder-export-variants"
                checked={choice === c.value}
                onChange={() => setChoice(c.value)}
                data-testid={`folder-export-${c.value}`}
              />
              <span>
                {c.label}
                <span className="block text-[11px] text-ink-muted">{c.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {book && <ExportBody envelope={book.envelope} label={folder.name} warnings={book.warnings} />}
    </ExportShell>
  )
}
