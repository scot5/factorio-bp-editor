import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import { layoutEntity, type Blueprint, type BlueprintEntity, type EntityLayout } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import {
  connectorTest,
  incomingWires,
  planReplacement,
  replaceWarnings,
  rewireReplaced,
  sameSpot,
  type EndEntity
} from './replace'

const lookup = fallbackPrototypeLookup

const entity = (n: number, name: string, x: number, y: number, extra = {}): BlueprintEntity =>
  ({ entity_number: n, name, position: { x, y }, ...extra }) as BlueprintEntity

const laid = (list: BlueprintEntity[]): EntityLayout[] =>
  list.map((e, i) => layoutEntity(e, i, lookup(e.name)))

describe('sameSpot', () => {
  it('needs the same name, position and direction', () => {
    const belt = entity(1, 'transport-belt', 0.5, 0.5)
    expect(sameSpot(belt, entity(9, 'transport-belt', 0.5, 0.5, { direction: 0 }))).toBe(true)
    expect(sameSpot(belt, entity(9, 'transport-belt', 0.5, 0.5, { direction: 4 }))).toBe(false)
    expect(sameSpot(belt, entity(9, 'fast-transport-belt', 0.5, 0.5))).toBe(false)
    expect(sameSpot(belt, entity(9, 'transport-belt', 1.5, 0.5))).toBe(false)
    // An omitted orientation is north, as the game reads it.
    const loco = entity(1, 'locomotive', 0, 3)
    expect(sameSpot(loco, entity(2, 'locomotive', 0, 3, { orientation: 0 }))).toBe(true)
  })
})

describe('planReplacement', () => {
  it('gives a removed entity the new one over its centre', () => {
    const parent = laid([entity(1, 'iron-chest', 1.5, 0.5)])
    // A 2×2 furnace covers the chest's centre; a belt next to it only touches its edge.
    const incoming = laid([entity(1, 'transport-belt', 0.5, 0.5), entity(2, 'stone-furnace', 2, 1)])
    const plan = planReplacement(parent, incoming, lookup)
    expect([...plan.removed]).toEqual([1])
    expect(plan.successors.get(1)).toBe(1)
  })

  it('replaces exact duplicates the overlap rules leave out, such as rails', () => {
    const rail = entity(4, 'straight-rail', 1, 1)
    const plan = planReplacement(
      laid([rail]),
      laid([{ ...rail, entity_number: 1 }, entity(2, 'straight-rail', 1, 1, { direction: 4 })]),
      lookup
    )
    expect([...plan.removed]).toEqual([4])
    expect(plan.successors.get(4)).toBe(0)
  })

  it('keeps locked members and replaces nothing for the new entity there', () => {
    const parent = laid([entity(1, 'iron-chest', 0.5, 0.5), entity(2, 'iron-chest', 1.5, 0.5)])
    const incoming = laid([entity(1, 'stone-furnace', 1, 1)])
    const locked = new Map([[2, { id: 'a', title: 'A' }]])
    const plan = planReplacement(parent, incoming, lookup, locked)
    expect(plan.removed.size).toBe(0)
    expect(plan.kept.get(0)).toBe(2)
  })
})

describe('rewireReplaced', () => {
  const plan = { removed: new Set([1, 2]), successors: new Map(), kept: new Map() }
  const has = connectorTest({ lookup })

  it('moves outside wires, drops wires between replaced entities and keeps the rest', () => {
    const blueprint = {
      entities: [
        entity(1, 'iron-chest', 0.5, 0.5),
        entity(2, 'iron-chest', 1.5, 0.5),
        entity(3, 'iron-chest', 2.5, 0.5),
        entity(4, 'iron-chest', 3.5, 0.5)
      ],
      wires: [
        [1, 1, 2, 1],
        [2, 1, 3, 1],
        [3, 2, 4, 2]
      ]
    } as unknown as JsonObject
    const successor = (n: number): EndEntity => ({ entity: n + 10, name: 'iron-chest' })
    expect(rewireReplaced(blueprint, plan, successor, has)).toBe(0)
    expect(blueprint['wires']).toEqual([
      [3, 1, 12, 1],
      [3, 2, 4, 2]
    ])
  })

  it('removes the list when no wire is left, and leaves it alone when none is touched', () => {
    const only = { entities: [], wires: [[1, 1, 2, 1]] } as unknown as JsonObject
    rewireReplaced(only, plan, (n) => ({ entity: n, name: 'x' }), has)
    expect(only).toEqual({ entities: [] })
    const wires = [[3, 1, 4, 1]]
    const untouched = { wires } as unknown as JsonObject
    rewireReplaced(untouched, plan, (n) => ({ entity: n, name: 'x' }), has)
    expect(untouched['wires']).toBe(wires)
  })
})

describe('incomingWires', () => {
  const clip = {
    entities: [
      entity(1, 'small-electric-pole', 0.5, 0.5),
      entity(2, 'small-electric-pole', 4.5, 0.5),
      entity(3, 'iron-chest', 1.5, 0.5)
    ],
    wires: [
      [1, 5, 2, 5],
      [1, 1, 3, 1],
      [2, 1, 3, 1]
    ]
  } as unknown as Blueprint
  const has = connectorTest({ lookup })

  it('leaves out wires within one kept instance, wires the parent has and missing connectors', () => {
    const numbers = new Map([
      [1, 20],
      [2, 21],
      [3, 30]
    ])
    const kept = new Map([
      [1, { entity: 20, name: 'small-electric-pole', instance: 'a' }],
      [2, { entity: 21, name: 'iron-chest', instance: 'b' }]
    ])
    // The parent's wire is stored the other way round; it still counts as there.
    const { wires, dropped } = incomingWires(clip, numbers, kept, [[30, 1, 20, 1]], has)
    // 1–2: copper onto a kept chest, which has no copper connector; 1–3: already there.
    expect(wires).toEqual([[21, 1, 30, 1]])
    expect(dropped).toBe(1)
    const same = new Map([...kept].map(([k, v]) => [k, { ...v, instance: 'a' }]))
    expect(incomingWires(clip, numbers, same, [], has).wires).toEqual([
      [20, 1, 30, 1],
      [21, 1, 30, 1]
    ])
  })
})

describe('replaceWarnings', () => {
  it('counts kept members per instance and dropped wires', () => {
    expect(replaceWarnings([{ title: 'A' }, { title: 'A' }, { title: '' }], 2)).toEqual([
      'Kept 2 entities of sub-blueprint A; the new ones there were left out.',
      'Kept 1 entity of sub-blueprint without a title; the new one there was left out.',
      'Dropped 2 wires the new entities have no connector for.'
    ])
  })
})
