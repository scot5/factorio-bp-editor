import { describe, expect, it } from 'vitest'
import type { Blueprint } from '../model'
import { fallbackPrototypeLookup as lookup } from '../prototypes'
import { instanceBoxes } from './outline'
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

describe('instanceBoxes', () => {
  const parent = {
    entities: [
      { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'iron-chest', position: { x: 3.5, y: 1.5 } }
    ]
  } as Blueprint

  it('covers the members’ footprints and the tile cells', () => {
    const boxes = instanceBoxes(
      parent,
      [instance('a', [1, 2]), instance('b', [], [{ x: -2, y: 5 }]), instance('c', [9])],
      lookup
    )
    expect(boxes.map((b) => [b.instance.id, b.box])).toEqual([
      ['a', { left: 0, top: 0, right: 4, bottom: 2 }],
      ['b', { left: -2, top: 5, right: -1, bottom: 6 }]
    ])
  })
})
