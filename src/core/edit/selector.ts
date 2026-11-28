import type { JsonValue } from '../codec'

/**
 * The selector combinator's settings (docs/spec/05-editing.md § Inspector
 * editing). Its `control_behavior` is the flat `SelectorCombinatorParameters`
 * of `runtime-api.json`: an `operation` (default `select`) and the keys of
 * that operation. Keys of other operations are kept when switching, as they
 * do nothing there.
 */

/** A setting of one operation. */
export type SelectorField =
  /** A signal (`quality: false`: a `SignalIDBase`, without quality). */
  | { kind: 'signal'; key: string; label: string; quality?: false }
  /** A switch shown as two choices; the default removes the key. */
  | {
      kind: 'bool'
      key: string
      label: string
      default: boolean
      labels: [on: string, off: string]
    }
  /** A whole number; the default removes the key. */
  | { kind: 'number'; key: string; label: string; default: number; min?: number }
  /** `index_signal`, else `index_constant` (default 0). */
  | { kind: 'index'; label: string }
  /** `quality_filter`: a quality and a comparator. */
  | { kind: 'quality-filter'; label: string }
  /** `select_quality_from_signal`, then `quality_source_signal` or `quality_source_static`. */
  | { kind: 'quality-source'; label: string }

export interface SelectorOperation {
  value: string
  label: string
  fields: readonly SelectorField[]
}

/** The operations, in the game's menu order (`SelectorCombinatorParameterOperation`). */
export const SELECTOR_OPERATIONS: readonly SelectorOperation[] = [
  {
    value: 'select',
    label: 'Select input',
    fields: [
      { kind: 'bool', key: 'select_max', label: 'Sort', default: true, labels: ['Max', 'Min'] },
      { kind: 'index', label: 'Index' }
    ]
  },
  {
    value: 'count',
    label: 'Count inputs',
    fields: [{ kind: 'signal', key: 'count_signal', label: 'Output' }]
  },
  {
    value: 'random',
    label: 'Random input',
    fields: [
      {
        kind: 'number',
        key: 'random_update_interval',
        label: 'Interval (ticks)',
        default: 0,
        min: 0
      }
    ]
  },
  { value: 'stack-size', label: 'Stack size', fields: [] },
  { value: 'rocket-capacity', label: 'Rocket capacity', fields: [] },
  {
    value: 'quality-filter',
    label: 'Quality filter',
    fields: [{ kind: 'quality-filter', label: 'Quality' }]
  },
  {
    value: 'quality-transfer',
    label: 'Quality transfer',
    fields: [
      { kind: 'quality-source', label: 'Quality from' },
      { kind: 'signal', key: 'quality_destination_signal', label: 'Output', quality: false }
    ]
  },
  {
    value: 'quality-select',
    label: 'Select quality',
    fields: [
      {
        kind: 'bool',
        key: 'select_highest_quality',
        label: 'Select',
        default: true,
        labels: ['Highest', 'Lowest']
      }
    ]
  },
  {
    value: 'time',
    label: 'Time',
    fields: [
      { kind: 'signal', key: 'game_tick_signal', label: 'Game tick' },
      { kind: 'signal', key: 'day_tick_signal', label: 'Day tick' },
      { kind: 'signal', key: 'day_length_signal', label: 'Day length' }
    ]
  }
]

/** The operation of a selector combinator's `control_behavior` (default `select`). */
export function selectorOperation(cb: Readonly<Record<string, JsonValue | undefined>>): string {
  const op = cb['operation']
  return typeof op === 'string' ? op : 'select'
}
