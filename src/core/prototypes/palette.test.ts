import { describe, expect, it } from 'vitest'
import { buildPrototypeDb, displayName } from './db'
import { paletteFallback, paletteFromDb, searchPalette, type PaletteGroup } from './palette'

const box = [
  [-0.4, -0.4],
  [0.4, 0.4]
]

const raw = {
  'item-group': {
    production: { name: 'production', order: 'b' },
    logistics: { name: 'logistics', order: 'a' }
  },
  'item-subgroup': {
    storage: { name: 'storage', group: 'logistics', order: 'a' },
    belt: { name: 'belt', group: 'logistics', order: 'b' },
    'production-machine': { name: 'production-machine', group: 'production', order: 'e' }
  },
  container: { 'wooden-chest': { name: 'wooden-chest', collision_box: box } },
  'transport-belt': {
    'transport-belt': { name: 'transport-belt', collision_box: box },
    'fast-transport-belt': { name: 'fast-transport-belt', collision_box: box }
  },
  loader: { loader: { name: 'loader', collision_box: box } },
  'assembling-machine': {
    'assembling-machine-1': {
      name: 'assembling-machine-1',
      collision_box: [
        [-1.2, -1.2],
        [1.2, 1.2]
      ]
    }
  },
  item: {
    'fast-transport-belt': {
      name: 'fast-transport-belt',
      place_result: 'fast-transport-belt',
      subgroup: 'belt',
      order: 'a[transport-belt]-b'
    },
    'transport-belt': {
      name: 'transport-belt',
      place_result: 'transport-belt',
      subgroup: 'belt',
      order: 'a[transport-belt]-a'
    },
    loader: {
      name: 'loader',
      place_result: 'loader',
      subgroup: 'belt',
      order: 'd[loader]',
      hidden: true
    },
    'wooden-chest': {
      name: 'wooden-chest',
      place_result: 'wooden-chest',
      subgroup: 'storage',
      order: 'a'
    },
    'assembling-machine-1': {
      name: 'assembling-machine-1',
      place_result: 'assembling-machine-1',
      subgroup: 'production-machine',
      order: 'a'
    },
    'iron-plate': { name: 'iron-plate', subgroup: 'raw-material', order: 'a' },
    'mystery-box': { name: 'mystery-box', place_result: 'wooden-chest', order: 'z' },
    'lost-thing': { name: 'lost-thing', place_result: 'not-an-entity', subgroup: 'belt' }
  }
}

const db = buildPrototypeDb(raw as never, {
  gameVersion: '2.1.25',
  mods: [],
  locale: { 'item-group-name.logistics': 'Logistics' }
})

const shape = (groups: PaletteGroup[]): [string, [string, string[]][]][] =>
  groups.map((g) => [g.name, g.subgroups.map((s) => [s.name, s.entries.map((e) => e.item)])])

describe('PrototypeDb item groups (format 13)', () => {
  it('stores groups, subgroups, hidden items and group names', () => {
    expect(db.itemGroups).toEqual({ production: { order: 'b' }, logistics: { order: 'a' } })
    expect(db.itemSubgroups['belt']).toEqual({ group: 'logistics', order: 'b' })
    expect(db.items['loader']?.hidden).toBe(true)
    expect(db.items['transport-belt']).not.toHaveProperty('hidden')
    expect(displayName(db, 'item-group', 'logistics')).toBe('Logistics')
  })
})

