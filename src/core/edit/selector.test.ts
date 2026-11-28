import { describe, expect, it } from 'vitest'
import { SELECTOR_OPERATIONS, selectorOperation } from '.'

describe('selector combinator', () => {
  it('lists every operation of the 2.1 API once', () => {
    expect(SELECTOR_OPERATIONS.map((o) => o.value)).toEqual([
      'select',
      'count',
      'random',
      'stack-size',
      'rocket-capacity',
      'quality-filter',
      'quality-transfer',
      'quality-select',
      'time'
    ])
  })

  it('uses only keys of SelectorCombinatorParameters', () => {
    const known = new Set([
      'select_max',
      'count_signal',
      'random_update_interval',
      'quality_destination_signal',
      'select_highest_quality',
      'game_tick_signal',
      'day_tick_signal',
      'day_length_signal'
    ])
    for (const op of SELECTOR_OPERATIONS)
      for (const field of op.fields) if ('key' in field) expect(known).toContain(field.key)
  })

  it('reads the operation, defaulting to select', () => {
    expect(selectorOperation({})).toBe('select')
    expect(selectorOperation({ operation: 'count' })).toBe('count')
    expect(selectorOperation({ operation: 3 })).toBe('select')
  })
})
