import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import type { Blueprint } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import type { Instance } from '../subbp'
import { instanceRows, instancesAmong, memberIndex, parameterRows } from './structures'

/** Instances and parameters for the read tools (docs/spec/07-agent-acp.md § Read tools). */

const instance = (
  id: string,
  title: string,
  members: number[],
  extra: Partial<Instance> = {}
): Instance => ({
  id,
  source: `src-${id}`,
  title,
  placement: { turns: 1, mirror: false, offset: { x: 4, y: 0 } },
  members: members.map((entity) => ({
    entity,
    src: entity,
    name: 'wooden-chest',
    at: { x: 0, y: 0 }
  })),
  tiles: [],
  parameters: [],
  hash: 'h',
  ...extra
})

const blueprint: Blueprint = {
  item: 'blueprint',
  version: 1,
  entities: [
    { entity_number: 1, name: 'wooden-chest', position: { x: 0.5, y: 0.5 } },
    { entity_number: 2, name: 'wooden-chest', position: { x: 2.5, y: 0.5 } },
    { entity_number: 3, name: 'wooden-chest', position: { x: 5.5, y: 3.5 } }
  ]
}

describe('instances', () => {
  const a = instance('a', 'Iron unloader', [1, 2])
  const b = instance('b', 'Coal loader', [3], {
    tiles: [{ x: 9, y: 9 }],
    overrides: { values: [{ key: 'k', type: 'number', value: 3 }] } as never
  })

  it('index members by entity_number', () => {
    expect(memberIndex([a, b]).get(3)).toBe(b)
    expect(memberIndex([a, b]).get(4)).toBeUndefined()
  })

  it('group a page of entities by instance', () => {
    expect(instancesAmong([1, 3, 7], [a, b])).toEqual([
      { id: 'a', title: 'Iron unloader', entities: [1] },
      { id: 'b', title: 'Coal loader', entities: [3] }
    ])
    expect(instancesAmong([7], [a, b])).toBeUndefined()
    expect(instancesAmong([1], [])).toBeUndefined()
  })

  it('list every instance with its box, and members only for one', () => {
    const lookup = fallbackPrototypeLookup
    const rows = instanceRows(blueprint, [a, b], lookup)
    expect(rows).toEqual([
      {
        id: 'a',
        title: 'Iron unloader',
        source: 'src-a',
        placement: a.placement,
        box: { left: 0, top: 0, right: 3, bottom: 1 },
        entity_count: 2,
        tile_count: 0,
        own_parameters: false
      },
      {
        id: 'b',
        title: 'Coal loader',
        source: 'src-b',
        placement: b.placement,
        box: { left: 5, top: 3, right: 10, bottom: 10 },
        entity_count: 1,
        tile_count: 1,
        own_parameters: true
      }
    ])
    expect(instanceRows(blueprint, [a, b], lookup, 'a')).toMatchObject([
      { id: 'a', entity_numbers: [1, 2] }
    ])
    expect(instanceRows(blueprint, [a, b], lookup, 'zz')).toEqual([])
  })
})

describe('parameterRows', () => {
  const withParams: JsonObject = {
    item: 'blueprint',
    version: 1,
    entities: [
      {
        entity_number: 4,
        name: 'assembling-machine-2',
        position: { x: 1.5, y: 1.5 },
        recipe: 'parameter-0'
      },
      {
        entity_number: 5,
        name: 'train-stop',
        position: { x: 5, y: 5 },
        station: '[item=parameter-0] Unload',
        manual_trains_limit: 3,
        color: { r: 3, g: 0, b: 0 }
      },
      { entity_number: 6, name: 'inserter', position: { x: 8.5, y: 0.5 }, direction: 3 }
    ],
    icons: [{ index: 1, signal: { name: 'parameter-0' } }],
    parameters: [
      { type: 'id', id: 'parameter-0', name: 'Item', 'ingredient-of': 'parameter-1' },
      { type: 'id', id: 'parameter-1', parameter: false },
      { type: 'number', number: '3', name: 'Train Limit', variable: 'tl' },
      { type: 'number', number: '24', formula: '8*tl', dependent: true }
    ]
  }

  it('list entries with where each is used', () => {
    expect(parameterRows(withParams)).toEqual([
      {
        index: 0,
        type: 'id',
        id: 'parameter-0',
        name: 'Item',
        asked: true,
        depends_on: { kind: 'ingredient-of', of: 'parameter-1' },
        used_by: [4, 5],
        in_icons: true
      },
      { index: 1, type: 'id', id: 'parameter-1', asked: false, used_by: [] },
      {
        index: 2,
        type: 'number',
        name: 'Train Limit',
        number: '3',
        variable: 'tl',
        asked: true,
        used_by: [5]
      },
      {
        index: 3,
        type: 'number',
        number: '24',
        formula: '8*tl',
        dependent: true,
        asked: true,
        used_by: []
      }
    ])
  })

  it('do not take a longer placeholder for a shorter one', () => {
    const b: JsonObject = {
      ...withParams,
      entities: [
        { entity_number: 9, name: 'x', position: { x: 0, y: 0 }, station: '[item=parameter-10]' }
      ],
      icons: [],
      parameters: [{ type: 'id', id: 'parameter-1' }]
    }
    expect(parameterRows(b)[0]!.used_by).toEqual([])
  })

  it('is empty without parameters', () => {
    expect(parameterRows({ item: 'blueprint', version: 1 })).toEqual([])
  })
})
