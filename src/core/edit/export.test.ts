import { describe, expect, it } from 'vitest'
import { packVersion, type BlueprintEnvelope, type JsonObject } from '../codec'
import type { Blueprint } from '../model'
import { needsRenumber, prepareExport } from '.'

const V2_1_25_10 = packVersion({ major: 2, minor: 1, patch: 25, build: 10 })
const V2_1_26 = packVersion({ major: 2, minor: 1, patch: 26, build: 0 })

function entity(n: number, x = n): JsonObject {
  return { entity_number: n, name: 'small-electric-pole', position: { x, y: 0 } }
}

function bp(extra: JsonObject): BlueprintEnvelope {
  return { blueprint: { item: 'blueprint', ...extra, version: V2_1_25_10 } }
}

/** The root item of an envelope. */
function root(envelope: BlueprintEnvelope): JsonObject {
  return Object.values(envelope)[0] as JsonObject
}

describe('needsRenumber', () => {
  it('is false for 1..n in array order and for no entities', () => {
    expect(needsRenumber({ entities: [entity(1), entity(2)] } as unknown as Blueprint)).toBe(false)
    expect(needsRenumber({} as Blueprint)).toBe(false)
  })

  it('is true for gaps and for numbers out of array order', () => {
    expect(needsRenumber({ entities: [entity(1), entity(3)] } as unknown as Blueprint)).toBe(true)
    expect(needsRenumber({ entities: [entity(2), entity(1)] } as unknown as Blueprint)).toBe(true)
  })
})

describe('prepareExport', () => {
  it('returns the envelope itself when nothing changes', () => {
    const envelope = bp({ entities: [entity(1), entity(2)], wires: [[1, 5, 2, 5]] })
    expect(prepareExport(envelope)).toBe(envelope)
    expect(prepareExport(envelope, { stampVersion: V2_1_25_10 })).toBe(envelope)
  })

  it('closes gaps in array order and remaps every reference', () => {
    const envelope = bp({
      entities: [entity(2), entity(5), entity(9)],
      schedules: [{ locomotives: [9], schedule: { records: [] } }],
      stock_connections: [{ stock: 9, front: 5, back: 2 }],
      wires: [
        [9, 1, 2, 1],
        [2, 5, 5, 5]
      ]
    })
    const out = root(prepareExport(envelope))
    expect(Object.keys(out)).toEqual(Object.keys(root(envelope)))
    expect((out['entities'] as JsonObject[]).map((e) => e['entity_number'])).toEqual([1, 2, 3])
    expect((out['entities'] as JsonObject[]).map((e) => e['position'])).toEqual([
      { x: 2, y: 0 },
      { x: 5, y: 0 },
      { x: 9, y: 0 }
    ])
    expect(out['schedules']).toEqual([{ locomotives: [3], schedule: { records: [] } }])
    expect(out['stock_connections']).toEqual([{ stock: 3, front: 2, back: 1 }])
    // The lower end goes first, as the game writes it.
    expect(out['wires']).toEqual([
      [1, 1, 3, 1],
      [1, 5, 2, 5]
    ])
    // The open document is not touched.
    expect(root(envelope)['wires']).toEqual([
      [9, 1, 2, 1],
      [2, 5, 5, 5]
    ])
  })

  it('drops references to numbers no entity has, and lists left empty', () => {
    const envelope = bp({
      entities: [entity(4)],
      schedules: [{ locomotives: [7] }],
      stock_connections: [{ stock: 4, front: 7 }],
      wires: [[4, 1, 7, 1]]
    })
    const out = root(prepareExport(envelope))
    expect(out['schedules']).toBeUndefined()
    expect(out['wires']).toBeUndefined()
    expect(out['stock_connections']).toEqual([{ stock: 1 }])
    expect(Object.keys(out)).toEqual(['item', 'entities', 'stock_connections', 'version'])
  })

  it('renumbers every blueprint of a book', () => {
    const envelope: BlueprintEnvelope = {
      blueprint_book: {
        item: 'blueprint-book',
        blueprints: [
          { index: 0, blueprint: { item: 'blueprint', entities: [entity(3)] } },
          {
            index: 1,
            blueprint_book: {
              item: 'blueprint-book',
              blueprints: [{ index: 0, blueprint: { item: 'blueprint', entities: [entity(1)] } }]
            }
          },
          { index: 2, blueprint: { item: 'blueprint', entities: [entity(8), entity(6)] } }
        ]
      }
    }
    const out = JSON.stringify(prepareExport(envelope))
    expect(out).not.toMatch(/"entity_number":(3|6|8)/)
    expect(out.match(/"entity_number":1/g)).toHaveLength(3)
  })

  it('stamps the version on every item with another major.minor.patch', () => {
    const envelope: BlueprintEnvelope = {
      blueprint_book: {
        item: 'blueprint-book',
        blueprints: [
          { index: 0, blueprint: { item: 'blueprint', version: V2_1_25_10 } },
          { index: 1, blueprint: { item: 'blueprint', version: V2_1_26 + 7 } },
          { index: 2, blueprint: { item: 'blueprint' } }
        ],
        version: V2_1_25_10
      }
    }
    const book = root(prepareExport(envelope, { stampVersion: V2_1_26 }))
    expect(book['version']).toBe(V2_1_26)
    const versions = (book['blueprints'] as JsonObject[]).map(
      (s) => (s['blueprint'] as JsonObject)['version']
    )
    // The 2.1.26 item keeps its build part; an item without a version gets one.
    expect(versions).toEqual([V2_1_26, V2_1_26 + 7, V2_1_26])
  })
})
