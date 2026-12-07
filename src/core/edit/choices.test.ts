import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import {
  deconstructionChoices,
  itemChoices,
  moduleChoices,
  parameterValueChoices,
  parameterValueKey,
  parameterValueOfKey,
  qualityChoices,
  recipeChoices,
  signalChoices,
  signalKey,
  signalOfKey,
  tileChoices,
  upgradeSourceChoices,
  upgradeTargetChoices
} from './choices'

const item = (name: string): Record<string, unknown> => ({ type: 'item', name, amount: 1 })

const box = [
  [-1.4, -1.4],
  [1.4, 1.4]
]

const db = buildPrototypeDb(
  {
    'assembling-machine': {
      assembler: {
        name: 'assembler',
        collision_box: box,
        crafting_categories: ['crafting'],
        module_slots: 2,
        allowed_effects: ['speed', 'consumption', 'productivity', 'pollution']
      },
      silo: {
        name: 'silo',
        collision_box: box,
        crafting_categories: ['crafting'],
        fixed_recipe: 'gear'
      }
    },
    'item-group': {
      intermediate: { name: 'intermediate', order: 'c' },
      logistics: { name: 'logistics', order: 'a' },
      signals: { name: 'signals', order: 'z' }
    },
    'item-subgroup': {
      plates: { name: 'plates', group: 'intermediate', order: 'a' },
      parts: { name: 'parts', group: 'intermediate', order: 'b' },
      belts: { name: 'belts', group: 'logistics', order: 'a' },
      modules: { name: 'modules', group: 'intermediate', order: 'z' },
      special: { name: 'special', group: 'signals', order: 'a' },
      letters: { name: 'letters', group: 'signals', order: 'b' }
    },
    fluid: {
      water: { name: 'water', subgroup: 'plates', order: 'b' },
      'fluid-unknown': { name: 'fluid-unknown', hidden: true }
    },
    'virtual-signal': {
      'signal-B': { name: 'signal-B', subgroup: 'letters', order: 'b' },
      'signal-A': { name: 'signal-A', subgroup: 'letters', order: 'a' },
      'signal-each': { name: 'signal-each', subgroup: 'special', order: 'a' }
    },
    item: {
      gear: { name: 'gear', subgroup: 'parts', order: 'a' },
      plate: { name: 'plate', subgroup: 'plates', order: 'a' },
      belt: { name: 'belt', subgroup: 'belts', order: 'a' },
      secret: { name: 'secret', subgroup: 'parts', order: 'b', hidden: true }
    },
    module: {
      'speed-module': {
        name: 'speed-module',
        subgroup: 'modules',
        order: 'a',
        category: 'speed',
        tier: 1,
        effect: { speed: 0.2, consumption: 0.5 }
      },
      'quality-module': {
        name: 'quality-module',
        subgroup: 'modules',
        order: 'b',
        category: 'quality',
        tier: 1,
        effect: { quality: 0.1, speed: -0.05 }
      },
      'productivity-module': {
        name: 'productivity-module',
        subgroup: 'modules',
        order: 'c',
        category: 'productivity',
        tier: 1,
        effect: { productivity: 0.04 }
      }
    },
    recipe: {
      gear: { name: 'gear', ingredients: [item('plate')], results: [item('gear')] },
      belt: {
        name: 'belt',
        ingredients: [item('gear')],
        results: [item('belt')],
        allow_productivity: true
      },
      plate: { name: 'plate', categories: ['smelting'], ingredients: [], results: [item('plate')] },
      'gear-recycling': {
        name: 'gear-recycling',
        ingredients: [item('gear')],
        results: [item('plate')],
        hidden: true
      },
      'parameter-0': { name: 'parameter-0', categories: ['parameters', 'crafting'], results: [] }
    },
    quality: {
      'quality-unknown': { name: 'quality-unknown', level: 0, hidden: true },
      rare: { name: 'rare', level: 2 },
      normal: { name: 'normal', level: 0 },
      uncommon: { name: 'uncommon', level: 1 }
    }
  } as never,
  { gameVersion: '2.1.25', mods: [] }
)

const names = (list: { name: string }[]): string[] => list.map((c) => c.name)

describe('recipeChoices', () => {
  it('lists visible recipes of the machine categories in menu order', () => {
    expect(names(recipeChoices(db, 'assembler'))).toEqual(['belt', 'gear'])
  })

  it('is empty for fixed-recipe machines and unknown entities', () => {
    expect(recipeChoices(db, 'silo')).toEqual([])
    expect(recipeChoices(db, 'nothing')).toEqual([])
  })
})

