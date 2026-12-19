import { describe, expect, it } from 'vitest'
import { decode, encode, type JsonObject, type JsonValue } from '@core/codec'
import { migrate1to2 } from '@core/migrate'
import { findAll } from '@core/model'
import {
  captureSettings,
  emptyVariant,
  excludeKeys,
  keyOf,
  numberSlotValues,
  parametersOf,
  resolveVariant,
  type ParameterValue
} from '@core/variants'
import { loadCorpus } from './corpus'

/** Variants over the corpus (docs/spec/10-variants.md § Testing). */

const blueprints = loadCorpus()
  .filter((f) => f.category !== 'legacy')
  .flatMap((file) =>
    findAll(migrate1to2(decode(file.text)).envelope, 'blueprint').map((node, i) => ({
      name: `${file.name} #${i}`,
      blueprint: node.payload
    }))
  )

const byName = (name: string): JsonObject =>
  blueprints.find((b) => b.name === `${name} #0`)!.blueprint

function setValue(base: JsonObject, index: number, v: ParameterValue['value']): ParameterValue {
  const all = parametersOf(base)
  const parameter = all.find((p) => p.index === index)!
  return { key: keyOf(parameter, all), type: parameter.type, value: v } as ParameterValue
}

/** Every leaf of a JSON value, by path. */
function leaves(
  value: JsonValue,
  path = '',
  out = new Map<string, JsonValue>()
): Map<string, JsonValue> {
  if (Array.isArray(value)) value.forEach((v, i) => leaves(v, `${path}/${i}`, out))
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) leaves(v, `${path}/${k}`, out)
  else out.set(path, value)
  return out
}

/** The parts of a blueprint a variant must never change. */
function structure(blueprint: JsonObject): unknown {
  const entities = (blueprint['entities'] as JsonObject[] | undefined) ?? []
  return {
    entities: entities.map((e) => [
      e['entity_number'],
      e['name'],
      e['position'],
      e['direction'],
      e['orientation'],
      e['items']
    ]),
    wires: blueprint['wires'],
    tiles: blueprint['tiles'],
    stock: blueprint['stock_connections']
  }
}

