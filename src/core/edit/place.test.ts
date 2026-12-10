import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import type { Blueprint, BlueprintEntity } from '../model'
import { fallbackPrototypeLookup, type PrototypeLookup } from '../prototypes'
import {
  emptyHistory,
  execute,
  nextEntityNumber,
  placeEntity,
  placement,
  railGridOrigin,
  undo,
  type ExecuteResult,
  type PlaceArgs,
  type Placement
} from '.'

const lookup = fallbackPrototypeLookup

type Entity = Partial<BlueprintEntity> & Pick<BlueprintEntity, 'name' | 'position'>

function blueprint(entities: Entity[] | null, extra: JsonObject = {}): BlueprintEnvelope {
  return {
    blueprint: {
      item: 'blueprint',
      ...(entities
        ? { entities: entities.map((e, i) => ({ entity_number: i + 1, ...e })) as JsonObject[] }
        : {}),
      ...extra,
      version: 562954250027018
    }
  }
}

const payload = (envelope: BlueprintEnvelope): Blueprint => envelope['blueprint'] as Blueprint

function ok(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(`unexpected rejection: ${result.message}`)
  return result
}

const args = (name: string, x: number, y: number, extra: Partial<PlaceArgs> = {}): PlaceArgs => ({
  name,
  point: { x, y },
  direction: 0,
  lookup,
  ...extra
})

const at = (name: string, x: number, y: number, direction = 0, bp = blueprint([])): Placement =>
  placement(payload(bp), { name, point: { x, y }, direction, lookup })

describe('placement', () => {
  it('snaps centres to the grid for the entity size', () => {
    expect(at('transport-belt', 3.2, -0.7).position).toEqual({ x: 3.5, y: -0.5 })
    expect(at('assembling-machine-2', 3.2, -0.7).position).toEqual({ x: 3.5, y: -0.5 })
    expect(at('steel-chest', 0, 0).position).toEqual({ x: 0.5, y: 0.5 })
    // 2×2: whole coordinates, the nearest grid line.
    expect(at('medium-electric-pole', 3.2, -0.7).position).toEqual({ x: 3.5, y: -0.5 })
    expect(at('substation', 3.2, -0.7).position).toEqual({ x: 3, y: -1 })
  })

  it('uses the turned size of non-square entities', () => {
    // A pump is 1×2 facing north and 2×1 facing east.
    expect(at('pump', 0.2, 0.2).position).toEqual({ x: 0.5, y: 0 })
    expect(at('pump', 0.2, 0.2, 4).position).toEqual({ x: 0, y: 0.5 })
  })

  it('writes north by leaving the direction out, and drops it where the entity cannot turn', () => {
    expect(at('transport-belt', 0, 0)).not.toHaveProperty('direction')
    expect(at('transport-belt', 0, 0, 4).direction).toBe(4)
    expect(at('steel-chest', 0, 0, 4)).not.toHaveProperty('direction')
    expect(at('straight-rail', 0, 0, 8).direction ?? 0).toBe(0) // half-turn symmetric
  })

  it('gives rolling stock an orientation instead of a direction', () => {
    const p = at('locomotive', 0, 0, 4)
    expect(p.orientation).toBe(0.25)
    expect(p).not.toHaveProperty('direction')
  })

  it('places rail pieces on their cell of the rail grid', () => {
    // No rails and no absolute snapping: north-south straight rails on odd coordinates.
    expect(at('straight-rail', 2.2, 1.9).position).toEqual({ x: 3, y: 1 })
    expect(at('straight-rail', 2.2, 1.9, 2).position).toEqual({ x: 2, y: 2 })
    expect(at('curved-rail-a', 2.2, 1.9).position).toEqual({ x: 3, y: 2 })
    expect(at('curved-rail-a', 2.2, 1.9, 4).position).toEqual({ x: 2, y: 1 })
    // Existing rails set the grid.
    const bp = blueprint([{ name: 'straight-rail', position: { x: 0, y: 0 } }])
    expect(at('straight-rail', 2.9, 1.2, 0, bp).position).toEqual({ x: 2, y: 2 })
    expect(at('train-stop', 0.9, 0.9, 0, bp).position).toEqual({ x: 0, y: 0 })
  })
})

