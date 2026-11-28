import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import { productionDb } from '../analysis/test-production-db'
import type { BlueprintEntity, InsertPlan } from '../model'
import { dbPrototypeLookup, fallbackPrototypeLookup } from '../prototypes'
import {
  emptyHistory,
  execute,
  replaceEntity,
  setEntityProperty,
  setModules,
  setQuality,
  setRecipe,
  undo,
  withFilter,
  withModules,
  modulesBySlot,
  type Command,
  type ExecuteResult
} from '.'

const db = productionDb
const lookup = dbPrototypeLookup(db)

type Entity = Partial<BlueprintEntity> & Pick<BlueprintEntity, 'name' | 'position'>

function blueprint(entities: Entity[]): BlueprintEnvelope {
  return {
    blueprint: {
      item: 'blueprint',
      entities: entities.map((e, i) => ({ entity_number: i + 1, ...e })) as JsonObject[],
      version: 562954250027018
    }
  }
}

const entitiesOf = (envelope: BlueprintEnvelope): JsonObject[] =>
  (envelope['blueprint'] as JsonObject)['entities'] as JsonObject[]

function run<A>(envelope: BlueprintEnvelope, command: Command<A>, args: A): ExecuteResult {
  return execute(envelope, emptyHistory(), command, args, { activePath: [], now: 0 })
}

function ok(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(`unexpected rejection: ${result.message}`)
  return result
}

/** Runs the command, then checks that undo restores the exact original encoding. */
function runAndUndo<A>(
  envelope: BlueprintEnvelope,
  command: Command<A>,
  args: A
): Extract<ExecuteResult, { ok: true }> {
  const result = ok(run(envelope, command, args))
  expect(encode(undo(result.envelope, result.history)!.envelope)).toBe(encode(envelope))
  return result
}

const assembler = (extra: Partial<BlueprintEntity> = {}): Entity => ({
  name: 'assembling-machine-3',
  position: { x: 1.5, y: 1.5 },
  ...extra
})

describe('setEntityProperty', () => {
  it('sets, replaces and removes a key, keeping its position', () => {
    const doc = blueprint([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 }, bar: 4, x: 1 }])
    const set = runAndUndo(doc, setEntityProperty, {
      path: [],
      indexes: [0],
      lookup,
      key: 'bar',
      value: 10
    })
    expect(Object.keys(entitiesOf(set.envelope)[0]!)).toEqual([
      'entity_number',
      'name',
      'position',
      'bar',
      'x'
    ])
    expect(entitiesOf(set.envelope)[0]!['bar']).toBe(10)
    const removed = runAndUndo(doc, setEntityProperty, {
      path: [],
      indexes: [0],
      lookup,
      key: 'bar',
      value: undefined
    })
    expect(entitiesOf(removed.envelope)[0]).not.toHaveProperty('bar')
  })

  it('applies to every selected entity, with separate copies', () => {
    const doc = blueprint([
      { name: 'splitter', position: { x: 0, y: 0.5 } },
      { name: 'splitter', position: { x: 3, y: 0.5 } }
    ])
    const filter = { name: 'iron-plate', quality: 'normal', comparator: '=' }
    const result = runAndUndo(doc, setEntityProperty, {
      path: [],
      indexes: [0, 1],
      lookup,
      key: 'filter',
      value: filter
    })
    const [a, b] = entitiesOf(result.envelope)
    expect(a!['filter']).toEqual(filter)
    expect(a!['filter']).not.toBe(b!['filter'])
  })

  it('adds no step when nothing changes', () => {
    const doc = blueprint([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 }, bar: 4 }])
    const result = ok(
      run(doc, setEntityProperty, { path: [], indexes: [0], lookup, key: 'bar', value: 4 })
    )
    expect(result.changed).toBe(false)
  })

  it('merges typing into the same field into one step', () => {
    const doc = blueprint([{ name: 'train-stop', position: { x: 1, y: 1 } }])
    const args = { path: [], indexes: [0], lookup, key: 'station' }
    const first = ok(run(doc, setEntityProperty, { ...args, value: 'A' }))
    const second = execute(
      first.envelope,
      first.history,
      setEntityProperty,
      { ...args, value: 'AB' },
      { activePath: [], now: 500 }
    )
    expect(ok(second).history.undo).toHaveLength(1)
  })

  it('rejects keys other commands own and missing entities', () => {
    const doc = blueprint([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])
    const owned = run(doc, setEntityProperty, {
      path: [],
      indexes: [0],
      lookup,
      key: 'position',
      value: { x: 5, y: 5 }
    })
    expect(owned).toMatchObject({ ok: false, message: expect.stringContaining('position') })
    const missing = run(doc, setEntityProperty, {
      path: [],
      indexes: [3],
      lookup,
      key: 'bar',
      value: 1
    })
    expect(missing.ok).toBe(false)
  })
})

