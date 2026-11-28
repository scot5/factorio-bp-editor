import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import {
  itemChoices,
  moduleChoices,
  qualityChoices,
  recipeChoices,
  signalChoices,
  signalKey,
  signalOfKey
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
