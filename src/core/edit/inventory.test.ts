import { describe, expect, it } from 'vitest'
import {
  freeSlot,
  infinityFiltersOf,
  inventoryOf,
  withFilter,
  withInfinityFilter,
  withInfinityPipe,
  withInventory,
  withRemoveUnfiltered
} from '.'

describe('wagon inventory', () => {
  it('reads filters and the limit, ignoring other values', () => {
    expect(inventoryOf(null)).toEqual({ filters: [] })
    expect(inventoryOf({ filters: [{ index: 2, name: 'coal' }, { name: 'x' }], bar: 4 })).toEqual({
      filters: [{ index: 2, name: 'coal' }],
      bar: 4
    })
  })

  it('writes filters before the limit, and null when empty (as train_with_schedule.txt)', () => {
    const filters = withFilter([], 1, { name: 'coal' })
    const inv = withInventory(null, { bar: 10 })
    expect(inv).toEqual({ bar: 10 })
    const both = withInventory(inv, { filters })
    expect(Object.keys(both!)).toEqual(['filters', 'bar'])
    expect(both!['filters']).toEqual([
      { index: 1, name: 'coal', quality: 'normal', comparator: '=' }
    ])
    expect(withInventory(both, { filters: undefined, bar: undefined })).toBeNull()
  })

  it('finds the first free slot', () => {
    const filters = [
      { index: 1, name: 'a' },
      { index: 3, name: 'b' }
    ]
    expect(freeSlot(filters, 40)).toBe(2)
    expect(freeSlot(filters, 1)).toBeUndefined()
    expect(freeSlot([], undefined)).toBe(1)
  })
})

describe('infinity chest', () => {
  it('adds filters with a count, the default mode and the next index', () => {
    let s = withInfinityFilter(undefined, 0, { item: { name: 'iron-plate' } }, { count: 100 })
    expect(s).toEqual({ filters: [{ name: 'iron-plate', count: 100, mode: 'at-least', index: 1 }] })
    s = withInfinityFilter(s, 1, { item: { name: 'coal', quality: 'rare' } })
    expect(infinityFiltersOf(s)[1]).toEqual({
      name: 'coal',
      quality: 'rare',
      count: 1,
      mode: 'at-least',
      index: 2
    })
    s = withInfinityFilter(s, 0, { count: 5, mode: 'exactly' })
    expect(infinityFiltersOf(s)[0]).toEqual({
      name: 'iron-plate',
      count: 5,
      mode: 'exactly',
      index: 1
    })
    s = withInfinityFilter(s, 1, { item: { name: 'coal', quality: 'normal' } })
    expect(infinityFiltersOf(s)[1]).not.toHaveProperty('quality')
  })

  it('removes filters and the switch, leaving nothing when empty', () => {
    const s = withInfinityFilter(undefined, 0, { item: { name: 'coal' } })
    const on = withRemoveUnfiltered(s, true)
    expect(Object.keys(on!)).toEqual(['remove_unfiltered_items', 'filters'])
    expect(withRemoveUnfiltered(on, false)).toEqual(s)
    expect(withInfinityFilter(s, 0, null)).toBeUndefined()
    expect(withInfinityFilter(on, 0, null)).toEqual({ remove_unfiltered_items: true })
  })
})

describe('infinity pipe', () => {
  it('sets a fluid with full fill, then its settings', () => {
    let s = withInfinityPipe(undefined, { fluid: 'water' })
    expect(s).toEqual({ name: 'water', percentage: 1, mode: 'at-least' })
    s = withInfinityPipe(s, { temperature: 165, percentage: 0.5, mode: 'exactly' })
    expect(s).toEqual({ name: 'water', percentage: 0.5, temperature: 165, mode: 'exactly' })
    expect(withInfinityPipe(s, { temperature: undefined })).not.toHaveProperty('temperature')
    expect(withInfinityPipe(s, { fluid: 'steam' })!['name']).toBe('steam')
  })

  it('needs a fluid', () => {
    expect(withInfinityPipe(undefined, { percentage: 2 })).toBeUndefined()
    expect(withInfinityPipe({ name: 'water' }, { fluid: null })).toBeUndefined()
  })
})
