import { describe, expect, it } from 'vitest'
import { decode, encode, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { emptyHistory, execute, placeInstance, prepareExport, syncInstances } from '@core/edit'
import type { DocumentLinks, History } from '@core/edit'
import { fallbackPrototypeLookup, type PrototypeDb } from '@core/prototypes'
import { inOrder, materialise, mergeEntries, workOut } from '@core/subbp'
import {
  emptyVariant,
  keyOf,
  parametersOf,
  readVariantDef,
  RELATION_KINDS,
  rekeyVariant,
  resolveVariant,
  variantRows,
  variantTargets,
  type ParameterChanges,
  type ParameterValue,
  type Relation,
  type VariantRelation,
  type VariantSignal
} from '@core/variants'
import { loadCorpus } from './corpus'

/**
 * "Ingredient of", "Product of" and their item and fluid kinds (docs/spec/10
 * § Dependencies, 11 § Own parameters), on the corpus assembler: a recipe
 * (parameter-0) and its six ingredients (parameter-1 … parameter-6).
 */

const BASE_ID = '0b6c3c2e-1a7b-4c1e-9a55-0d3d5c1b2a10'
const item = (name: string): object => ({ type: 'item', name, amount: 1 })
const fluid = (name: string): object => ({ type: 'fluid', name, amount: 10 })
const db = {
  items: {
    'electronic-circuit': { stackSize: 200 },
    'copper-cable': { stackSize: 200 },
    'iron-plate': { stackSize: 100 },
    'plastic-bar': { stackSize: 100 }
  },
  fluids: ['petroleum-gas'],
  virtualSignals: [],
  qualities: { normal: { level: 0 }, rare: { level: 2 } },
  recipes: {
    'electronic-circuit': {
      ingredients: [item('iron-plate'), item('copper-cable')],
      results: [item('electronic-circuit')]
    },
    'copper-cable': { ingredients: [item('copper-plate')], results: [item('copper-cable')] },
    'plastic-bar': {
      ingredients: [fluid('petroleum-gas'), item('coal')],
      results: [item('plastic-bar')]
    }
  },
  entities: {}
} as unknown as PrototypeDb

function assembler(): JsonObject {
  const file = loadCorpus().find((f) => f.name === 'quality_assembler.txt')!
  return (decode(file.text) as { blueprint: JsonObject }).blueprint
}
const entries = (b: JsonObject): JsonObject[] => (b['parameters'] ?? []) as JsonObject[]

function keyAt(base: JsonObject, index: number): ParameterValue['key'] {
  const all = variantTargets(base)
  return keyOf(
    all.find((p) => p.index === index)!,
    all
  )
}
const fill = (base: JsonObject, index: number, value: VariantSignal): ParameterValue => ({
  key: keyAt(base, index),
  type: 'id',
  value
})
const relate = (base: JsonObject, index: number, relation: Relation | null): VariantRelation => ({
  key: keyAt(base, index),
  type: 'id',
  relation
})
const recipe = (name: string): VariantSignal => ({ type: 'recipe', name })
/** `['parameter-1', 'ingredient of parameter-0']` for every id entry. */
const relations = (b: JsonObject): unknown[] =>
  parametersOf(b)
    .filter((p) => p.type === 'id')
    .map((p) => [p.id, p.relation?.kind, p.relation?.of])

describe('dependencies in a variant (10 § Dependencies)', () => {
  it.each(RELATION_KINDS)('%s survives export, and follows a rename and a fill', (kind) => {
    const base = assembler()
    const entry = entries(base)[1]!
    delete entry['ingredient-of']
    entry[kind] = 'parameter-0'
    const envelope: BlueprintEnvelope = { blueprint: base }
    expect(decode(encode(prepareExport(envelope)))).toEqual(envelope)

    const renamed = resolveVariant(base, { values: [fill(base, 0, { name: 'parameter-7' })] })
    expect(entries(renamed.blueprint)[1]![kind]).toBe('parameter-7')
    const filled = resolveVariant(base, { values: [fill(base, 0, recipe('electronic-circuit'))] })
    expect(entries(filled.blueprint)[1]![kind]).toBe('electronic-circuit')
  })

  it('sets another kind, another target or none, and changes nothing else', () => {
    const base = assembler()
    const own = [
      relate(base, 1, { kind: 'item-ingredient-of', of: 'parameter-0' }),
      relate(base, 2, null),
      relate(base, 3, { kind: 'ingredient-of', of: 'parameter-1' }),
      relate(base, 0, null)
    ]
    const { blueprint, warnings } = resolveVariant(base, { values: [], relations: own })
    expect(warnings).toEqual([])
    const expected = assembler()
    const list = entries(expected)
    delete list[1]!['ingredient-of']
    list[1]!['item-ingredient-of'] = 'parameter-0'
    delete list[2]!['ingredient-of']
    list[3]!['ingredient-of'] = 'parameter-1'
    expect(blueprint).toEqual(expected)
    // Written where the game writes it.
    expect(Object.keys(entries(blueprint)[1]!)).toEqual([
      'type',
      'id',
      'quality-condition',
      'item-ingredient-of'
    ])
  })

  it('follows a placeholder the variant renames', () => {
    const base = assembler()
    const { blueprint } = resolveVariant(base, {
      values: [fill(base, 0, { name: 'parameter-9' })],
      relations: [relate(base, 1, { kind: 'product-of', of: 'parameter-0' })]
    })
    expect(relations(blueprint)[1]).toEqual(['parameter-1', 'product-of', 'parameter-9'])
  })

  it('warns about a dependency on what is not above it', () => {
    const base = assembler()
    const { warnings } = resolveVariant(base, {
      values: [],
      relations: [relate(base, 1, { kind: 'ingredient-of', of: 'parameter-5' })]
    })
    expect(warnings).toEqual([
      {
        kind: 'relation',
        message:
          'parameter-1 is set to ingredient of parameter-5, which is no parameter above it, so the game cannot work it out.'
      }
    ])
  })

  it('names the kind when it warns about a filled-in recipe', () => {
    const base = assembler()
    const values = [fill(base, 0, recipe('electronic-circuit'))]
    const text = (own: VariantRelation[]): string[] =>
      resolveVariant(base, { values, relations: own }).warnings.map((w) => w.message)
    const others = [3, 4, 5, 6].map((i) => relate(base, i, null))
    expect(text([...others])[0]).toContain('parameter-1, parameter-2 are ingredients of Recipe')
    const product = relate(base, 1, { kind: 'fluid-product-of', of: 'parameter-0' })
    expect(text([...others, product])[0]).toContain('parameter-1, parameter-2 depend on Recipe')
    expect(text([...others, product, relate(base, 2, null)])[0]).toContain(
      'parameter-1 is a product of Recipe'
    )
  })

  it('tells two parameters filled in with the same recipe apart', () => {
    const base = assembler()
    entries(base).splice(1, 0, { type: 'id', id: 'parameter-8', name: 'Other' })
    const same = recipe('electronic-circuit')
    const { warnings } = resolveVariant(base, {
      values: [fill(base, 0, same), fill(base, 1, same)],
      relations: [relate(base, 7, { kind: 'ingredient-of', of: 'parameter-8' })]
    })
    const texts = warnings.filter((w) => w.kind === 'ingredient-of').map((w) => w.message)
    expect(texts).toEqual([
      expect.stringContaining('parameter-4, parameter-5 are ingredients of Recipe,'),
      expect.stringContaining('parameter-6 is an ingredient of Other,')
    ])
  })

  it('keeps one whose parameter is gone as an orphan, and refreshes the others', () => {
    const base = assembler()
    const own = relate(base, 6, { kind: 'product-of', of: 'parameter-0' })
    const other = relate(base, 1, null)
    const changed = assembler()
    entries(changed).splice(6, 1)
    const { relationOrphans, rows } = variantRows(changed, { values: [], relations: [own, other] })
    expect(relationOrphans).toEqual([
      { at: 0, title: 'parameter-6', detail: 'product of parameter-0' }
    ])
    expect(rows[1]).toMatchObject({ relationAt: 1, relation: null })
    const resolved = resolveVariant(changed, { values: [], relations: [own, other] })
    expect(resolved.relationOrphans).toEqual([own])
    expect(resolved.warnings.map((w) => w.message)).toEqual([
      'No longer in the base: parameter-6 (product of parameter-0).'
    ])
    const def = { ...emptyVariant(BASE_ID), relations: [own, other] }
    const saved = rekeyVariant({ blueprint: changed }, def)
    expect(saved.relations).toEqual([own, { ...other, key: keyAt(changed, 1) }])
    expect(readVariantDef(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
  })
})

describe('entries in a sub-blueprint parent (11 § Parameters)', () => {
  const made = (changes?: ParameterChanges): ReturnType<typeof materialise> =>
    materialise({
      title: 'Maker',
      blueprint: assembler(),
      ...(changes ? { variant: changes } : {})
    })

  it('brings the filled-in recipe along that the ingredients depend on', () => {
    const { parameters } = made({
      values: [fill(assembler(), 0, recipe('electronic-circuit'))]
    })
    expect(parameters[0]).toMatchObject({ id: 'electronic-circuit', parameter: false })
    expect(parameters[1]).toMatchObject({ 'ingredient-of': 'electronic-circuit' })
    // Without anything that depends on it, its value is in the entities only.
    const alone = made({
      values: [fill(assembler(), 0, recipe('electronic-circuit'))],
      relations: [1, 2, 3, 4, 5, 6].map((i) => relate(assembler(), i, null))
    })
    expect(alone.parameters[0]).toMatchObject({ id: 'parameter-1' })
  })

  it('says so when the parent’s placeholder depends on something else', () => {
    const own = { type: 'id', id: 'parameter-1', name: 'Fuel' }
    const { list, warnings } = mergeEntries(
      [own],
      [{ title: 'Maker', entries: made().parameters }],
      new Set(),
      new Set()
    )
    expect(list[0]).toEqual(own)
    expect(warnings).toEqual([
      "Maker: parameter-1 is ingredient of parameter-0, but independent in the parent; the parent's is kept. Another placeholder keeps them apart.",
      "Maker: parameter-2, parameter-3, parameter-4, parameter-5 and parameter-6 are ingredient of parameter-0, but not in the same place in the parent's list, so the game fills in another one than in the source."
    ])
  })

  it('says so when other entries change which ingredient one gets', () => {
    const own = { type: 'id', id: 'parameter-9', 'ingredient-of': 'parameter-0' }
    const list = [{ type: 'id', id: 'parameter-0' }, own]
    const entry = { type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' }
    const merged = mergeEntries(list, [{ title: 'Maker', entries: [entry] }], new Set(), new Set())
    expect(merged.list).toEqual([...list, entry])
    expect(merged.warnings).toEqual([
      "Maker: parameter-1 is ingredient of parameter-0, but not in the same place in the parent's list, so the game fills in another one than in the source."
    ])
  })

  it('puts an entry below what it depends on', () => {
    const recipeEntry = { type: 'id', id: 'parameter-0' }
    const part = { type: 'id', id: 'parameter-1', 'item-product-of': 'parameter-0' }
    const size = { type: 'number', number: '5', formula: '2*p1_s', dependent: true }
    const other = { type: 'number', number: '7' }
    expect(inOrder([other, size, part, recipeEntry])).toEqual([other, recipeEntry, part, size])
    // Entries that read each other cannot be in order; none is lost.
    const loop = [
      { type: 'id', id: 'parameter-0', 'ingredient-of': 'parameter-1' },
      { type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' }
    ]
    // They keep their places, so ordering again changes nothing.
    expect(inOrder(loop)).toEqual(loop)
    const reader = { type: 'number', number: '5', formula: '2*p1_s', dependent: true }
    const once = inOrder([reader, ...loop])
    expect(once).toEqual([loop[1], reader, loop[0]])
    expect(inOrder(once)).toEqual(once)
  })

  it('keeps the ingredients in order when a formula above them reads the second', () => {
    const size = { type: 'number', number: '5', formula: 'p1_s', dependent: true }
    const recipeEntry = { type: 'id', id: 'parameter-0' }
    const first = { type: 'id', id: 'parameter-2', 'ingredient-of': 'parameter-0' }
    const second = { type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' }
    const merged = mergeEntries(
      [size],
      [{ title: 'Maker', entries: [recipeEntry, first, second, size] }],
      new Set(),
      new Set()
    )
    expect(merged.list).toEqual([recipeEntry, first, second, size])
    expect(merged.warnings).toEqual([])
  })

  it('leaves every corpus list as the game wrote it', () => {
    for (const { text } of loadCorpus()) {
      const envelope = decode(text)
      if (!('blueprint' in envelope)) continue
      const list = envelope.blueprint['parameters']
      if (Array.isArray(list)) expect(inOrder(list)).toEqual(list)
    }
  })
})

interface Doc {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
  warnings: string[]
}

const source = {
  title: 'Maker',
  materialised: materialise({ title: 'Maker', blueprint: assembler() })
}

/** A parent with `count` assemblers. */
function parent(count: number): Doc {
  let doc: Doc = {
    envelope: { blueprint: { item: 'blueprint', version: 562954250027018 } },
    links: {},
    history: emptyHistory(),
    warnings: []
  }
  for (let i = 0; i < count; i++) {
    const result = execute(
      doc.envelope,
      doc.history,
      placeInstance,
      {
        id: `m${i}`,
        source: 'src',
        ...source,
        placement: { turns: 0, mirror: false, offset: { x: i * 40, y: 0 } },
        lookup: fallbackPrototypeLookup
      },
      { links: doc.links }
    )
    if (!result.ok) throw new Error(result.message)
    doc = result
  }
  return doc
}

function own(doc: Doc, n: number, overrides: ParameterChanges | null, data = true): Doc {
  const result = execute(
    doc.envelope,
    doc.history,
    syncInstances,
    {
      updates: [{ id: `m${n}`, source: 'src', overrides }],
      sources: { src: source },
      lookup: fallbackPrototypeLookup,
      db: data ? db : null
    },
    { links: doc.links }
  )
  if (!result.ok) throw new Error(result.message)
  return result
}
const parentOf = (doc: Doc): JsonObject => (doc.envelope as { blueprint: JsonObject }).blueprint
/** Instance `n`'s entities as JSON. */
function members(doc: Doc, n: number): string {
  const ids = new Set(doc.links.instances![n]!.members.map((m) => m.entity))
  const entities = parentOf(doc)['entities'] as JsonObject[]
  return JSON.stringify(entities.filter((e) => ids.has(e['entity_number'] as number)))
}

describe('a recipe filled in for one instance (11 § Own parameters)', () => {
  const base = assembler()
  const circuit: ParameterChanges = { values: [fill(base, 0, recipe('electronic-circuit'))] }

  it('fills its ingredients in, and leaves the other instances’ parameters alone', () => {
    const before = parent(2)
    const doc = own(before, 1, circuit)
    expect(members(doc, 1)).toContain('"iron-plate"')
    expect(members(doc, 1)).toContain('"copper-cable"')
    expect(members(doc, 1)).not.toMatch(/"parameter-[012]"/)
    expect(members(doc, 0)).toBe(members(before, 0))
    // The other one's ingredients still depend on its recipe.
    expect(relations(parentOf(doc)).slice(0, 7)).toEqual(relations(base))
  })

  it('says which ones the recipe has no ingredient for, and keeps those as parameters', () => {
    const doc = own(parent(1), 0, circuit)
    expect(doc.warnings).toContain(
      'Maker: parameter-3, parameter-4, parameter-5 and parameter-6 stay parameters; electronic-circuit has no other ingredient.'
    )
    expect(relations(parentOf(doc))).toEqual([
      ...[3, 4, 5, 6].map((n) => [`parameter-${n}`, undefined, undefined])
    ])
  })

  it('keeps them all without game data, and works them out on the next update with it', () => {
    const without = own(parent(1), 0, circuit, false)
    expect(members(without, 0)).toContain('"parameter-1"')
    expect(without.warnings).toContainEqual(expect.stringContaining('load game data and update it'))
    expect(members(own(without, 0, circuit), 0)).not.toContain('"parameter-1"')
  })

  it('says so when an ingredient filled in by hand moves the ones after it', () => {
    const doc = own(parent(1), 0, { values: [fill(base, 1, { name: 'iron-plate' })] })
    expect(doc.warnings).toEqual([
      expect.stringContaining('parameter-2, parameter-3, parameter-4, parameter-5 and parameter-6')
    ])
  })

  it('goes back to the source when the changes are dropped', () => {
    const before = parent(1)
    const back = own(own(before, 0, circuit), 0, null)
    expect(members(back, 0)).toBe(members(before, 0))
    // In the source's order, which decides the ingredient each one gets.
    expect(relations(parentOf(back))).toEqual(relations(base))
    expect(back.warnings).toEqual([])
  })

  it('reads item and fluid kinds, chains, formulas and qualities', () => {
    const source = assembler()
    entries(source).push({ type: 'number', number: '77', formula: 'p2_s', dependent: true })
    const changes: ParameterChanges = {
      values: [
        fill(source, 0, recipe('plastic-bar')),
        fill(source, 1, { name: 'parameter-1', quality: 'rare' })
      ],
      relations: [
        relate(source, 1, { kind: 'item-ingredient-of', of: 'parameter-0' }),
        relate(source, 2, { kind: 'item-product-of', of: 'parameter-0' }),
        relate(source, 3, { kind: 'fluid-ingredient-of', of: 'parameter-0' }),
        relate(source, 4, null)
      ]
    }
    const { ids, values } = workOut(source, changes, db)
    expect([...ids]).toEqual([
      [1, { name: 'coal', quality: 'rare' }],
      [2, { name: 'plastic-bar' }],
      [3, { type: 'fluid', name: 'petroleum-gas' }],
      [5, { type: 'fluid', name: 'petroleum-gas' }],
      [6, { name: 'coal' }]
    ])
    expect(values.get(entries(source).length - 1)).toBe(100)
    // An ingredient's own ingredient.
    const chained = workOut(
      source,
      {
        values: [fill(source, 0, recipe('electronic-circuit'))],
        relations: [relate(source, 3, { kind: 'ingredient-of', of: 'parameter-2' })]
      },
      db
    )
    expect(chained.ids.get(3)).toEqual({ name: 'copper-plate' })
  })

  it('works one out that the source has above its recipe', () => {
    const source = assembler()
    const list = entries(source)
    list.push(list.shift()!)
    const recipeAt = list.length - 1
    const values = [fill(source, recipeAt, recipe('electronic-circuit'))]
    expect([...workOut(source, { values }, db).ids]).toEqual([
      [0, { name: 'iron-plate' }],
      [1, { name: 'copper-cable' }]
    ])
    // Parameters that depend on each other stay as they are.
    const relations = [relate(source, recipeAt, { kind: 'product-of', of: 'parameter-1' })]
    expect(workOut(source, { values: [], relations }, db).ids.size).toBe(0)
  })
})