describe('railGridOrigin', () => {
  it('reads the origin from a rail piece', () => {
    const bp = blueprint([
      { name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
      { name: 'curved-rail-a', position: { x: 4, y: 7 }, direction: 4 }
    ])
    expect(railGridOrigin(payload(bp), lookup)).toEqual({ x: 1, y: 1 })
  })

  it('follows position-relative-to-grid without rails', () => {
    const bp = blueprint([], { 'position-relative-to-grid': { x: 25, y: 4 } })
    expect(railGridOrigin(payload(bp), lookup)).toEqual({ x: 0, y: 1 })
  })
})

describe('nextEntityNumber', () => {
  it('is one more than the largest number in use', () => {
    expect(nextEntityNumber([])).toBe(1)
    const entities = [{ entity_number: 7 }, { entity_number: 3 }] as BlueprintEntity[]
    expect(nextEntityNumber(entities)).toBe(8)
  })
})

describe('placeEntity', () => {
  it('adds an entity with the next entity_number, and undo removes it', () => {
    const start = blueprint([{ name: 'transport-belt', position: { x: 0.5, y: 0.5 } }])
    const result = ok(
      execute(
        start,
        emptyHistory(),
        placeEntity,
        args('transport-belt', 2.4, 0.6, { direction: 4 })
      )
    )
    expect(result.warnings).toEqual([])
    expect(payload(result.envelope).entities?.[1]).toEqual({
      entity_number: 2,
      name: 'transport-belt',
      position: { x: 2.5, y: 0.5 },
      direction: 4
    })
    expect(Object.keys(payload(result.envelope).entities![1]!)).toEqual([
      'entity_number',
      'name',
      'position',
      'direction'
    ])
    const back = undo(result.envelope, result.history)!
    expect(encode(back.envelope)).toBe(encode(start))
  })

  it('creates the entity list of an empty blueprint, and undo removes it again', () => {
    const start = blueprint(null)
    const result = ok(execute(start, emptyHistory(), placeEntity, args('steel-chest', 0, 0)))
    expect(payload(result.envelope).entities).toEqual([
      { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } }
    ])
    expect(encode(undo(result.envelope, result.history)!.envelope)).toBe(encode(start))
  })

  it('replaces the entity it lands on', () => {
    const start = blueprint([{ name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }])
    const result = ok(execute(start, emptyHistory(), placeEntity, args('steel-chest', 0.5, 0.5)))
    expect(payload(result.envelope).entities).toEqual([
      { entity_number: 2, name: 'steel-chest', position: { x: 0.5, y: 0.5 } }
    ])
    expect(result.warnings).toEqual([])
  })

  it('changes nothing over the same entity in the same direction, as the game', () => {
    const start = blueprint([
      { name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' }
    ])
    const same = execute(start, emptyHistory(), placeEntity, args('assembling-machine-2', 1.5, 1.5))
    expect(same).toMatchObject({ ok: true, changed: false })
    const turned = ok(
      execute(
        start,
        emptyHistory(),
        placeEntity,
        args('assembling-machine-2', 1.5, 1.5, { direction: 4 })
      )
    )
    expect(payload(turned.envelope).entities).toEqual([
      { entity_number: 2, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, direction: 4 }
    ])
  })

  it('keeps a locked sub-blueprint member, with a warning', () => {
    const start = blueprint([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])
    const locked = new Map([[1, { id: 'a', title: 'Unloader' }]])
    const result = execute(start, emptyHistory(), placeEntity, {
      ...args('steel-chest', 0.5, 0.5),
      locked
    })
    expect(result).toMatchObject({
      ok: true,
      changed: false,
      warnings: ['Kept 1 entity of sub-blueprint Unloader; the new one there was left out.']
    })
  })

  it('does not report rails crossing each other', () => {
    const start = blueprint([{ name: 'straight-rail', position: { x: 1, y: 1 } }])
    const result = ok(
      execute(start, emptyHistory(), placeEntity, args('straight-rail', 1, 1, { direction: 4 }))
    )
    expect(result.warnings).toEqual([])
  })

  it('warns about an unknown prototype', () => {
    const result = ok(
      execute(blueprint([]), emptyHistory(), placeEntity, args('modded-thing', 0, 0))
    )
    expect(result.warnings).toEqual(['modded-thing is not a known prototype.'])
  })

  it('merges the placements of one drag into one undo step', () => {
    let envelope = blueprint([])
    let history = emptyHistory()
    for (const x of [0, 1, 2]) {
      const r = ok(
        execute(envelope, history, placeEntity, args('transport-belt', x, 0, { stroke: 1 }), {
          now: x
        })
      )
      envelope = r.envelope
      history = r.history
    }
    expect(history.undo).toHaveLength(1)
    expect(payload(envelope).entities).toHaveLength(3)
    const single = ok(
      execute(envelope, history, placeEntity, args('transport-belt', 5, 0), { now: 3 })
    )
    expect(single.history.undo).toHaveLength(2)
  })

  it('rejects a document that is not a blueprint', () => {
    const planner: BlueprintEnvelope = {
      deconstruction_planner: { item: 'deconstruction-planner', version: 0 }
    }
    const result = execute(planner, emptyHistory(), placeEntity, args('steel-chest', 0, 0))
    expect(result.ok).toBe(false)
  })
})

describe('lookup with game data', () => {
  it('uses collision layers: a pipe under a belt does not collide, a chest does', () => {
    const db: PrototypeLookup = (name) => {
      const info = lookup(name)
      if (!info) return undefined
      const layers = name === 'transport-belt' ? ['transport-belt'] : ['object']
      return {
        ...info,
        collisionBox: [
          [-0.4, -0.4],
          [0.4, 0.4]
        ],
        collisionLayers: layers
      }
    }
    const start = blueprint([{ name: 'transport-belt', position: { x: 0.5, y: 0.5 } }])
    const pipe = ok(
      execute(start, emptyHistory(), placeEntity, {
        ...args('pipe', 0.5, 0.5),
        lookup: (n) => (n === 'pipe' ? { ...db('pipe')!, collisionLayers: ['water-tile'] } : db(n))
      })
    )
    expect(payload(pipe.envelope).entities!.map((e) => e.name)).toEqual(['transport-belt', 'pipe'])
    const chest = ok(
      execute(start, emptyHistory(), placeEntity, {
        ...args('wooden-chest', 0.5, 0.5),
        lookup: (n) =>
          n === 'wooden-chest'
            ? { ...db(n)!, collisionLayers: ['transport-belt', 'object'] }
            : db(n)
      })
    )
    expect(payload(chest.envelope).entities!.map((e) => e.name)).toEqual(['wooden-chest'])
  })
})