describe('paletteFromDb', () => {
  it('groups placeable items like the crafting menu, in order', () => {
    expect(shape(paletteFromDb(db))).toEqual([
      [
        'logistics',
        [
          ['storage', ['wooden-chest']],
          ['belt', ['transport-belt', 'fast-transport-belt', 'loader']]
        ]
      ],
      ['production', [['production-machine', ['assembling-machine-1']]]]
    ])
  })

  it('marks hidden items and item groups', () => {
    const [logistics] = paletteFromDb(db)
    expect(logistics?.itemGroup).toBe(true)
    expect(logistics?.subgroups[1]?.entries.find((e) => e.item === 'loader')?.hidden).toBe(true)
  })

  it('keeps one item per entity (the first in order) and skips items without an entity', () => {
    const items = paletteFromDb(db).flatMap((g) => g.subgroups.flatMap((s) => s.entries))
    expect(items.filter((e) => e.entity === 'wooden-chest').map((e) => e.item)).toEqual([
      'wooden-chest'
    ])
    expect(items.some((e) => e.item === 'lost-thing' || e.item === 'iron-plate')).toBe(false)
  })

  it('lists items that place a tile, marked with their own place_as_tile tile', () => {
    const tiles = buildPrototypeDb(
      {
        tile: {
          'frozen-concrete': {
            name: 'frozen-concrete',
            placeable_by: { item: 'concrete', count: 1 }
          },
          'concrete-tile': { name: 'concrete-tile', placeable_by: { item: 'concrete', count: 1 } }
        },
        container: { chest: { name: 'chest', collision_box: box } },
        item: {
          concrete: { name: 'concrete', order: 'b', place_as_tile: { result: 'concrete-tile' } },
          chest: { name: 'chest', place_result: 'chest', order: 'a' },
          plate: { name: 'plate' }
        }
      } as never,
      { gameVersion: 'x', mods: [] }
    )
    const entries = paletteFromDb(tiles).flatMap((g) => g.subgroups.flatMap((s) => s.entries))
    expect(entries).toEqual([
      { item: 'chest', entity: 'chest', hidden: false },
      { item: 'concrete', entity: 'concrete-tile', tile: 'concrete-tile', hidden: false }
    ])
  })

  it('puts items without a known subgroup under "other"', () => {
    const solo = buildPrototypeDb(
      {
        container: { chest: { name: 'chest', collision_box: box } },
        item: { chest: { name: 'chest', place_result: 'chest' } }
      } as never,
      { gameVersion: 'x', mods: [] }
    )
    expect(shape(paletteFromDb(solo))).toEqual([['other', [['other', ['chest']]]]])
    expect(paletteFromDb(solo)[0]?.itemGroup).toBe(false)
  })
})

describe('paletteFallback', () => {
  it('lists the size table by category', () => {
    const groups = paletteFallback({
      'transport-belt': ['transport-belt', 1, 1],
      'wooden-chest': ['container', 1, 1],
      'iron-chest': ['container', 1, 1],
      'mystery-entity': ['mystery', 1, 1]
    })
    expect(shape(groups)).toEqual([
      ['storage', [['storage', ['iron-chest', 'wooden-chest']]]],
      ['belt', [['belt', ['transport-belt']]]],
      ['other', [['other', ['mystery-entity']]]]
    ])
  })

  it('covers the generated table by default', () => {
    const count = paletteFallback().reduce((n, g) => n + g.subgroups[0]!.entries.length, 0)
    expect(count).toBeGreaterThan(100)
  })
})

describe('searchPalette', () => {
  const groups = paletteFromDb(db)
  const names: Record<string, string> = { 'fast-transport-belt': 'Fast transport belt' }
  const search = (q: string): string[] =>
    searchPalette(groups, q, (e) => names[e.item] ?? e.item).map((e) => e.item)

  it('matches every word against the display and internal names, hidden items included', () => {
    expect(search('belt')).toEqual(['transport-belt', 'fast-transport-belt'])
    expect(search('FAST belt')).toEqual(['fast-transport-belt'])
    expect(search('load')).toEqual(['loader'])
    expect(search('assembling-machine')).toEqual(['assembling-machine-1'])
  })

  it('ranks an exact name first, then names starting with the query', () => {
    const fallback = paletteFallback({
      'express-transport-belt': ['transport-belt', 1, 1],
      'fast-transport-belt': ['transport-belt', 1, 1],
      'transport-belt': ['transport-belt', 1, 1],
      'transport-belt-thing': ['transport-belt', 1, 1]
    })
    const found = searchPalette(fallback, 'transport belt', (e) => e.entity).map((e) => e.entity)
    expect(found).toEqual([
      'transport-belt',
      'transport-belt-thing',
      'express-transport-belt',
      'fast-transport-belt'
    ])
  })

  it('returns nothing for an empty query', () => {
    expect(search('  ')).toEqual([])
  })
})
