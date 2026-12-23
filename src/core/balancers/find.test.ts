import { describe, expect, it } from 'vitest'
import { buildPrototypeDb } from '../prototypes'
import { BALANCER_TEMPLATES } from './templates'
import { pickTemplate, placeTemplate, resolveTier, templateSizes, TierRefused } from './find'

const box = [
  [-0.4, -0.4],
  [0.4, 0.4]
]
const splitterBox = [
  [-0.9, -0.4],
  [0.9, 0.4]
]

/** Two belt tiers, with made-up speeds and reaches. */
const db = buildPrototypeDb(
  {
    'transport-belt': {
      'transport-belt': { name: 'transport-belt', collision_box: box, speed: 0.1 },
      'fast-transport-belt': { name: 'fast-transport-belt', collision_box: box, speed: 0.2 }
    },
    'underground-belt': {
      'underground-belt': {
        name: 'underground-belt',
        collision_box: box,
        speed: 0.1,
        max_distance: 3
      },
      'fast-underground-belt': {
        name: 'fast-underground-belt',
        collision_box: box,
        speed: 0.2,
        max_distance: 6
      }
    },
    splitter: {
      splitter: { name: 'splitter', collision_box: splitterBox, speed: 0.1 },
      'fast-splitter': { name: 'fast-splitter', collision_box: splitterBox, speed: 0.2 }
    },
    container: { 'wooden-chest': { name: 'wooden-chest', collision_box: box } }
  } as never,
  { gameVersion: '2.1.25', mods: [] }
)

const vanilla = resolveTier(null)

describe('pickTemplate', () => {
  it('picks the smallest template of that size, a TU one when asked', () => {
    expect(pickTemplate({ inputs: 4, outputs: 4 }, vanilla)?.id).toBe('4-4')
    expect(pickTemplate({ inputs: 4, outputs: 4, tu: true }, vanilla)?.id).toBe('4-4-tu')
    expect(pickTemplate({ inputs: 2, outputs: 4, tu: true }, vanilla)?.id).toBe('2-4-tu')
    // A TU template is picked when it is the only one of its size.
    expect(pickTemplate({ inputs: 1, outputs: 3 }, vanilla)?.id).toBe('1-3')
    expect(pickTemplate({ inputs: 5, outputs: 5 }, vanilla)).toBeUndefined()
  })

  it('keeps to the size limits and the underground reach', () => {
    expect(pickTemplate({ inputs: 4, outputs: 4, maxLength: 7 }, vanilla)?.id).toBe('4-4')
    expect(pickTemplate({ inputs: 4, outputs: 4, maxLength: 6 }, vanilla)).toBeUndefined()
    expect(pickTemplate({ inputs: 4, outputs: 4, maxWidth: 3 }, vanilla)).toBeUndefined()
    // 4-4's underground pair spans 4 tiles; 4-4-tu's span 2.
    expect(pickTemplate({ inputs: 4, outputs: 4 }, { ...vanilla, maxDistance: 3 })?.id).toBe(
      '4-4-tu'
    )
    expect(pickTemplate({ inputs: 4, outputs: 4 }, { ...vanilla, maxDistance: 1 })).toBeUndefined()
    expect(pickTemplate({ inputs: 2, outputs: 2 }, { ...vanilla, maxDistance: 3 })?.id).toBe('2-2')
  })

  it('lists every template once, smallest first', () => {
    const sizes = templateSizes()
    expect(sizes).toHaveLength(BALANCER_TEMPLATES.length)
    const areas = sizes.map((s) => s.width * s.length)
    expect(areas).toEqual([...areas].sort((a, b) => a - b))
  })
})

describe('placeTemplate', () => {
  const t = BALANCER_TEMPLATES.find((x) => x.id === '1-2')!

  it('moves the template to the origin with the tier’s names', () => {
    const placed = placeTemplate(t, resolveTier(null, 'fast-transport-belt'), { x: 10, y: -5 }, 0)
    expect(placed).toEqual({
      width: 2,
      height: 2,
      entities: [
        { name: 'fast-splitter', position: { x: 11, y: -4.5 }, direction: 0 },
        { name: 'fast-transport-belt', position: { x: 11.5, y: -3.5 }, direction: 0 }
      ]
    })
  })

  it('turns the template to the flow direction', () => {
    const east = placeTemplate(t, vanilla, { x: 0, y: 0 }, 4)
    expect([east.width, east.height]).toEqual([2, 2])
    // The input, at the bottom right flowing north, is now at the left bottom flowing east.
    expect(east.entities[1]).toEqual({
      name: 'transport-belt',
      position: { x: 0.5, y: 1.5 },
      direction: 4
    })
    expect(east.entities[0]).toMatchObject({ position: { x: 1.5, y: 1 }, direction: 4 })
    const west = placeTemplate(t, vanilla, { x: 0, y: 0 }, 12)
    expect(west.entities[1]).toMatchObject({ position: { x: 1.5, y: 0.5 }, direction: 12 })
  })

  it('keeps underground entrances and exits', () => {
    const t44 = BALANCER_TEMPLATES.find((x) => x.id === '4-4')!
    const types = placeTemplate(t44, vanilla, { x: 0, y: 0 }, 8).entities.flatMap((e) =>
      e.type ? [e.type] : []
    )
    expect(types.sort()).toEqual(['input', 'input', 'output', 'output'])
  })
})

describe('resolveTier', () => {
  it('derives names from the belt without game data', () => {
    expect(resolveTier(null)).toEqual({
      belt: 'transport-belt',
      underground: 'underground-belt',
      splitter: 'splitter'
    })
    expect(resolveTier(null, 'turbo-transport-belt').splitter).toBe('turbo-splitter')
    expect(() => resolveTier(null, 'conveyor')).toThrow(TierRefused)
  })

  it('matches the belt speed with game data', () => {
    expect(resolveTier(db, 'fast-transport-belt')).toEqual({
      belt: 'fast-transport-belt',
      underground: 'fast-underground-belt',
      splitter: 'fast-splitter',
      maxDistance: 6
    })
    expect(resolveTier(db).maxDistance).toBe(3)
    expect(() => resolveTier(db, 'wooden-chest')).toThrow('not a transport belt')
    expect(() => resolveTier(db, 'express-transport-belt')).toThrow(TierRefused)
  })
})
