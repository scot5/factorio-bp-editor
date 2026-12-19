import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import {
  captureSettings,
  emptyVariant,
  keyOf,
  parametersOf,
  entityRows,
  excludedRows,
  excludedTakeover,
  excludeKeys,
  newExcludedOrphans,
  readVariantFile,
  rekeyVariant,
  resolveVariant,
  variantFile,
  type VariantDef,
  type VariantEntityKey
} from './index'

/** Entities a variant leaves out (docs/spec/10-variants.md § Excluded entities). */

const BASE = '00000000-0000-4000-8000-000000000001'

const chest = (n: number, x: number, extra: JsonObject = {}): JsonObject => ({
  entity_number: n,
  name: 'steel-chest',
  position: { x, y: 0 },
  ...extra
})
const inserter = (n: number, x: number, extra: JsonObject = {}): JsonObject => ({
  entity_number: n,
  name: 'inserter',
  position: { x, y: 1 },
  ...extra
})

/** A chest, an inserter wired to it, and a second chest; chest 3 holds a limit. */
const base = (): JsonObject => ({
  item: 'blueprint',
  entities: [chest(1, 0), inserter(2, 0), chest(3, 2, { bar: 5 })],
  wires: [
    [1, 1, 2, 1],
    [2, 1, 3, 1]
  ],
  version: 1
})

/** The key a variant stores for the base entity at `index`. */
const keyAt = (blueprint: JsonObject, index: number): VariantEntityKey =>
  excludeKeys(blueprint, {}, [index])[0]!

const variantOf = (blueprint: JsonObject, ...indexes: number[]): VariantDef => ({
  ...emptyVariant(BASE),
  excluded: indexes.map((i) => keyAt(blueprint, i))
})

const env = (blueprint: JsonObject): BlueprintEnvelope => ({ blueprint })
const entities = (blueprint: JsonObject): JsonObject[] => blueprint['entities'] as JsonObject[]

describe('excluding entities', () => {
  it('leaves the blueprint as it is when nothing is excluded', () => {
    const b = base()
    const result = resolveVariant(b, emptyVariant(BASE))
    expect(result.blueprint).toEqual(b)
    expect(result.baseIndexes).toEqual([0, 1, 2])
    expect(result.excludedEntities).toEqual([])
  })

  it('takes the entity out with its wires, and numbers the rest again', () => {
    const b = base()
    const result = resolveVariant(b, variantOf(b, 0))
    expect(entities(result.blueprint).map((e) => [e['entity_number'], e['name']])).toEqual([
      [1, 'inserter'],
      [2, 'steel-chest']
    ])
    expect(result.blueprint['wires']).toEqual([[1, 1, 2, 1]])
    expect(result.baseIndexes).toEqual([1, 2])
    expect(result.excludedEntities).toEqual([{ index: 0, entity: chest(1, 0) }])
    expect(result.excludedOrphans).toEqual([])
    // The base is not changed.
    expect(b).toEqual(base())
  })

  it('drops the wires list when none is left, and keeps the key order', () => {
    const b = base()
    const result = resolveVariant(b, variantOf(b, 1))
    expect(Object.keys(result.blueprint)).toEqual(['item', 'entities', 'version'])
  })

  it('drops schedule locomotives and stock connections of excluded entities', () => {
    const b: JsonObject = {
      item: 'blueprint',
      entities: [
        { entity_number: 1, name: 'locomotive', position: { x: 0, y: 0 } },
        { entity_number: 2, name: 'cargo-wagon', position: { x: 7, y: 0 } },
        { entity_number: 3, name: 'locomotive', position: { x: 14, y: 0 } }
      ],
      schedules: [{ locomotives: [1, 3], schedule: { records: [] } }],
      stock_connections: [
        { stock: 1, back: 2 },
        { stock: 2, front: 1, back: 3 },
        { stock: 3, front: 2 }
      ]
    }
    const result = resolveVariant(b, variantOf(b, 0))
    expect(result.blueprint['schedules']).toEqual([{ locomotives: [2], schedule: { records: [] } }])
    expect(result.blueprint['stock_connections']).toEqual([
      { stock: 1, back: 2 },
      { stock: 2, front: 1 }
    ])
  })

  it('finds the entity again after the base moves everything, and refreshes its key', () => {
    const b = base()
    const variant = variantOf(b, 1)
    const moved: JsonObject = {
      ...b,
      entities: entities(b).map((e) => ({
        ...e,
        position: { x: (e['position'] as { x: number }).x + 10, y: 0.5 }
      }))
    }
    const result = resolveVariant(moved, variant)
    expect(entities(result.blueprint).map((e) => e['name'])).toEqual(['steel-chest', 'steel-chest'])
    expect(result.excluded[0]!.position).toEqual({ x: 10, y: 0.5 })
    expect(rekeyVariant(env(moved), variant).excluded![0]!.position).toEqual({ x: 10, y: 0.5 })
  })

  it('keeps an exclusion whose entity is gone as an orphan, and warns', () => {
    const b = base()
    const variant = variantOf(b, 1)
    const without = { ...b, entities: [chest(1, 0), chest(3, 2, { bar: 5 })] }
    const result = resolveVariant(without, variant)
    expect(entities(result.blueprint)).toHaveLength(2)
    expect(result.excludedOrphans).toEqual(variant.excluded)
    expect(result.warnings.map((w) => w.message)).toContain(
      'No longer in the base: inserter at 0, 1 (excluded). The entity it excluded, if it is still there, is in this variant again.'
    )
    expect(newExcludedOrphans(env(b), env(without), variant)).toEqual(variant.excluded)
    expect(newExcludedOrphans(env(without), env(without), variant)).toEqual([])
    expect(excludedRows(without, variant)).toEqual({
      rows: [],
      orphans: [{ at: 0, title: 'inserter at 0, 1' }]
    })
  })

  it('lists the excluded entities in base order', () => {
    const b = base()
    const variant = variantOf(b, 2, 0)
    expect(excludedRows(b, variant).rows).toEqual([
      { at: 1, index: 0, title: 'steel-chest at 0, 0' },
      { at: 0, index: 2, title: 'steel-chest at 2, 0' }
    ])
    // Already excluded entities get no second key.
    expect(excludeKeys(b, variant, [0, 1, 1, 9])).toEqual([keyAt(b, 1)])
  })

  it('is saved in the definition file', () => {
    const b = base()
    const variant = variantOf(b, 1)
    expect(readVariantFile(variantFile(variant)!)).toEqual(variant)
  })
})

