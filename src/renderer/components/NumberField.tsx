import { useState } from 'react'

interface Props {
  value: number | undefined
  /** Called with the new whole number, or `undefined` when the field is emptied. */
  onCommit(value: number | undefined): void
  min?: number
  max?: number
  placeholder?: string
  testId: string
}

/**
 * A whole-number field that commits on Enter or leaving it; Escape reverts.
 * Values are clamped to `min` / `max`; an empty field means "not set".
 */
export function NumberField({
  value,
  onCommit,
  min,
  max,
  placeholder,
  testId
}: Readonly<Props>): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === undefined ? '' : String(value))

  const commit = (): void => {
    if (draft === null) return
    setDraft(null)
    const text = draft.trim()
    let next: number | undefined
    if (text !== '') {
      const n = Math.round(Number(text))
      if (!Number.isFinite(n)) return
      next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n))
    }
    if (next !== value) onCommit(next)
  }

  return (
    <input
      type="number"
      inputMode="numeric"
      className="w-20 rounded border border-edge bg-panel-2 px-1.5 py-0.5"
      value={shown}
      min={min}
      max={max}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit()
        else if (event.key === 'Escape') setDraft(null)
      }}
      data-testid={testId}
    />
  )
}
