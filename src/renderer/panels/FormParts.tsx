import { useMemo } from 'react'
import { qualityChoices, type Choice, type Command, type EntitiesArgs } from '@core/edit'
import type { JsonValue } from '@core/codec'
import type { BlueprintEntity } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { Icon } from '../components/Icon'
import { Picker } from '../components/Picker'

/** What every inspector form gets: the first selected entity and ways to edit them all. */
export interface FormContext {
  entity: BlueprintEntity
  type: string | undefined
  db: PrototypeDb | null
  run<A extends EntitiesArgs>(command: Command<A>, extra: Omit<A, keyof EntitiesArgs>): void
  /** Sets one top-level entity key (`undefined` removes it). */
  set(key: string, value: JsonValue | undefined, label: string): void
  /** Sets `control_behavior` keys (`undefined` removes one). */
  setCb(values: Readonly<Record<string, JsonValue | undefined>>, label: string): void
}

/** A quality dropdown; read-only text without game data. */
export function QualitySelect({
  db,
  value,
  onChange,
  testId
}: Readonly<{
  db: PrototypeDb | null
  value: string | undefined
  onChange(quality: string): void
  testId: string
}>): React.JSX.Element {
  const choices = useMemo(() => (db ? qualityChoices(db) : []), [db])
  const current = value ?? 'normal'
  if (!db) return <span data-testid={testId}>{current}</span>
  return (
    <select
      className="w-24 shrink-0 self-start rounded border border-edge bg-panel-2 px-1 py-0.5"
      value={current}
      onChange={(event) => onChange(event.target.value)}
      aria-label="Quality"
      data-testid={testId}
    >
      {!choices.some((c) => c.name === current) && <option value={current}>{current}</option>}
      {choices.map((c) => (
        <option key={c.name} value={c.name}>
          {c.label}
        </option>
      ))}
    </select>
  )
}

/** A prototype name: a picker with game data, else the name and its icon. */
export function NameField({
  db,
  value,
  kind,
  quality,
  choices,
  onPick,
  placeholder,
  testId
}: Readonly<{
  db: PrototypeDb | null
  /** The picker key of the value (see `Choice.key`). */
  value: string | undefined
  /** Icon kind of the read-only value. */
  kind?: string
  quality?: string
  choices: readonly Choice[]
  onPick(name: string | undefined): void
  placeholder?: string
  testId: string
}>): React.JSX.Element {
  if (db)
    return (
      <Picker
        value={value}
        quality={quality}
        choices={choices}
        onPick={onPick}
        placeholder={placeholder}
        testId={testId}
      />
    )
  if (!value)
    return (
      <span className="text-ink-muted" data-testid={testId}>
        {placeholder ?? 'None'}
      </span>
    )
  const name = value.slice(value.indexOf('/') + 1)
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid={testId}>
      <Icon kind={kind} name={name} quality={quality} size={16} fallback="none" />
      <span className="truncate">{name}</span>
    </span>
  )
}
