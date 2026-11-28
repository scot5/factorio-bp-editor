import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import {
  emptyHistory,
  execute,
  filterModeOf,
  filterModeValue,
  firstFreeIndex,
  isEmptyMapper,
  mapperKey,
  mapperOfKey,
  mapperTargetOf,
  newEntityFilter,
  qualityFilterOf,
  setPlannerSettings,
  settingsOf,
  slotsOf,
  tileSelectionModeOf,
  undo,
  withDestinationQuality,
  withFilterName,
  withMapperSide,
  withMapperTarget,
  withModuleLimit,
  withQualityFilter,
  withSlot,
  type Command,
  type ExecuteResult
} from '.'
import { getNode } from '../model'

const V = 562954250027018

function ok(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(`unexpected rejection: ${result.message}`)
  return result
}

function run<A>(envelope: BlueprintEnvelope, command: Command<A>, args: A): ExecuteResult {
  return execute(envelope, emptyHistory(), command, args, { activePath: [] })
}

const decon = (settings: JsonObject): BlueprintEnvelope => ({
  deconstruction_planner: { settings, item: 'deconstruction-planner', version: V }
})

const settings = (env: BlueprintEnvelope): JsonObject => settingsOf(getNode(env, [])!)

describe('setPlannerSettings', () => {
  it('puts new keys where the game writes them and keeps existing ones in place', () => {
    const env = decon({
      entity_filters: [{ name: 'inserter', index: 0 }],
      tile_selection_mode: 2,
      icons: [{ signal: { name: 'inserter' }, index: 1 }]
    })
    const out = ok(
      run(env, setPlannerSettings, {
        path: [],
        values: { tile_filters: [{ name: 'landfill', index: 0 }], entity_filter_mode: 1 },
        label: 'Set filters'
      })
    ).envelope
    expect(Object.keys(settings(out))).toEqual([
      'entity_filters',
      'entity_filter_mode',
      'tile_selection_mode',
      'tile_filters',
      'icons'
    ])
    const back = ok(
      run(out, setPlannerSettings, {
        path: [],
        values: { tile_selection_mode: 0, entity_filter_mode: undefined },
        label: 'Set mode'
      })
    ).envelope
    expect(settings(back)).toMatchObject({ tile_selection_mode: 0 })
    expect('entity_filter_mode' in settings(back)).toBe(false)
  })

  it('creates settings when missing, but not for removals only', () => {
    const env: BlueprintEnvelope = { upgrade_planner: { item: 'upgrade-planner', version: V } }
    const none = ok(
      run(env, setPlannerSettings, { path: [], values: { mappers: undefined }, label: 'x' })
    )
    expect(none.changed).toBe(false)
    const out = ok(
      run(env, setPlannerSettings, {
        path: [],
        values: { mappers: [{ from: { type: 'entity', name: 'inserter' }, index: 0 }] },
        label: 'x'
      })
    ).envelope
    expect(Object.keys(out['upgrade_planner'] as JsonObject)).toEqual([
      'settings',
      'item',
      'version'
    ])
  })

  it('works inside a book and undoes', () => {
    const env: BlueprintEnvelope = {
      blueprint_book: {
        blueprints: [{ ...decon({}), index: 2 }],
        item: 'blueprint-book',
        active_index: 2,
        version: V
      }
    }
    const result = ok(
      run(env, setPlannerSettings, {
        path: [2],
        values: { trees_and_rocks_only: true },
        label: 'Trees and rocks only'
      })
    )
    expect(settingsOf(getNode(result.envelope, [2])!)).toEqual({ trees_and_rocks_only: true })
    expect(undo(result.envelope, result.history)!.envelope).toEqual(env)
  })

  it('rejects other items', () => {
    const env: BlueprintEnvelope = { blueprint: { item: 'blueprint', version: V } }
    const result = run(env, setPlannerSettings, { path: [], values: { x: 1 }, label: 'x' })
    expect(result.ok).toBe(false)
  })

  it('never merges: each pick is its own undo step', () => {
    expect(setPlannerSettings.mergeKey).toBeUndefined()
  })
})

describe('slot lists', () => {
  const list: JsonObject[] = [{ name: 'a', index: 0 }, { name: 'b', index: 4 }, { bad: true }]

  it('reads entries in index order', () => {
    expect(slotsOf([list[1]!, list[0]!]).map((e) => e['name'])).toEqual(['a', 'b'])
    expect(slotsOf(undefined)).toEqual([])
  })

  it('finds the first free index', () => {
    expect(firstFreeIndex(list)).toBe(1)
    expect(firstFreeIndex(list, 4)).toBe(5)
    expect(firstFreeIndex(undefined)).toBe(0)
  })

  it('sets, inserts in index order and removes', () => {
    const set = withSlot(list, 2, { name: 'c', index: 99 })!
    expect(set.map((e) => (e as JsonObject)['index'])).toEqual([0, 2, 4, undefined])
    expect(set[1]).toEqual({ name: 'c', index: 2 })
    expect(Object.keys(set[1] as JsonObject)).toEqual(['name', 'index'])
    const replaced = withSlot(list, 4, { name: 'z' })!
    expect(replaced).toContainEqual({ name: 'z', index: 4 })
    expect(replaced[0]).toBe(list[0])
    expect(withSlot([{ name: 'a', index: 0 }], 0, undefined)).toBeUndefined()
  })
})