describe('moduleChoices', () => {
  it('lists modules the machine and recipe allow', () => {
    expect(names(moduleChoices(db, 'assembler'))).toEqual(['speed-module', 'productivity-module'])
    // gear does not allow productivity.
    expect(names(moduleChoices(db, 'assembler', 'gear'))).toEqual(['speed-module'])
    expect(moduleChoices(db, 'silo')).toEqual([])
  })
})

describe('itemChoices', () => {
  it('lists visible items by group, subgroup and order', () => {
    expect(names(itemChoices(db))).toEqual([
      'belt',
      'plate',
      'gear',
      'speed-module',
      'quality-module',
      'productivity-module'
    ])
  })
})

describe('qualityChoices', () => {
  it('lists visible qualities by level', () => {
    expect(qualityChoices(db)).toEqual([
      { name: 'normal', kind: 'quality', label: 'normal' },
      { name: 'uncommon', kind: 'quality', label: 'uncommon' },
      { name: 'rare', kind: 'quality', label: 'rare' }
    ])
  })
})

describe('signalChoices', () => {
  it('lists items, fluids and virtual signals in menu order, without hidden ones', () => {
    expect(signalChoices(db).map((c) => c.key ?? c.name)).toEqual([
      'belt',
      'plate',
      'fluid/water',
      'gear',
      'speed-module',
      'quality-module',
      'productivity-module',
      'virtual/signal-each',
      'virtual/signal-A',
      'virtual/signal-B'
    ])
  })

  it('gives fluids and virtual signals their icon kind', () => {
    const byKey = new Map(signalChoices(db).map((c) => [c.key ?? c.name, c]))
    expect(byKey.get('fluid/water')).toMatchObject({ name: 'water', kind: 'fluid' })
    expect(byKey.get('virtual/signal-A')).toMatchObject({
      name: 'signal-A',
      kind: 'virtual-signal'
    })
  })

  it('round-trips signal keys', () => {
    expect(signalKey(undefined, 'coal')).toBe('coal')
    expect(signalKey('item', 'coal')).toBe('coal')
    expect(signalKey('virtual', 'signal-A')).toBe('virtual/signal-A')
    expect(signalOfKey('virtual/signal-A')).toEqual({ type: 'virtual', name: 'signal-A' })
    expect(signalOfKey('fluid/water')).toEqual({ type: 'fluid', name: 'water' })
    expect(signalOfKey('coal')).toEqual({ type: 'item', name: 'coal' })
    expect(signalOfKey('odd/name')).toEqual({ type: 'item', name: 'odd/name' })
  })
})