describe('variants over the corpus', () => {
  it.each(blueprints)('$name: resolves to itself when nothing is set', ({ blueprint }) => {
    const result = resolveVariant(blueprint, { values: [] })
    expect(JSON.stringify(result.blueprint)).toBe(JSON.stringify(blueprint))
  })

  it.each(blueprints)(
    '$name: a number parameter replaces only amounts, and every one of them',
    ({ blueprint }) => {
      const slots = numberSlotValues(blueprint)
      if (slots.length === 0) return
      const counts = new Map<number, number>()
      for (const v of slots) counts.set(v, (counts.get(v) ?? 0) + 1)
      const [value, count] = [...counts].sort((a, b) => b[1] - a[1])[0]!
      const base = structuredClone(blueprint)
      const list = (base['parameters'] as JsonValue[] | undefined) ?? []
      base['parameters'] = [...list, { type: 'number', number: String(value), name: 'Test' }]
      const target = 1_234_567
      const result = resolveVariant(base, {
        values: [setValue(base, list.length, target)]
      })

      expect(structure(result.blueprint)).toEqual(structure(base))
      const before = leaves(base)
      const changed = [...leaves(result.blueprint)].filter(([path, v]) => before.get(path) !== v)
      const paths = changed.map(([path]) => path).filter((p) => !p.startsWith('/parameters/'))
      expect(paths).toHaveLength(count)
      for (const path of paths) {
        const key = path.split('/').at(-1)!
        expect(key).not.toMatch(/^(index|x|y|r|g|b|a)$|_mode$|_id$/)
      }
    }
  )

  it.each(blueprints)('$name: own entity settings change nothing else', ({ blueprint }) => {
    const before = { blueprint }
    const after = structuredClone(before)
    const entities = (after.blueprint['entities'] as JsonObject[] | undefined) ?? []
    if (entities.length === 0) return
    const last = entities.at(-1)!
    last['station'] = 'Own name'
    const variant = emptyVariant('00000000-0000-4000-8000-000000000001')
    const captured = captureSettings(before, variant, before, after)
    if (!captured.ok) throw new Error(captured.message ?? 'refused')
    expect(captured.entities.map((e) => e.settings)).toEqual([
      [{ path: ['station'], value: 'Own name' }]
    ])
    const result = resolveVariant(blueprint, { values: [], entities: captured.entities })
    expect(JSON.stringify(result.blueprint)).toBe(JSON.stringify(after.blueprint))
  })

  it('provider_station: Provide and Train Limit set, everything else as it was', () => {
    const base = byName('provider_station.txt')
    const result = resolveVariant(base, {
      values: [setValue(base, 0, { name: 'iron-plate' }), setValue(base, 2, 2)]
    })
    expect(result.orphans).toEqual([])
    const entities = JSON.stringify(result.blueprint['entities'])
    expect(entities).not.toContain('parameter-0')
    expect(entities).toContain('"iron-plate"')
    expect(structure(result.blueprint)).toEqual(structure(base))
    const entries = result.blueprint['parameters'] as JsonObject[]
    expect(entries[0]).toMatchObject({
      type: 'id',
      name: 'Provide',
      id: 'iron-plate',
      parameter: false
    })
    expect(entries[2]).toEqual({ type: 'number', number: '2', name: 'Train Limit' })
    // Dependent parameters keep their formulas; the game computes them on placement.
    expect(entries[1]).toMatchObject({ formula: '8*p0_s', dependent: true })
  })

  it('quality_assembler: the recipe and its ingredients follow a filled recipe parameter', () => {
    const base = byName('quality_assembler.txt')
    const result = resolveVariant(base, {
      values: [setValue(base, 0, { name: 'iron-gear-wheel' })]
    })
    const entries = result.blueprint['parameters'] as JsonObject[]
    expect(entries.slice(1, 7).every((e) => e['ingredient-of'] === 'iron-gear-wheel')).toBe(true)
    const recipes = (result.blueprint['entities'] as JsonObject[])
      .map((e) => e['recipe'])
      .filter((r) => r !== undefined)
    expect(recipes).toContain('iron-gear-wheel')
    expect(result.warnings.map((w) => w.kind)).toContain('ingredient-of')
  })
})

/** The entity numbers a blueprint's wires, schedules and stock connections name. */
function references(blueprint: JsonObject): number[] {
  const wires = ((blueprint['wires'] as number[][] | undefined) ?? []).flatMap((w) => [
    w[0]!,
    w[2]!
  ])
  const schedules = ((blueprint['schedules'] as JsonObject[] | undefined) ?? []).flatMap(
    (s) => (s['locomotives'] as number[] | undefined) ?? []
  )
  const stock = ((blueprint['stock_connections'] as JsonObject[] | undefined) ?? []).flatMap((c) =>
    ['stock', 'front', 'back'].flatMap((k) => (typeof c[k] === 'number' ? [c[k]] : []))
  )
  return [...wires, ...schedules, ...stock]
}

describe('excluded entities over the corpus (10 § Excluded entities)', () => {
  it.each(blueprints.filter((b) => ((b.blueprint['entities'] as unknown[]) ?? []).length > 1))(
    '$name: the first entity left out, the rest numbered with no reference to it',
    ({ blueprint }) => {
      const variant = { ...emptyVariant('x'), excluded: excludeKeys(blueprint, {}, [0]) }
      const result = resolveVariant(blueprint, variant)
      const entities = result.blueprint['entities'] as JsonObject[]
      const count = (blueprint['entities'] as unknown[]).length
      expect(entities).toHaveLength(count - 1)
      expect(entities.map((e) => e['entity_number'])).toEqual(entities.map((_, i) => i + 1))
      expect(references(result.blueprint).every((n) => n >= 1 && n <= entities.length)).toBe(true)
      expect(result.baseIndexes).toEqual(entities.map((_, i) => i + 1))
      expect(decode(encode({ blueprint: result.blueprint }))).toEqual({
        blueprint: result.blueprint
      })
    }
  )
})
