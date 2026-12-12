import { useMemo } from 'react'
import {
  qualityChoices,
  signalChoices,
  signalKey,
  signalOfKey,
  type Choice,
  type Command,
  type EntitiesArgs,
  type SignalValue
} from '@core/edit'
import type { JsonValue } from '@core/codec'
import type { BlueprintEntity } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { Icon } from '../components/Icon'
import { Picker } from '../components/Picker'
import { SMALL_BUTTON } from './form-styles'

/** What every inspector form gets: the first selected entity and ways to edit them all. */
export interface FormContext {
  entity: BlueprintEntity
  type: string | undefined
  db: PrototypeDb | null
  run<A extends EntitiesArgs>(command: Command<A>, extra: Omit<A, keyof EntitiesArgs>): void
  /** Sets one top-level entity key (`undefined` removes it). */
  set(key: string, value: JsonValue | undefined, label: string): void
  /**
   * Sets `control_behavior` keys (`undefined` removes one), and `fill`'s keys
   * on each selected entity that lacks them (default signals).
   */
  setCb(
    values: Readonly<Record<string, JsonValue | undefined>>,
    label: string,
    fill?: Readonly<Record<string, JsonValue>>
  ): void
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

const choiceCache = new WeakMap<PrototypeDb, Map<string, Choice[]>>()

/** Signal choices per DB (built once): all, or only one signal type (`item`, `fluid`). */
function signalChoicesOf(db: PrototypeDb | null, only?: 'item' | 'fluid'): Choice[] {
  if (!db) return []
  let byKind = choiceCache.get(db)
  if (!byKind) {
    byKind = new Map()
    choiceCache.set(db, byKind)
  }
  const key = only ?? 'all'
  let choices = byKind.get(key)
  if (!choices) {
    const all = signalChoices(db)
    choices = only ? all.filter((c) => signalOfKey(c.key ?? c.name).type === only) : all
    byKind.set(key, choices)
  }
  return choices
}

const ICON_KIND: Readonly<Record<string, string>> = { virtual: 'virtual-signal' }

/** A signal picker (items, fluids and virtual signals, or `only` one type); read-only without game data. */
export function SignalField({
  db,
  value,
  onPick,
  only,
  placeholder,
  testId
}: Readonly<{
  db: PrototypeDb | null
  value: SignalValue | undefined
  onPick(signal: SignalValue | undefined): void
  only?: 'item' | 'fluid'
  placeholder?: string
  testId: string
}>): React.JSX.Element {
  const type = value?.type ?? 'item'
  return (
    <NameField
      db={db}
      value={value ? signalKey(value.type, value.name) : undefined}
      kind={ICON_KIND[type] ?? type}
      quality={value?.quality}
      choices={signalChoicesOf(db, only)}
      onPick={(key) => onPick(key === undefined ? undefined : signalOfKey(key))}
      placeholder={placeholder}
      testId={testId}
    />
  )
}

export function Check({
  checked,
  label,
  onChange,
  testId
}: Readonly<{
  checked: boolean
  label: string
  onChange(checked: boolean): void
  testId: string
}>): React.JSX.Element {
  return (
    <label className="flex items-center gap-1.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        data-testid={testId}
      />
      <span>{label}</span>
    </label>
  )
}

export function RemoveButton({
  label,
  onClick,
  testId
}: Readonly<{ label: string; onClick(): void; testId: string }>): React.JSX.Element {
  return (
    <button
      type="button"
      className={SMALL_BUTTON}
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid={testId}
    >
      ×
    </button>
  )
}

export function AddButton({
  label,
  onClick,
  testId
}: Readonly<{ label: string; onClick(): void; testId: string }>): React.JSX.Element {
  return (
    <button type="button" className={SMALL_BUTTON} onClick={onClick} data-testid={testId}>
      + {label}
    </button>
  )
}