describe('parameters only excluded entities used', () => {
  /** An assembler with a parametrised recipe and limit, and a chest using the limit too. */
  const parametrised = (extra: JsonObject[] = []): JsonObject => ({
    item: 'blueprint',
    entities: [
      {
        entity_number: 1,
        name: 'assembling-machine-1',
        position: { x: 0, y: 0 },
        recipe: 'parameter-0'
      },
      { entity_number: 2, name: 'steel-chest', position: { x: 3, y: 0 }, bar: 7 },
      {
        entity_number: 3,
        name: 'inserter',
        position: { x: 5, y: 0 },
        control_behavior: { circuit_condition: { constant: 9 } }
      }
    ],
    parameters: [
      { type: 'id', name: 'Recipe', id: 'parameter-0' },
      { type: 'number', number: '7', name: 'Bar' },
      { type: 'number', number: '9', name: 'Limit', variable: 'lim' },
      { type: 'number', number: '50', name: 'Unused' },
      ...extra
    ],
    version: 1
  })

  it('unticks them, and warns', () => {
    const b = parametrised()
    const result = resolveVariant(b, variantOf(b, 0, 1))
    expect(result.blueprint['parameters']).toEqual([
      { type: 'id', name: 'Recipe', id: 'parameter-0', parameter: false },
      { type: 'number', 'not-parametrised': true, number: '7', name: 'Bar' },
      { type: 'number', number: '9', name: 'Limit', variable: 'lim' },
      // Never used by the base's settings: left as it is.
      { type: 'number', number: '50', name: 'Unused' }
    ])
    expect(result.unused.map((p) => p.name)).toEqual(['Recipe', 'Bar'])
    expect(result.warnings.filter((w) => w.kind === 'unused').map((w) => w.message)).toEqual([
      'Recipe is used only by excluded entities, so the game no longer asks for it.',
      'Bar is used only by excluded entities, so the game no longer asks for it.'
    ])
  })

  it('keeps one asked while an asked entry reads it', () => {
    const b = parametrised([
      { type: 'number', number: '18', name: 'Double', formula: '2*lim+p0_s', dependent: true },
      { type: 'id', name: 'Ingredient', id: 'parameter-1', 'ingredient-of': 'parameter-0' }
    ])
    const result = resolveVariant(b, variantOf(b, 0, 2))
    // Double still reads lim and p0_s; the ingredient depends on the recipe.
    expect(result.unused).toEqual([])
  })

  it('unticks a chain once nothing asked reads it', () => {
    const b = parametrised([
      { type: 'number', number: '18', name: 'Double', formula: '2*lim', dependent: true }
    ])
    // Double's value 18 is in no setting, so it is not unticked; it still reads Limit.
    expect(resolveVariant(b, variantOf(b, 2)).unused).toEqual([])
    const chained = parametrised([
      {
        type: 'number',
        number: '18',
        name: 'Double',
        formula: '2*lim',
        dependent: true,
        'not-parametrised': true
      }
    ])
    expect(resolveVariant(chained, variantOf(chained, 2)).unused.map((p) => p.name)).toEqual([
      'Limit'
    ])
  })
})

