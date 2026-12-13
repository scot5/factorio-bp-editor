import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject, JsonValue } from '../codec'
import {
  captureSettings,
  emptyVariant,
  entityRows,
  entityTakeover,
  keyOf,
  newEntityOrphans,
  parametersOf,
  readVariantFile,
  rekeyVariant,
  resolveVariant,
  variantFile,
  type ParameterValue,
  type VariantDef,
  type VariantEntity
} from './index'

/** Own entity settings of a variant (docs/spec/10-variants.md § Entity settings). */

const BASE = '00000000-0000-4000-8000-000000000001'

type Entity = JsonObject & { name: string }

const stop = (x: number, station: string, extra: JsonObject = {}): Entity => ({
  entity_number: x + 1,
  name: 'train-stop',
  position: { x, y: 1 },
  direction: 4,
  station,
  ...extra
})
const chest = (x: number, extra: JsonObject = {}): Entity => ({
  entity_number: x + 100,
  name: 'steel-chest',
  position: { x, y: 5 },
  ...extra
})

const blueprint = (entities: Entity[], parameters: JsonObject[] = []): BlueprintEnvelope => ({
  blueprint: {
    entities,
    ...(parameters.length > 0 ? { parameters } : {}),
    item: 'blueprint',
    version: 1
  }
})
const root = (envelope: BlueprintEnvelope): JsonObject =>
  (envelope as { blueprint: JsonObject }).blueprint
const entitiesIn = (envelope: JsonObject): JsonObject[] => envelope['entities'] as JsonObject[]
const resolved = (base: BlueprintEnvelope, variant: VariantDef): JsonObject[] =>
  entitiesIn(resolveVariant(root(base), variant).blueprint)

/** The variant after an edit of its resolved entities, as the store captures it. */
function tryEdit(
  base: BlueprintEnvelope,
  variant: VariantDef,
  change: (entities: JsonObject[], blueprint: JsonObject) => void
): ReturnType<typeof captureSettings> {
  const before = { blueprint: resolveVariant(root(base), variant).blueprint }
  const after = structuredClone(before)
  change(entitiesIn(after.blueprint), after.blueprint)
  return captureSettings(base, variant, before, after)
}

function edit(
  base: BlueprintEnvelope,
  variant: VariantDef,
  change: (entities: JsonObject[], blueprint: JsonObject) => void
): VariantDef {
  const result = tryEdit(base, variant, change)
  if (!result.ok) throw new Error(result.message ?? 'refused')
  return { ...variant, entities: result.entities }
}

const renamed = (base: BlueprintEnvelope, index: number, station: string): VariantDef =>
  edit(base, emptyVariant(BASE), (entities) => {
    entities[index]!['station'] = station
  })

function setParameter(base: BlueprintEnvelope, index: number, v: JsonValue): ParameterValue {
  const all = parametersOf(root(base))
  const parameter = all[index]!
  return { key: keyOf(parameter, all), type: parameter.type, value: v } as ParameterValue
}