describe('quality filters', () => {
  it('reads any quality, and defaults the comparator to =', () => {
    expect(qualityFilterOf({ name: 'x' })).toEqual({})
    expect(qualityFilterOf({ name: 'x', quality: 'rare' })).toEqual({
      quality: 'rare',
      comparator: '='
    })
    expect(qualityFilterOf({ name: 'x', quality: 'rare', comparator: '>=' })).toEqual({
      quality: 'rare',
      comparator: '≥'
    })
  })

  it('writes quality and comparator before index, or removes both', () => {
    const f = withQualityFilter({ name: 'x', index: 3 }, { quality: 'epic', comparator: '≠' })
    expect(Object.keys(f)).toEqual(['name', 'quality', 'comparator', 'index'])
    expect(withQualityFilter(f, {})).toEqual({ name: 'x', index: 3 })
  })

  it('new entity filters match normal quality, as the game writes them', () => {
    expect(newEntityFilter('inserter')).toEqual({
      name: 'inserter',
      quality: 'normal',
      comparator: '='
    })
    expect(withFilterName({ name: 'a', quality: 'rare', index: 1 }, 'b')).toEqual({
      name: 'b',
      quality: 'rare',
      index: 1
    })
  })
})

describe('deconstruction modes', () => {
  it('maps filter modes to the written values', () => {
    expect(filterModeOf(undefined)).toBe('whitelist')
    expect(filterModeOf(1)).toBe('blacklist')
    expect(filterModeValue('blacklist')).toBe(1)
    expect(filterModeValue('whitelist')).toBeUndefined()
  })

  it('reads the tile selection mode with normal as default', () => {
    expect(tileSelectionModeOf(undefined)).toBe(0)
    expect(tileSelectionModeOf(3)).toBe(3)
    expect(tileSelectionModeOf(7)).toBe(0)
  })
})

describe('upgrade mappers', () => {
  it('round-trips picker keys', () => {
    expect(mapperKey({ type: 'item', name: 'speed-module' })).toBe('item/speed-module')
    expect(mapperOfKey('entity/fast-inserter')).toEqual({ type: 'entity', name: 'fast-inserter' })
    expect(mapperTargetOf({ type: 'item', name: 'm' })).toEqual({ type: 'item', name: 'm' })
    expect(mapperTargetOf({ type: 'item' })).toBeUndefined()
  })

  it('creates a source with the normal quality filter and a destination without', () => {
    expect(withMapperTarget(undefined, { type: 'entity', name: 'a' }, 'from')).toEqual({
      type: 'entity',
      name: 'a',
      quality: 'normal',
      comparator: '='
    })
    expect(withMapperTarget(undefined, { type: 'entity', name: 'b' }, 'to')).toEqual({
      type: 'entity',
      name: 'b'
    })
  })

  it('keeps quality on a rename and drops keys of the other type', () => {
    const to = {
      type: 'entity',
      name: 'assembler-2',
      quality: 'rare',
      module_slots: [{ name: 'speed-module' }]
    }
    expect(withMapperTarget(to, { type: 'entity', name: 'assembler-3' }, 'to')).toEqual({
      ...to,
      name: 'assembler-3'
    })
    expect(withMapperTarget(to, { type: 'item', name: 'speed-module' }, 'to')).toEqual({
      type: 'item',
      name: 'speed-module',
      quality: 'rare'
    })
  })

  it('writes destination quality and module limit in the API order', () => {
    const to = withModuleLimit(withDestinationQuality({ type: 'item', name: 'm' }, 'epic'), 2)
    expect(Object.keys(to)).toEqual(['type', 'name', 'quality', 'module_limit'])
    expect(withDestinationQuality(withModuleLimit(to, 0), 'normal')).toEqual({
      type: 'item',
      name: 'm'
    })
  })

  it('sets mapper sides in from, to, index order', () => {
    const m = withMapperSide({ index: 4 }, 'to', { type: 'entity', name: 'b' })
    const both = withMapperSide(m, 'from', { type: 'entity', name: 'a' })
    expect(Object.keys(both)).toEqual(['from', 'to', 'index'])
    expect(
      isEmptyMapper(withMapperSide(withMapperSide(both, 'from', undefined), 'to', undefined))
    ).toBe(true)
  })
})