describe('own settings and exclusions', () => {
  it('keeps the own settings of an excluded entity, and applies them once it is included', () => {
    const b = base()
    const variant: VariantDef = {
      ...variantOf(b, 2),
      entities: [{ key: keyAt(b, 2), settings: [{ path: ['bar'], value: 9 }] }]
    }
    const excluded = resolveVariant(b, variant)
    expect(entities(excluded.blueprint)).toHaveLength(2)
    expect(excluded.entityOrphans).toEqual([])
    const rows = entityRows(b, variant).rows
    expect(rows.map((r) => [r.index, r.baseIndex])).toEqual([[undefined, 2]])
    const included = resolveVariant(b, { ...variant, excluded: [] })
    expect(entities(included.blueprint)[2]!['bar']).toBe(9)
  })

  it('captures an edit by the base entity when entities before it are excluded', () => {
    const b = base()
    const variant = variantOf(b, 0)
    const before = resolveVariant(b, variant).blueprint
    const after = JSON.parse(JSON.stringify(before)) as JsonObject
    entities(after)[1]!['bar'] = 6
    const captured = captureSettings(env(b), variant, env(before), env(after))
    expect(captured).toEqual({
      ok: true,
      entities: [{ key: keyAt(b, 2), settings: [{ path: ['bar'], value: 6 }] }]
    })
    const rows = entityRows(b, { ...variant, ...(captured.ok ? captured : {}) }).rows
    expect(rows.map((r) => [r.index, r.baseIndex])).toEqual([[1, 2]])
  })
})

describe('review fixes', () => {
  it('refuses to include an entity again when an orphan exclusion would take its place', () => {
    const b: JsonObject = {
      item: 'blueprint',
      entities: [chest(1, 0, { bar: 1 }), chest(2, 1, { bar: 2 })]
    }
    const [a, kb] = [keyAt(b, 0), keyAt(b, 1)]
    // Only B is left, moved onto A's place: B matches by its settings, A is an orphan.
    const next: JsonObject = { item: 'blueprint', entities: [chest(1, 0, { bar: 2 })] }
    expect(
      resolveVariant(next, { ...emptyVariant(BASE), excluded: [a, kb] }).excludedOrphans
    ).toEqual([a])
    expect(excludedTakeover(next, [a, kb], [a])).toEqual(a)
    expect(excludedTakeover(next, [a, kb], [kb])).toBeUndefined()
    expect(excludedTakeover(b, [a, kb], [a])).toBeUndefined()
  })

  it('keeps an entry asked that a formula the parser cannot read mentions', () => {
    const b: JsonObject = {
      item: 'blueprint',
      entities: [chest(1, 0, { bar: 9 }), chest(2, 2)],
      parameters: [
        { type: 'number', number: '9', name: 'Limit', variable: 'lim' },
        { type: 'number', number: '100', name: 'Capped', formula: 'min(lim,100)', dependent: true }
      ]
    }
    expect(resolveVariant(b, variantOf(b, 0)).unused).toEqual([])
  })

  it('drops warning evidence from excluded entities', () => {
    const b: JsonObject = {
      item: 'blueprint',
      entities: [
        inserter(1, 0, { filters: [{ index: 1, name: 'parameter-0' }] }),
        {
          entity_number: 2,
          name: 'constant-combinator',
          position: { x: 2, y: 0 },
          control_behavior: {
            sections: {
              sections: [{ index: 1, filters: [{ index: 1, name: 'parameter-0', count: 1 }] }]
            }
          }
        }
      ],
      parameters: [{ type: 'id', name: 'Provide', id: 'parameter-0' }]
    }
    const all = parametersOf(b)
    const values = [
      { key: keyOf(all[0]!, all), type: 'id' as const, value: { type: 'fluid', name: 'water' } }
    ]
    const message = 'Provide is used as an item filter, but water is a fluid.'
    const messages = (variant: VariantDef): string[] =>
      resolveVariant(b, variant).warnings.map((w) => w.message)
    expect(messages({ ...emptyVariant(BASE), values })).toContain(message)
    expect(messages({ ...variantOf(b, 0), values })).not.toContain(message)
  })
})