describe('setQuality', () => {
  it('sets a quality and removes the key for normal', () => {
    const doc = blueprint([assembler()])
    const rare = runAndUndo(doc, setQuality, {
      path: [],
      indexes: [0],
      lookup,
      quality: 'legendary',
      db
    })
    expect(entitiesOf(rare.envelope)[0]!['quality']).toBe('legendary')
    expect(rare.warnings).toEqual([])
    const normal = ok(
      run(rare.envelope, setQuality, { path: [], indexes: [0], lookup, quality: 'normal', db })
    )
    expect(entitiesOf(normal.envelope)[0]).not.toHaveProperty('quality')
  })

  it('warns about a quality the game data lacks', () => {
    const result = ok(
      run(blueprint([assembler()]), setQuality, {
        path: [],
        indexes: [0],
        lookup,
        quality: 'mythic',
        db
      })
    )
    expect(result.warnings).toEqual(['mythic is not a quality in the loaded game data.'])
  })
})

describe('setRecipe', () => {
  it('sets the recipe with normal quality, as the game writes it', () => {
    const result = runAndUndo(blueprint([assembler()]), setRecipe, {
      path: [],
      indexes: [0],
      lookup,
      recipe: 'iron-gear-wheel',
      db
    })
    const e = entitiesOf(result.envelope)[0]!
    expect(e['recipe']).toBe('iron-gear-wheel')
    expect(e['recipe_quality']).toBe('normal')
    expect(result.warnings).toEqual([])
  })

  it('keeps the recipe quality unless given, and clears both keys', () => {
    const doc = blueprint([assembler({ recipe: 'copper-cable', recipe_quality: 'uncommon' })])
    const kept = runAndUndo(doc, setRecipe, {
      path: [],
      indexes: [0],
      lookup,
      recipe: 'iron-gear-wheel',
      db
    })
    expect(entitiesOf(kept.envelope)[0]!['recipe_quality']).toBe('uncommon')
    const quality = runAndUndo(doc, setRecipe, {
      path: [],
      indexes: [0],
      lookup,
      recipe: 'copper-cable',
      quality: 'legendary',
      db
    })
    expect(entitiesOf(quality.envelope)[0]!['recipe_quality']).toBe('legendary')
    const cleared = runAndUndo(doc, setRecipe, {
      path: [],
      indexes: [0],
      lookup,
      recipe: undefined,
      db
    })
    const e = entitiesOf(cleared.envelope)[0]!
    expect(e).not.toHaveProperty('recipe')
    expect(e).not.toHaveProperty('recipe_quality')
  })

  it('warns about a recipe the machine cannot craft, but applies it', () => {
    const result = ok(
      run(blueprint([assembler()]), setRecipe, {
        path: [],
        indexes: [0],
        lookup,
        recipe: 'iron-plate',
        db
      })
    )
    expect(entitiesOf(result.envelope)[0]!['recipe']).toBe('iron-plate')
    expect(result.warnings).toEqual(['assembling-machine-3 cannot craft iron-plate.'])
  })

  it('rejects machines without a settable recipe', () => {
    const doc = blueprint([
      { name: 'electric-mining-drill', position: { x: 1.5, y: 1.5 } },
      { name: 'rocket-silo', position: { x: 10.5, y: 10.5 } }
    ])
    const args = { path: [], lookup, recipe: 'iron-gear-wheel', db }
    expect(run(doc, setRecipe, { ...args, indexes: [0] })).toMatchObject({
      ok: false,
      message: 'electric-mining-drill has no recipe.'
    })
    expect(run(doc, setRecipe, { ...args, indexes: [1] })).toMatchObject({
      ok: false,
      message: 'rocket-silo always crafts rocket-part.'
    })
  })

  it('works without game data, for unknown and fallback prototypes', () => {
    const doc = blueprint([assembler(), { name: 'modded-machine', position: { x: 9, y: 9 } }])
    const result = ok(
      run(doc, setRecipe, {
        path: [],
        indexes: [0, 1],
        lookup: fallbackPrototypeLookup,
        recipe: 'iron-gear-wheel',
        db: null
      })
    )
    expect(entitiesOf(result.envelope).map((e) => e['recipe'])).toEqual([
      'iron-gear-wheel',
      'iron-gear-wheel'
    ])
  })
})