describe('capturing an edit', () => {
  it('stores only the setting that changed', () => {
    const base = blueprint([stop(0, 'North'), stop(2, 'South', { priority: 60 })])
    const variant = renamed(base, 1, 'Iron South')
    expect(variant.entities).toEqual([
      {
        key: { name: 'train-stop', position: { x: 2, y: 1 }, hash: expect.any(String) },
        settings: [{ path: ['station'], value: 'Iron South' }]
      }
    ])
    expect(resolved(base, variant).map((e) => e['station'])).toEqual(['North', 'Iron South'])
    // The base's other settings still reach the entity.
    const next = blueprint([stop(0, 'North'), stop(2, 'South', { priority: 70 })])
    expect(resolved(next, variant)[1]).toMatchObject({ station: 'Iron South', priority: 70 })
  })

  it('tells settings inside control_behavior apart, and keeps signals and lists whole', () => {
    const base = blueprint([
      chest(0, {
        control_behavior: {
          circuit_enabled: true,
          circuit_condition: {
            first_signal: { type: 'virtual', name: 'signal-A' },
            constant: 4,
            comparator: '>'
          }
        },
        filters: [{ index: 1, name: 'coal' }]
      })
    ])
    const variant = edit(base, emptyVariant(BASE), ([entity]) => {
      const condition = (entity!['control_behavior'] as JsonObject)[
        'circuit_condition'
      ] as JsonObject
      condition['first_signal'] = { name: 'iron-plate' }
      condition['constant'] = 9
      ;(entity!['filters'] as JsonValue[]).push({ index: 2, name: 'stone' })
    })
    const at = ['control_behavior', 'circuit_condition']
    expect(variant.entities![0]!.settings).toEqual([
      { path: [...at, 'first_signal'], value: { name: 'iron-plate' } },
      { path: [...at, 'constant'], value: 9 },
      {
        path: ['filters'],
        value: [
          { index: 1, name: 'coal' },
          { index: 2, name: 'stone' }
        ]
      }
    ])
    expect(resolved(base, variant)[0]!['control_behavior']).toEqual({
      circuit_enabled: true,
      circuit_condition: { first_signal: { name: 'iron-plate' }, constant: 9, comparator: '>' }
    })
  })

  it('stores a removed setting, and one the base does not have', () => {
    const base = blueprint([stop(0, 'North', { manual_trains_limit: 3 })])
    const variant = edit(base, emptyVariant(BASE), ([entity]) => {
      delete entity!['manual_trains_limit']
      entity!['color'] = { r: 1, g: 0, b: 0 }
    })
    expect(variant.entities![0]!.settings).toEqual([
      { path: ['manual_trains_limit'] },
      { path: ['color'], value: { r: 1, g: 0, b: 0 } }
    ])
    expect(resolved(base, variant)[0]).not.toHaveProperty('manual_trains_limit')
  })

  it('drops a setting that is set back to the base’s', () => {
    const base = blueprint([stop(0, 'North')])
    const variant = renamed(base, 0, 'Iron')
    const back = edit(base, variant, ([entity]) => {
      entity!['station'] = 'North'
    })
    expect(back.entities).toEqual([])
  })

  it('keeps an own setting the base has come to agree with when another one changes', () => {
    const variant = renamed(blueprint([stop(0, 'North')]), 0, 'Iron')
    const next = edit(blueprint([stop(0, 'Iron')]), variant, ([entity]) => {
      entity!['priority'] = 60
    })
    expect(next.entities![0]!.settings).toEqual([
      { path: ['station'], value: 'Iron' },
      { path: ['priority'], value: 60 }
    ])
  })

  it('refuses edits of anything else', () => {
    const base = blueprint([stop(0, 'North'), stop(2, 'South')])
    const refuse = (change: Parameters<typeof tryEdit>[2]): void =>
      expect(tryEdit(base, emptyVariant(BASE), change)).toEqual({ ok: false })
    refuse((entities) => entities.pop())
    refuse((_, all) => (all['label'] = 'X'))
    for (const [key, value] of [
      ['name', 'rail-signal'],
      ['direction', 8],
      ['position', { x: 4, y: 1 }]
    ] as const)
      refuse(([entity]) => (entity![key] = value))
  })

  it('refuses settings too large for the variant file', () => {
    const base = blueprint([stop(0, 'North')])
    const result = tryEdit(base, emptyVariant(BASE), ([entity]) => {
      entity!['station'] = 'x'.repeat(70_000)
    })
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('too large') })
  })
})

describe('own settings and parameters', () => {
  const parameters: JsonObject[] = [
    { type: 'id', id: 'parameter-0', name: 'Provide' },
    { type: 'number', number: '3', name: 'Train Limit' }
  ]
  const base = blueprint(
    [stop(0, '[item=parameter-0] Pickup', { manual_trains_limit: 3 }), chest(0, { bar: 7 })],
    parameters
  )
  const iron = setParameter(base, 0, { name: 'iron-plate' })
  const copper = setParameter(base, 0, { name: 'copper-plate' })

  it('follow a placeholder that is filled in later', () => {
    const variant = renamed(base, 0, '[item=parameter-0] North')
    expect(resolved(base, { ...variant, values: [iron] })[0]!['station']).toBe(
      '[item=iron-plate] North'
    )
  })

  it('follow a filled value typed where the base has its placeholder', () => {
    const variant = edit(base, { ...emptyVariant(BASE), values: [iron] }, ([entity]) => {
      expect(entity!['station']).toBe('[item=iron-plate] Pickup')
      entity!['station'] = '[item=iron-plate] North'
    })
    expect(resolved(base, variant)[0]!['station']).toBe('[item=iron-plate] North')
    expect(resolved(base, { ...variant, values: [copper] })[0]!['station']).toBe(
      '[item=copper-plate] North'
    )
  })

  it('keep a value typed where the base has no placeholder', () => {
    const variant = edit(base, { ...emptyVariant(BASE), values: [iron] }, (entities) => {
      entities[1]!['filters'] = [{ index: 1, name: 'iron-plate' }]
    })
    expect(resolved(base, { ...variant, values: [copper] })[1]!['filters']).toEqual([
      { index: 1, name: 'iron-plate' }
    ])
  })

  it('are never changed by a number parameter', () => {
    const limit = setParameter(base, 1, 5)
    const variant = edit(base, { ...emptyVariant(BASE), values: [limit] }, (entities) => {
      expect(entities[0]!['manual_trains_limit']).toBe(5)
      entities[0]!['manual_trains_limit'] = 3
    })
    expect(resolved(base, variant)[0]!['manual_trains_limit']).toBe(3)
  })

  it('warn about an amount the game would change, and a placeholder nobody declares', () => {
    const variant = edit(base, emptyVariant(BASE), (entities) => {
      entities[0]!['station'] = '[item=parameter-4] North'
      entities[1]!['bar'] = 3
    })
    expect(resolveVariant(root(base), variant).warnings).toEqual([
      {
        kind: 'placeholder',
        message:
          'train-stop at 0, 1: station uses parameter-4, which is no parameter of this variant, so the game cannot fill it in.'
      },
      {
        kind: 'shared-value',
        message:
          'steel-chest at 0, 5: bar is 3, the same as Train Limit; the game will change them together.'
      }
    ])
  })
})

