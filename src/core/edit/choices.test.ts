import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import { itemChoices, moduleChoices, qualityChoices, recipeChoices } from './choices'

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
      logistics: { name: 'logistics', order: 'a' }
    },
    'item-subgroup': {
      plates: { name: 'plates', group: 'intermediate', order: 'a' },
      parts: { name: 'parts', group: 'intermediate', order: 'b' },
      belts: { name: 'belts', group: 'logistics', order: 'a' },
      modules: { name: 'modules', group: 'intermediate', order: 'z' }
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
