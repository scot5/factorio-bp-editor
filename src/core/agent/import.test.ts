import { describe, expect, it } from 'vitest'
import { encode, type JsonObject } from '../codec'
import { blueprintFromJson, blueprintFromString, IMPORT_BLUEPRINT, ImportRefused } from './import'

const current: JsonObject = {
  item: 'blueprint',
  label: 'Balancer',
  icons: [{ index: 1, signal: { name: 'splitter' } }],
  entities: [{ entity_number: 1, name: 'splitter', position: { x: 1, y: 0.5 } }],
  tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }],
  wires: [[1, 1, 1, 2]],
  schedules: [],
  version: 562954250027018
}

const parse = (value: unknown): ReturnType<typeof IMPORT_BLUEPRINT.parse> =>
  IMPORT_BLUEPRINT.parse(value)

describe('blueprintFromJson', () => {
  it('keeps the blueprint keys but not the layout, and numbers the entities in order', () => {
    const result = blueprintFromJson(
      parse({
        entities: [
          { name: 'transport-belt', position: { x: 0.5, y: 0.5 } },
          { name: 'transport-belt', position: { x: 0.5, y: 1.5 }, direction: 8 }
        ]
      }),
      current
    )
    expect(result).toEqual({
      item: 'blueprint',
      label: 'Balancer',
      icons: current['icons'],
      version: 562954250027018,
      entities: [
        { entity_number: 1, name: 'transport-belt', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'transport-belt', position: { x: 0.5, y: 1.5 }, direction: 8 }
      ]
    })
  })

  it('lets the given keys win and keeps unknown keys', () => {
    const result = blueprintFromJson(
      parse({ label: 'Flat', entities: [], tiles: [], 'snap-to-grid': { x: 4, y: 4 } }),
      current
    )
    expect(result).toMatchObject({ label: 'Flat', tiles: [], 'snap-to-grid': { x: 4, y: 4 } })
  })

  it('keeps given entity_numbers and checks them and the wires', () => {
    const a = { entity_number: 7, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } }
    const b = { entity_number: 9, name: 'small-electric-pole', position: { x: 4.5, y: 0.5 } }
    expect(
      blueprintFromJson(parse({ entities: [a, b], wires: [[7, 5, 9, 5]] }), current)
    ).toMatchObject({
      entities: [a, b],
      wires: [[7, 5, 9, 5]]
    })
    const refused = (value: unknown): void => {
      expect(() => blueprintFromJson(parse(value), current)).toThrow(ImportRefused)
    }
    refused({ entities: [a, { ...b, entity_number: 7 }] })
    refused({ entities: [a, { name: 'x', position: { x: 2.5, y: 0.5 } }] })
    refused({ entities: [a, b], wires: [[7, 5, 8, 5]] })
  })

  it('needs a name and a position on every entity', () => {
    expect(IMPORT_BLUEPRINT.safeParse({ entities: [{ name: 'x' }] }).success).toBe(false)
    expect(IMPORT_BLUEPRINT.safeParse({}).success).toBe(false)
    expect(IMPORT_BLUEPRINT.safeParse({ entities: [], version: '2.0' }).success).toBe(false)
    expect(IMPORT_BLUEPRINT.safeParse({ entities: [], version: 1.5 }).success).toBe(false)
  })
})

describe('blueprintFromString', () => {
  it('decodes a blueprint and refuses anything else', () => {
    expect(blueprintFromString(encode({ blueprint: current }))).toEqual(current)
    expect(() => blueprintFromString('0eNnope')).toThrow(ImportRefused)
    expect(() =>
      blueprintFromString(encode({ upgrade_planner: { item: 'upgrade-planner', settings: {} } }))
    ).toThrow('not a book or planner')
  })
})