describe('finding the entity again', () => {
  const base = blueprint([stop(0, 'North'), stop(2, 'South'), chest(0), chest(1)])
  const stations = (next: BlueprintEnvelope, variant: VariantDef): unknown[] =>
    resolved(next, variant).map((e) => e['station'])

  it('finds a moved and renumbered one by its settings', () => {
    const variant = renamed(base, 1, 'Iron')
    // Shifted so that the other stop is now where this one was.
    const next = blueprint([
      { ...stop(4, 'South'), entity_number: 1 },
      { ...stop(2, 'North'), entity_number: 2 }
    ])
    expect(stations(next, variant)).toEqual(['Iron', 'North'])
    // Save refreshes its key.
    expect(rekeyVariant(next, variant).entities![0]!.key.position).toEqual({ x: 4, y: 1 })
  })

  it('finds one whose settings changed by its place', () => {
    const variant = renamed(base, 1, 'Iron')
    const next = blueprint([stop(0, 'North'), stop(2, 'West')])
    expect(stations(next, variant)).toEqual(['North', 'Iron'])
  })

  it('finds the only one of its prototype, moved and changed', () => {
    const variant = renamed(blueprint([stop(0, 'North')]), 0, 'Iron')
    expect(stations(blueprint([stop(8, 'West')]), variant)).toEqual(['Iron'])
    // Not once there are two: it could be either.
    expect(stations(blueprint([stop(8, 'West'), stop(10, 'East')]), variant)).toEqual([
      'West',
      'East'
    ])
  })

  it('never moves settings to a look-alike', () => {
    const variant = edit(base, emptyVariant(BASE), (entities) => {
      entities[2]!['bar'] = 4
    })
    expect(variant.entities![0]!.key.shared).toBe(true)
    // The chest is gone; the one left had the same settings, but is another chest.
    const next = blueprint([chest(1)])
    const result = resolveVariant(root(next), variant)
    expect(entitiesIn(result.blueprint)[0]).not.toHaveProperty('bar')
    expect(result.entityOrphans).toEqual(variant.entities)
    expect(result.warnings).toEqual([
      { kind: 'orphan', message: 'No longer in the base: steel-chest at 0, 5 (bar: 4).' }
    ])
    expect(newEntityOrphans(base, next, variant)).toEqual(variant.entities)
    expect(newEntityOrphans(next, next, variant)).toEqual([])
  })

  it('reports an orphan that would take the place of cleared settings', () => {
    const one = blueprint([stop(8, 'West')])
    const orphan = renamed(blueprint([stop(0, 'North')]), 0, 'Iron').entities![0]!
    const own = renamed(one, 0, 'Copper').entities![0]!
    const items: VariantEntity[] = [orphan, own]
    expect(resolved(one, { ...emptyVariant(BASE), entities: items })[0]!['station']).toBe('Copper')
    expect(entityTakeover(root(one), items, [orphan])).toBe(orphan)
    expect(entityTakeover(root(one), items, items)).toBeUndefined()
    // So is setting the station back to the base's.
    expect(
      tryEdit(one, { ...emptyVariant(BASE), entities: items }, ([entity]) => {
        entity!['station'] = 'West'
      })
    ).toMatchObject({ ok: false, message: expect.stringContaining('train-stop at 0, 1') })
  })
})

describe('the definition', () => {
  const base = blueprint([stop(0, 'North'), chest(0)])

  it('survives its file, and lists what it sets', () => {
    const variant = edit(base, emptyVariant(BASE), (entities) => {
      entities[1]!['bar'] = 4
      entities[0]!['station'] = 'Iron'
    })
    expect(readVariantFile(variantFile(variant)!)).toEqual(variant)
    const { rows, orphans } = entityRows(root(base), variant)
    expect(rows.map((r) => [r.index, r.title, r.settings])).toEqual([
      [0, 'train-stop at 0, 1', [{ label: 'station', text: 'Iron' }]],
      [1, 'steel-chest at 0, 5', [{ label: 'bar', text: '4' }]]
    ])
    expect(orphans).toEqual([])
  })

  it('cannot set what places an entity', () => {
    const [entity] = renamed(base, 0, 'Iron').entities!
    const withPath = (path: string[]): string =>
      JSON.stringify({
        ...emptyVariant(BASE),
        entities: [{ ...entity, settings: [{ path, value: 1 }] }]
      })
    expect(readVariantFile(withPath(['priority']))).not.toBeNull()
    expect(readVariantFile(withPath(['position', 'x']))).toBeNull()
    expect(readVariantFile(withPath(['tags', '__proto__']))).toBeNull()
    expect(readVariantFile(withPath([]))).toBeNull()
  })
})