describe('planner choices', () => {
  const small = [
    [-0.4, -0.4],
    [0.4, 0.4]
  ]
  const planners = buildPrototypeDb(
    {
      inserter: {
        inserter: {
          name: 'inserter',
          collision_box: small,
          fast_replaceable_group: 'inserter',
          minable: {}
        },
        'fast-inserter': {
          name: 'fast-inserter',
          collision_box: small,
          fast_replaceable_group: 'inserter',
          minable: {}
        },
        'odd-inserter': {
          name: 'odd-inserter',
          collision_box: small,
          fast_replaceable_group: 'inserter',
          flags: ['not-upgradable'],
          minable: {}
        }
      },
      'transport-belt': {
        belt: { name: 'belt', collision_box: small, fast_replaceable_group: 'belt', minable: {} }
      },
      splitter: {
        splitter: {
          name: 'splitter',
          collision_box: [
            [-0.9, -0.4],
            [0.9, 0.4]
          ],
          fast_replaceable_group: 'belt',
          minable: {}
        }
      },
      tree: {
        'tree-01': {
          name: 'tree-01',
          collision_box: small,
          subgroup: 'trees',
          order: 'a',
          minable: {}
        },
        'dead-tree': { name: 'dead-tree', collision_box: small, minable: {}, hidden: true }
      },
      cliff: { cliff: { name: 'cliff', collision_box: small } },
      'entity-ghost': { 'entity-ghost': { name: 'entity-ghost', order: 'a' } },
      resource: { 'iron-ore': { name: 'iron-ore', collision_box: small, minable: {} } },
      'simple-entity': {
        wreck: { name: 'wreck', collision_box: small, flags: ['not-deconstructable'], minable: {} }
      },
      'item-group': {
        logistics: { name: 'logistics', order: 'a' },
        environment: { name: 'environment', order: 'b' },
        other: { name: 'other', order: 'z' },
        intermediate: { name: 'intermediate', order: 'c' }
      },
      'item-subgroup': {
        belts: { name: 'belts', group: 'logistics', order: 'a' },
        inserters: { name: 'inserters', group: 'logistics', order: 'b' },
        trees: { name: 'trees', group: 'environment', order: 'a' },
        other: { name: 'other', group: 'other', order: 'a' },
        terrain: { name: 'terrain', group: 'logistics', order: 'c' },
        modules: { name: 'modules', group: 'intermediate', order: 'a' }
      },
      item: {
        inserter: { name: 'inserter', place_result: 'inserter', subgroup: 'inserters', order: 'a' },
        'fast-inserter': {
          name: 'fast-inserter',
          place_result: 'fast-inserter',
          subgroup: 'inserters',
          order: 'b'
        },
        'odd-inserter': {
          name: 'odd-inserter',
          place_result: 'odd-inserter',
          subgroup: 'inserters',
          order: 'c'
        },
        belt: { name: 'belt', place_result: 'belt', subgroup: 'belts', order: 'a' },
        splitter: { name: 'splitter', place_result: 'splitter', subgroup: 'belts', order: 'b' },
        concrete: {
          name: 'concrete',
          place_as_tile: { result: 'concrete' },
          subgroup: 'terrain',
          order: 'b'
        },
        landfill: {
          name: 'landfill',
          place_as_tile: { result: 'landfill' },
          subgroup: 'terrain',
          order: 'a'
        },
        'empty-module-slot': {
          name: 'empty-module-slot',
          subgroup: 'modules',
          order: 'z',
          hidden: true
        }
      },
      module: {
        'speed-module': {
          name: 'speed-module',
          subgroup: 'modules',
          order: 'a',
          category: 'speed',
          tier: 1,
          effect: {}
        }
      },
      tile: {
        concrete: { name: 'concrete' },
        landfill: { name: 'landfill' },
        water: { name: 'water' }
      }
    } as never,
    { gameVersion: '2.1.25', mods: [] }
  )
  const keys = (list: { name: string; key?: string }[]): string[] =>
    list.map((c) => c.key ?? c.name)

  it('stores fast-replaceable groups and the not-upgradable flag', () => {
    expect(planners.entities['fast-inserter']?.fastReplaceableGroup).toBe('inserter')
    expect(planners.entities['odd-inserter']?.upgradable).toBe(false)
    expect(planners.entities['inserter']?.upgradable).toBeUndefined()
  })

  it('offers deconstructable entities in menu order, trees and ghosts included', () => {
    expect(names(deconstructionChoices(planners))).toEqual([
      'belt',
      'splitter',
      'inserter',
      'fast-inserter',
      'odd-inserter',
      'tree-01',
      'cliff',
      'entity-ghost'
    ])
    expect(deconstructionChoices(planners)[0]).toMatchObject({ kind: 'entity' })
  })

  it('offers tiles that an item places, by the item order', () => {
    expect(tileChoices(planners)).toEqual([
      { name: 'landfill', kind: 'tile', label: 'landfill' },
      { name: 'concrete', kind: 'tile', label: 'concrete' }
    ])
  })

  it('offers upgradable entities and modules as sources', () => {
    expect(keys(upgradeSourceChoices(planners))).toEqual([
      'entity/belt',
      'entity/splitter',
      'entity/inserter',
      'entity/fast-inserter',
      'item/speed-module',
      'item/empty-module-slot'
    ])
  })

  it('offers targets of the same group and size, modules for modules', () => {
    expect(keys(upgradeTargetChoices(planners, { type: 'entity', name: 'inserter' }))).toEqual([
      'entity/inserter',
      'entity/fast-inserter'
    ])
    expect(keys(upgradeTargetChoices(planners, { type: 'entity', name: 'belt' }))).toEqual([
      'entity/belt'
    ])
    expect(keys(upgradeTargetChoices(planners, { type: 'item', name: 'speed-module' }))).toEqual([
      'item/speed-module',
      'item/empty-module-slot'
    ])
    expect(upgradeTargetChoices(planners, { type: 'entity', name: 'unknown' })).toEqual([])
    expect(upgradeTargetChoices(planners, undefined)).toHaveLength(6)
  })
})

describe('parameterValueChoices', () => {
  it('lists the placeholders, then signals, then visible recipes', () => {
    const keys = parameterValueChoices(db).map((c) => c.key ?? c.name)
    expect(keys.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `parameter-${i}`))
    expect(keys.slice(-3)).toEqual(['recipe/belt', 'recipe/plate', 'recipe/gear'])
    expect(keys).toContain('virtual/signal-A')
    expect(keys.slice(10).some((k) => k.includes('parameter-') || k.includes('recycling'))).toBe(
      false
    )
  })

  it('round-trips parameter value keys, items without a type', () => {
    for (const value of [
      { name: 'plate' },
      { type: 'fluid', name: 'water' },
      { type: 'virtual', name: 'signal-A' },
      { type: 'recipe', name: 'gear' }
    ])
      expect(parameterValueOfKey(parameterValueKey(value))).toEqual(value)
    expect(parameterValueKey({ type: 'item', name: 'plate' })).toBe('plate')
  })
})
