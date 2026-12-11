import { describe, expect, it } from 'vitest'
import type { Blueprint, BlueprintEntity, BlueprintTile } from '../model'
import { outsideInstances } from './outside'
import type { Instance } from './types'

const instance = (id: string, entities: number[], tiles: Instance['tiles'] = []): Instance => ({
  id,
  source: 's',
  title: id,
  placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
  members: entities.map((entity) => ({ entity, src: entity, name: 'x', at: { x: 0, y: 0 } })),
  tiles,
  parameters: [],
  hash: ''
})

const chest = (n: number, x: number): BlueprintEntity => ({
  entity_number: n,
  name: 'iron-chest',
  position: { x: x + 0.5, y: 0.5 }
})

const tile = (x: number, y: number): BlueprintTile => ({
  name: 'concrete',
  position: { x, y }
})

describe('outsideInstances', () => {
  // 1, 2: unloader members; 3, 4: another instance; 5, 6: loose.
  const parent = {
    entities: [chest(1, 0), chest(5, 4), chest(2, 1), chest(3, 2), chest(4, 3), chest(6, 5)],
    wires: [
      [1, 1, 2, 1], // inside the unloader
      [2, 1, 5, 1], // unloader → loose: far end 2
      [3, 2, 4, 2], // inside the other instance
      [4, 1, 1, 1], // between two instances
      [6, 1, 4, 2], // loose → other instance: far end 4
      [5, 1, 6, 1] // loose → loose
    ],
    tiles: [tile(0, 0), tile(1, 0), tile(4, 0), tile(9, 9)]
  } as Blueprint
  const instances = [
    instance(
      'a',
      [1, 2],
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 }
      ]
    ),
    instance('b', [3, 4])
  ]

  it('takes loose entities and the members at the far end of their wires, in blueprint order', () => {
    const out = outsideInstances(parent, instances)
    // Indexes: 5 → 1, 2 → 2, 4 → 4, 6 → 5.
    expect(out.indexes).toEqual([1, 2, 4, 5])
    expect(out.farEnds).toBe(2)
  })

  it('leaves out the tiles an instance placed', () => {
    expect(outsideInstances(parent, instances).tiles).toEqual([tile(4, 0), tile(9, 9)])
  })

  it('takes everything without instances', () => {
    const out = outsideInstances(parent, [])
    expect(out.indexes).toEqual([0, 1, 2, 3, 4, 5])
    expect(out.farEnds).toBe(0)
    expect(out.tiles).toHaveLength(4)
  })

  it('takes nothing when every entity and tile belongs to an instance', () => {
    const all = {
      entities: [chest(1, 0), chest(2, 1)],
      wires: [[1, 1, 2, 1]],
      tiles: [tile(0, 0)]
    } as Blueprint
    const out = outsideInstances(all, [instance('a', [1, 2], [{ x: 0, y: 0 }])])
    expect(out).toEqual({ indexes: [], farEnds: 0, tiles: [] })
  })
})