describe('setModules', () => {
  const speed = { name: 'speed-module' }
  const prod = { name: 'productivity-module', quality: 'legendary' }

  it('writes one insert plan per module and quality, by slot', () => {
    const result = runAndUndo(blueprint([assembler()]), setModules, {
      path: [],
      indexes: [0],
      lookup,
      modules: [speed, prod, null, speed],
      db
    })
    expect(entitiesOf(result.envelope)[0]!['items']).toEqual([
      {
        id: { name: 'speed-module' },
        items: {
          in_inventory: [
            { inventory: 4, stack: 0 },
            { inventory: 4, stack: 3 }
          ]
        }
      },
      {
        id: { name: 'productivity-module', quality: 'legendary' },
        items: { in_inventory: [{ inventory: 4, stack: 1 }] }
      }
    ])
    expect(result.warnings).toEqual([])
  })

  it('uses the module inventory of the entity type', () => {
    const doc = blueprint([{ name: 'beacon', position: { x: 1.5, y: 1.5 } }])
    const result = ok(
      run(doc, setModules, { path: [], indexes: [0], lookup, modules: [speed], db })
    )
    const items = entitiesOf(result.envelope)[0]!['items'] as unknown as InsertPlan[]
    expect(items[0]!.items.in_inventory).toEqual([{ inventory: 1, stack: 0 }])
  })

  it('removes the key when every slot is emptied', () => {
    const doc = blueprint([
      assembler({
        items: [
          { id: { name: 'speed-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }
        ]
      })
    ])
    const result = runAndUndo(doc, setModules, {
      path: [],
      indexes: [0],
      lookup,
      modules: [null, null],
      db
    })
    expect(entitiesOf(result.envelope)[0]).not.toHaveProperty('items')
  })

  it('warns about too many modules and disallowed effects', () => {
    const doc = blueprint([{ name: 'beacon', position: { x: 1.5, y: 1.5 } }])
    const result = ok(
      run(doc, setModules, { path: [], indexes: [0], lookup, modules: [prod, prod, prod], db })
    )
    expect(result.warnings).toEqual([
      'beacon has 2 module slots, not 3.',
      'beacon does not allow productivity (productivity-module).'
    ])
  })

  it('warns when the recipe forbids an effect', () => {
    const doc = blueprint([assembler({ recipe: 'casting-pipe' })])
    const result = ok(run(doc, setModules, { path: [], indexes: [0], lookup, modules: [prod], db }))
    expect(result.warnings).toEqual([
      'casting-pipe does not allow productivity (productivity-module).'
    ])
  })

  it('rejects entities without module slots and 1.1 item maps', () => {
    const chest = blueprint([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])
    expect(
      run(chest, setModules, { path: [], indexes: [0], lookup, modules: [speed], db })
    ).toMatchObject({ ok: false, message: 'iron-chest has no module slots.' })
    const legacy = blueprint([assembler({ items: { 'speed-module': 2 } })])
    expect(
      run(legacy, setModules, { path: [], indexes: [0], lookup, modules: [speed], db }).ok
    ).toBe(false)
  })
})

describe('withModules', () => {
  const fuel: InsertPlan = {
    id: { name: 'coal' },
    items: { in_inventory: [{ inventory: 1, stack: 0 }] }
  }
  const mixed: InsertPlan = {
    id: { name: 'speed-module' },
    items: {
      in_inventory: [
        { inventory: 4, stack: 0 },
        { inventory: 7, stack: 0 }
      ]
    }
  }

  it('keeps other inventories and puts the module plans where the first one was', () => {
    const out = withModules([fuel, mixed, fuel], 4, [{ name: 'efficiency-module' }])
    expect(out).toEqual([
      fuel,
      { id: { name: 'efficiency-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
      { id: { name: 'speed-module' }, items: { in_inventory: [{ inventory: 7, stack: 0 }] } },
      fuel
    ])
  })

  it('appends when no plan held modules, and keeps a grid count', () => {
    const grid: InsertPlan = {
      id: { name: 'speed-module' },
      items: { in_inventory: [{ inventory: 4, stack: 0 }], grid_count: 1 }
    }
    expect(withModules([fuel], 4, [{ name: 'speed-module' }])).toHaveLength(2)
    expect(withModules([grid], 4, [])).toEqual([
      { id: { name: 'speed-module' }, items: { grid_count: 1 } }
    ])
  })
})

describe('replaceEntity', () => {
  const doc = blueprint([
    { name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
    { name: 'iron-chest', position: { x: 1.5, y: 0.5 } }
  ])

  it('replaces the entity, keeping unknown keys', () => {
    const entity = { entity_number: 2, name: 'steel-chest', position: { x: 1.5, y: 0.5 }, z: [1] }
    const result = runAndUndo(doc, replaceEntity, { path: [], index: 1, entity })
    expect(entitiesOf(result.envelope)[1]).toEqual(entity)
  })

  it('rejects JSON that is not a valid entity', () => {
    expect(run(doc, replaceEntity, { path: [], index: 0, entity: [1] })).toMatchObject({
      ok: false,
      message: 'An entity must be a JSON object.'
    })
    const bad = run(doc, replaceEntity, {
      path: [],
      index: 0,
      entity: { entity_number: 1, name: 'iron-chest', position: { x: 'a', y: 0 } }
    })
    expect(bad).toMatchObject({ ok: false, message: expect.stringContaining('position.x') })
  })

  it('rejects a changed entity number', () => {
    const result = run(doc, replaceEntity, {
      path: [],
      index: 0,
      entity: { entity_number: 9, name: 'iron-chest', position: { x: 0.5, y: 0.5 } }
    })
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('entity number') })
  })
})

describe('withFilter', () => {
  it('sets, replaces and clears slots, sorted by index', () => {
    const one = withFilter(undefined, 3, { name: 'iron-plate' })
    expect(one).toEqual([{ index: 3, name: 'iron-plate', quality: 'normal', comparator: '=' }])
    const two = withFilter(one, 1, { name: 'coal', quality: 'rare' })
    expect(two?.map((f) => f.index)).toEqual([1, 3])
    const kept = withFilter([{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }], 1, {
      name: 'stone'
    })
    expect(kept).toEqual([{ index: 1, name: 'stone', quality: 'rare', comparator: '>=' }])
    expect(withFilter(two, 1, null)).toEqual(one)
    expect(withFilter(one, 3, null)).toBeUndefined()
  })
})

describe('modulesBySlot', () => {
  it('reads the module inventory by stack, ignoring other inventories and extra stacks', () => {
    const items: InsertPlan[] = [
      { id: { name: 'coal' }, items: { in_inventory: [{ inventory: 1, stack: 0 }] } },
      {
        id: { name: 'speed-module', quality: 'rare' },
        items: {
          in_inventory: [
            { inventory: 4, stack: 2 },
            { inventory: 4, stack: 9 }
          ]
        }
      }
    ]
    expect(modulesBySlot(items, 4, 3)).toEqual([
      null,
      null,
      { name: 'speed-module', quality: 'rare' }
    ])
    expect(modulesBySlot(undefined, 4, 2)).toEqual([null, null])
  })
})
