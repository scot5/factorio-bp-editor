import { useEffect, useState } from 'react'
import type { LibraryResult } from '@core/library'
import { useAssets } from '../store/assets'
import { exportWithVariants, type VariantBookExport } from '../store/library'
import { ExportBody, ExportShell } from './ExportDialog'

/**
 * Export with variants (docs/spec/10-variants.md § Export): one book holding
 * the saved base in slot 0 and its saved variants after it, resolved.
 */
export function VariantBookDialog({
  base,
  onClose
}: Readonly<{ base: string; onClose(): void }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  // One result per read, so a later read replaces an earlier failure.
  const [result, setResult] = useState<LibraryResult<VariantBookExport> | null>(null)

  useEffect(() => {
    let current = true
    void exportWithVariants(base, db ?? undefined).then((read) => {
      if (current) setResult(read)
    })
    return () => {
      current = false
    }
  }, [base, db])

  const book = result?.ok ? result.value : null
  const error = result && !result.ok ? result.message : null
  return (
    <ExportShell
      open
      onOpenChange={(open) => !open && onClose()}
      title="Export with variants"
      testId="variant-book-dialog"
    >
      <p className="m-0 text-[12px] text-ink-muted">
        One book: the blueprint first, then each variant. Made from what is saved in the library;
        unsaved changes in open tabs are not included.
      </p>
      {error && (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      )}
      {!book && !error && <p className="m-0 text-ink-muted">Reading the variants…</p>}
      {book && <ExportBody envelope={book.envelope} label={book.label} warnings={book.warnings} />}
    </ExportShell>
  )
}
