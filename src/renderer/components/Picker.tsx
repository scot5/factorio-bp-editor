import clsx from 'clsx'
import { useMemo, useState } from 'react'
import type { Choice } from '@core/edit'
import { searchByName } from '@core/prototypes'
import { Icon } from './Icon'

interface Props {
  value: string | undefined
  /** Shown on the value's icon. */
  quality?: string
  choices: readonly Choice[]
  /** Called with the picked choice's key (its name unless set), or `undefined` for "None". */
  onPick(name: string | undefined): void
  /** Offers "None" to clear the value. */
  clearable?: boolean
  placeholder?: string
  testId: string
}

/**
 * A prototype picker for the inspector (docs/spec/05-editing.md § Inspector
 * editing): the value with its icon; click to open a searchable list. Enter
 * picks the first match, Escape closes.
 */
export function Picker({
  value,
  quality,
  choices,
  onPick,
  clearable = true,
  placeholder = 'None',
  testId
}: Readonly<Props>): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const current = choices.find((c) => keyOf(c) === value)
  const results = useMemo(
    () => (query.trim() ? searchByName(choices, query, (c) => [c.label, c.name]) : choices),
    [choices, query]
  )
  const close = (): void => {
    setOpen(false)
    setQuery('')
  }
  const pick = (name: string | undefined): void => {
    close()
    if (name !== value) onPick(name)
  }

  return (
    <div
      className="min-w-0 flex-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close()
      }}
    >
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-1.5 rounded border border-edge bg-panel-2 px-1.5 py-0.5 text-left hover:border-accent/60"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        data-testid={testId}
      >
        {value && (
          <Icon
            kind={current?.kind ?? 'item'}
            name={current?.name ?? value}
            quality={quality}
            size={16}
            fallback="none"
          />
        )}
        <span className={clsx('truncate', !value && 'text-ink-muted')}>
          {value ? (current?.label ?? value) : placeholder}
        </span>
        <span className="ml-auto shrink-0 text-ink-muted" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="mt-1 rounded border border-edge bg-panel-2 p-1">
          <input
            autoFocus
            className="mb-1 w-full rounded border border-edge bg-panel px-1.5 py-0.5"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
              } else if (event.key === 'Enter' && results[0]) {
                event.preventDefault()
                pick(keyOf(results[0]))
              }
            }}
            data-testid={`${testId}-search`}
          />
          <div className="max-h-56 overflow-y-auto" data-testid={`${testId}-list`}>
            {clearable && !query.trim() && (
              <ChoiceRow label={placeholder} active={!value} onPick={() => pick(undefined)} />
            )}
            {results.map((c) => (
              <ChoiceRow
                key={keyOf(c)}
                choice={c}
                label={c.label}
                active={keyOf(c) === value}
                onPick={() => pick(keyOf(c))}
              />
            ))}
            {results.length === 0 && <p className="px-1.5 text-ink-muted">No match.</p>}
          </div>
        </div>
      )}
    </div>
  )
}

const keyOf = (c: Choice): string => c.key ?? c.name

function ChoiceRow({
  choice,
  label,
  active,
  onPick
}: Readonly<{
  choice?: Choice
  label: string
  active: boolean
  onPick(): void
}>): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={clsx(
        'flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left',
        active ? 'bg-accent/20' : 'hover:bg-white/5'
      )}
      onClick={onPick}
      data-choice={choice ? keyOf(choice) : ''}
    >
      {choice && <Icon kind={choice.kind} name={choice.name} size={16} fallback="none" />}
      <span className={clsx('truncate', !choice && 'text-ink-muted')}>{label}</span>
    </button>
  )
}
