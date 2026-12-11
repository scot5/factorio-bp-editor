import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import type { Blueprint, BlueprintEntity } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import {
  clipInfo,
  copySelection,
  cutEntities,
  emptyHistory,
  entityIndex,
  execute,
  mirrorClip,
  pasteCollisions,
  pasteEntities,
  pasteLine,
  pasteOffset,
  rotateClip,
  undo,
  type ExecuteResult,
  type PasteArgs
} from '.'

const lookup = fallbackPrototypeLookup

type Entity = Partial<BlueprintEntity> & Pick<BlueprintEntity, 'name' | 'position'>

function blueprint(entities: Entity[] | null, extra: JsonObject = {}): Blueprint {
  return {
    item: 'blueprint',
    ...(entities
      ? { entities: entities.map((e, i) => ({ entity_number: i + 1, ...e })) as JsonObject[] }
      : {}),
    ...extra,
    version: 562954250027018
  } as Blueprint
}

const envelope = (bp: Blueprint): BlueprintEnvelope => ({ blueprint: bp as JsonObject })
const payload = (env: BlueprintEnvelope): Blueprint => env['blueprint'] as Blueprint

function ok(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(`unexpected rejection: ${result.message}`)
  return result
}

function paste(target: Blueprint, clip: Blueprint, x: number, y: number): ExecuteResult {
  const args: PasteArgs = { clip, offset: { x, y }, lookup }
  return execute(envelope(target), emptyHistory(), pasteEntities, args)
}

const chests = blueprint(
  [
    { name: 'iron-chest', position: { x: 10.5, y: 20.5 } },
    { name: 'inserter', position: { x: 11.5, y: 20.5 }, direction: 4 },
    { name: 'iron-chest', position: { x: 12.5, y: 20.5 }, bar: 3 },
    { name: 'small-electric-pole', position: { x: 30.5, y: 30.5 } }
  ],
  {
    wires: [
      [1, 1, 3, 1],
      [1, 2, 4, 2],
      [3, 1, 4, 1]
    ]
  }
)

describe('copySelection', () => {
  it('numbers the copies 1..n in blueprint order and keeps their keys in order', () => {
    const clip = copySelection(chests, [2, 0], lookup)
    expect(clip.entities?.map((e) => [e.entity_number, e.name])).toEqual([
      [1, 'iron-chest'],
      [2, 'iron-chest']
    ])
    expect(Object.keys(clip.entities![1]!)).toEqual(['entity_number', 'name', 'position', 'bar'])
    expect(Object.keys(clip)).toEqual(['entities', 'wires', 'item', 'version'])
    expect(clip.version).toBe(562954250027018)
  })

  it('moves the selection around the origin by whole tiles', () => {
    const clip = copySelection(chests, [0, 1, 2], lookup)
    // Footprint 10..13 × 20..21, centre (11.5, 20.5): moved by (−12, −21).
    expect(clip.entities?.map((e) => e.position)).toEqual([
      { x: -1.5, y: -0.5 },
      { x: -0.5, y: -0.5 },
      { x: 0.5, y: -0.5 }
    ])
  })

  it('copies the given tiles, moved with the entities, before item', () => {
    const tiles = [{ name: 'concrete', position: { x: 10, y: 20 } }]
    const clip = copySelection(chests, [0, 1, 2], lookup, tiles)
    expect(clip.tiles).toEqual([{ name: 'concrete', position: { x: -2, y: -1 } }])
    expect(Object.keys(clip)).toEqual(['entities', 'wires', 'tiles', 'item', 'version'])
    expect(tiles[0]!.position).toEqual({ x: 10, y: 20 })
  })

  it('moves by 2 tiles with rails, keeping the rail grid', () => {
    const rails = blueprint([
      { name: 'straight-rail', position: { x: 11, y: 21 } },
      { name: 'iron-chest', position: { x: 13.5, y: 21.5 } }
    ])
    const clip = copySelection(rails, [0, 1], lookup)
    const [rail] = clip.entities!
    const mod2 = (v: number): number => ((v % 2) + 2) % 2
    expect([mod2(rail!.position.x), mod2(rail!.position.y)]).toEqual([1, 1])
  })

  it('keeps only the wires among the copies, renumbered', () => {
    const clip = copySelection(chests, [0, 2], lookup)
    expect(clip.wires).toEqual([[1, 1, 2, 1]])
    expect(copySelection(chests, [1], lookup).wires).toBeUndefined()
  })

  it('keeps schedules and stock connections of the copied rolling stock', () => {
    const train = blueprint(
      [
        { name: 'locomotive', position: { x: 0, y: 3 }, orientation: 0 },
        { name: 'cargo-wagon', position: { x: 0, y: 10 }, orientation: 0 },
        { name: 'locomotive', position: { x: 0, y: 17 }, orientation: 0 }
      ],
      {
        schedules: [{ locomotives: [1, 3], schedule: { records: [] } }],
        stock_connections: [
          { stock: 1, back: 2 },
          { stock: 2, front: 1, back: 3 },
          { stock: 3, front: 2 }
        ]
      }
    )
    const clip = copySelection(train, [1, 2], lookup)
    expect(clip['schedules']).toEqual([{ locomotives: [2], schedule: { records: [] } }])
    expect(clip['stock_connections']).toEqual([
      { stock: 1, back: 2 },
      { stock: 2, front: 1 }
    ])
    expect(Object.keys(clip)).toEqual([
      'entities',
      'schedules',
      'stock_connections',
      'item',
      'version'
    ])
  })

  it('does not change the source blueprint', () => {
    const before = JSON.stringify(chests)
    copySelection(chests, [0, 1, 2, 3], lookup)
    expect(JSON.stringify(chests)).toBe(before)
  })
})

describe('pasteEntities', () => {
  const clip = copySelection(chests, [0, 1, 2], lookup)

  it('adds the copies after the entities, numbered on from the largest number', () => {
    const target = blueprint([
      { name: 'iron-chest', position: { x: 0.5, y: 0.5 }, entity_number: 7 }
    ])
    const result = ok(paste(target, clip, 5, 5))
    const entities = payload(result.envelope).entities!
    expect(entities.map((e) => [e.entity_number, e.name, e.position.x, e.position.y])).toEqual([
      [7, 'iron-chest', 0.5, 0.5],
      [8, 'iron-chest', 3.5, 4.5],
      [9, 'inserter', 4.5, 4.5],
      [10, 'iron-chest', 5.5, 4.5]
    ])
    expect(payload(result.envelope).wires).toEqual([[8, 1, 10, 1]])
    expect(result.warnings).toEqual([])
    expect(result.history.undo.at(-1)?.label).toBe('Paste 3 entities')
  })

  it('creates the lists where the game puts them, and undo restores the exact original', () => {
    const target = {
      tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }],
      item: 'blueprint',
      version: 562954250027018
    } as unknown as Blueprint
    const before = encode(envelope(target))
    const result = ok(paste(target, clip, 0, 0))
    expect(Object.keys(payload(result.envelope))).toEqual([
      'entities',
      'wires',
      'tiles',
      'item',
      'version'
    ])
    expect(encode(undo(result.envelope, result.history)!.envelope)).toBe(before)
  })

  it('appends to existing wires and keeps the wire order rule', () => {
    const target = blueprint(
      [
        { name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
        { name: 'iron-chest', position: { x: 1.5, y: 0.5 } }
      ],
      { wires: [[1, 1, 2, 1]] }
    )
    const reversed = { ...clip, wires: [[2, 1, 1, 1]] } as unknown as Blueprint
    const result = ok(paste(target, reversed, 5, 5))
    expect(payload(result.envelope).wires).toEqual([
      [1, 1, 2, 1],
      [3, 1, 4, 1]
    ])
  })

  it('replaces the entities it lands on, moving their wires to the entities that stay', () => {
    const changed = {
      ...clip,
      entities: clip.entities!.map((e) => (e.bar === 3 ? { ...e, bar: 5 } : e))
    } as Blueprint
    const result = ok(paste(chests, changed, 12, 21))
    const bp = payload(result.envelope)
    expect(bp.entities!.map((e) => [e.entity_number, e.name, e.position.x])).toEqual([
      [4, 'small-electric-pole', 30.5],
      [5, 'iron-chest', 10.5],
      [6, 'inserter', 11.5],
      [7, 'iron-chest', 12.5]
    ])
    expect(bp.entities![3]).toMatchObject({ bar: 5 })
    // The chest-to-chest wire of the old entities goes; the pasted one comes instead.
    expect(bp.wires).toEqual([
      [4, 2, 5, 2],
      [4, 1, 7, 1],
      [5, 1, 7, 1]
    ])
    expect(result.warnings).toEqual([])
  })

  it('replaces part of an entity too, and drops a wire the new entity has no connector for', () => {
    const poles = blueprint(
      [
        { name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
        { name: 'small-electric-pole', position: { x: 5.5, y: 0.5 } }
      ],
      { wires: [[1, 5, 2, 5]] }
    )
    const furnace = blueprint([{ name: 'stone-furnace', position: { x: 1, y: 1 } }])
    const result = ok(paste(poles, furnace, 0, 0))
    const bp = payload(result.envelope)
    expect(bp.entities!.map((e) => [e.entity_number, e.name])).toEqual([
      [2, 'small-electric-pole'],
      [3, 'stone-furnace']
    ])
    expect(bp.wires).toBeUndefined()
    expect(result.warnings).toEqual(['Dropped 1 wire the new entities have no connector for.'])
  })

  it('keeps locked sub-blueprint members and wires the pasted entities to them', () => {
    const locked = new Map([[1, { id: 'a', title: 'Unloader' }]])
    const args: PasteArgs = { clip, offset: { x: 12, y: 21 }, lookup, locked }
    const result = ok(execute(envelope(chests), emptyHistory(), pasteEntities, args))
    const bp = payload(result.envelope)
    expect(bp.entities!.map((e) => [e.entity_number, e.name])).toEqual([
      [1, 'iron-chest'],
      [4, 'small-electric-pole'],
      [5, 'inserter'],
      [6, 'iron-chest']
    ])
    // The pasted chest-to-chest wire lands on the kept chest, where the moved one already is.
    expect(bp.wires).toEqual([
      [1, 1, 6, 1],
      [1, 2, 4, 2],
      [4, 1, 6, 1]
    ])
    expect(result.warnings).toEqual([
      'Kept 1 entity of sub-blueprint Unloader; the new one there was left out.'
    ])
  })

  it('renumbers schedules and stock connections', () => {
    const train = blueprint(
      [
        { name: 'locomotive', position: { x: 0, y: 3 }, orientation: 0 },
        { name: 'cargo-wagon', position: { x: 0, y: 10 }, orientation: 0 }
      ],
      {
        schedules: [{ locomotives: [1], schedule: { records: [] } }],
        stock_connections: [
          { stock: 1, back: 2 },
          { stock: 2, front: 1 }
        ]
      }
    )
    const trainClip = copySelection(train, [0, 1], lookup)
    const result = ok(paste(train, trainClip, 10, 0))
    const bp = payload(result.envelope)
    expect(bp['schedules']).toEqual([
      { locomotives: [1], schedule: { records: [] } },
      { locomotives: [3], schedule: { records: [] } }
    ])
    expect(bp['stock_connections']).toEqual([
      { stock: 1, back: 2 },
      { stock: 2, front: 1 },
      { stock: 3, back: 4 },
      { stock: 4, front: 3 }
    ])
  })

  it('pastes tiles, replacing the tile at the same position', () => {
    const target = blueprint(null, {
      tiles: [
        { name: 'stone-path', position: { x: 5, y: 5 } },
        { name: 'stone-path', position: { x: 6, y: 5 } }
      ]
    })
    const tiles = blueprint(null, {
      tiles: [
        { name: 'concrete', position: { x: 0, y: 0 } },
        { name: 'concrete', position: { x: 2, y: 0 } }
      ]
    })
    const result = ok(paste(target, tiles, 5, 5))
    expect(payload(result.envelope).tiles).toEqual([
      { name: 'concrete', position: { x: 5, y: 5 } },
      { name: 'stone-path', position: { x: 6, y: 5 } },
      { name: 'concrete', position: { x: 7, y: 5 } }
    ])
    expect(result.history.undo.at(-1)?.label).toBe('Paste tiles')
  })

  it('rejects fractional offsets and an empty clipboard', () => {
    expect(paste(chests, clip, 0.5, 0)).toMatchObject({ ok: false })
    expect(paste(chests, blueprint(null), 0, 0)).toMatchObject({
      ok: false,
      message: 'Nothing to paste.'
    })
  })

  it('warns about unknown prototypes', () => {
    const odd = blueprint([{ name: 'mystery-box', position: { x: 0.5, y: 0.5 } }])
    expect(ok(paste(blueprint([]), odd, 0, 0)).warnings).toEqual([
      'Unknown prototypes: mystery-box.'
    ])
  })
})

describe('pasteOffset', () => {
  it('puts the clipboard centre at the cursor, by whole tiles', () => {
    const clip = copySelection(chests, [0, 1, 2], lookup)
    const info = clipInfo(clip, lookup)
    expect(info.centre).toEqual({ x: -0.5, y: -0.5 })
    expect(pasteOffset(blueprint([]), info, { x: 5.3, y: -2.7 }, lookup)).toEqual({ x: 6, y: -2 })
  })

  it('lands rails on the target blueprint’s rail grid', () => {
    const rails = blueprint([{ name: 'straight-rail', position: { x: 1, y: 1 } }])
    const info = clipInfo(rails, lookup)
    const target = blueprint([{ name: 'straight-rail', position: { x: 10, y: 10 } }])
    for (const point of [
      { x: 0, y: 0 },
      { x: 3.4, y: 7.9 },
      { x: -5, y: 2 }
    ]) {
      const offset = pasteOffset(target, info, point, lookup)
      expect(Math.abs((1 + offset.x) % 2)).toBe(0)
      expect(Math.abs((1 + offset.y) % 2)).toBe(0)
    }
  })
})

describe('pasteLine', () => {
  it('spaces copies by the footprint, rounded up (to even with rails)', () => {
    expect(clipInfo(copySelection(chests, [0, 1, 2], lookup), lookup).step).toEqual({ x: 3, y: 1 })
    const rail = blueprint([{ name: 'straight-rail', position: { x: 1, y: 1 } }])
    expect(clipInfo(rail, lookup).step).toEqual({ x: 2, y: 2 })
    const tiles = blueprint(null, { tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }] })
    expect(clipInfo(tiles, lookup).step).toEqual({ x: 1, y: 1 })
  })

  it('lays copies from the press towards the cursor along the longer axis', () => {
    const step = { x: 3, y: 1 }
    const start = { x: 10, y: 5 }
    expect(pasteLine(start, { x: 10, y: 5 }, step)).toEqual([])
    expect(pasteLine(start, { x: 11, y: 5 }, step)).toEqual([])
    expect(pasteLine(start, { x: 17, y: 6 }, step)).toEqual([
      { x: 13, y: 5 },
      { x: 16, y: 5 }
    ])
    expect(pasteLine(start, { x: 8, y: 2 }, step)).toEqual([
      { x: 10, y: 4 },
      { x: 10, y: 3 },
      { x: 10, y: 2 }
    ])
  })

  it('merges the pastes of one drag into one undo step', () => {
    const clip = copySelection(chests, [0, 1, 2], lookup)
    let env = envelope(blueprint([]))
    let history = emptyHistory()
    for (const x of [0, 3, 6]) {
      const args: PasteArgs = { clip, offset: { x, y: 0 }, lookup, stroke: 7 }
      const r = ok(execute(env, history, pasteEntities, args, { now: x }))
      env = r.envelope
      history = r.history
    }
    expect(history.undo).toHaveLength(1)
    expect(payload(env).entities).toHaveLength(9)
    const undone = undo(env, history)
    expect(undone && payload(undone.envelope).entities).toEqual([])
  })
})

describe('pasteCollisions', () => {
  it('names the clipboard entities that would overlap', () => {
    const clip = copySelection(chests, [0, 1, 2], lookup)
    const info = clipInfo(clip, lookup)
    const target = blueprint([{ name: 'iron-chest', position: { x: 10.5, y: 10.5 } }])
    const index = entityIndex(clipInfo(target, lookup).layout.entities)
    expect(pasteCollisions(info, { x: 11, y: 11 }, index, lookup)).toEqual({
      replaces: [1],
      kept: []
    })
    expect(pasteCollisions(info, { x: 20, y: 11 }, index, lookup)).toEqual({
      replaces: [],
      kept: []
    })
  })

  it('tells a sub-blueprint member apart: the entity landing there is left out', () => {
    const clip = copySelection(chests, [0, 1, 2], lookup)
    const info = clipInfo(clip, lookup)
    const target = blueprint([{ name: 'iron-chest', position: { x: 10.5, y: 10.5 } }])
    const index = entityIndex(clipInfo(target, lookup).layout.entities)
    const locked = new Map([[1, { id: 'i1', title: 'Unloader' }]])
    expect(pasteCollisions(info, { x: 11, y: 11 }, index, lookup, locked)).toEqual({
      replaces: [],
      kept: [1]
    })
  })
})

describe('rotateClip and mirrorClip', () => {
  const clip = copySelection(chests, [0, 1, 2], lookup)

  it('turn the clipboard like the rotate command, and four turns return it', () => {
    const once = rotateClip(clip, 'cw', lookup)
    expect(once.entities?.[1]).toMatchObject({ name: 'inserter', direction: 8 })
    let turned = clip
    for (let i = 0; i < 4; i++) turned = rotateClip(turned, 'cw', lookup)
    expect(turned).toEqual(clip)
    expect(rotateClip(once, 'ccw', lookup)).toEqual(clip)
  })

  it('mirror twice returns the clipboard', () => {
    const flipped = mirrorClip(clip, 'horizontal', lookup)
    expect(flipped.entities?.[1]).toMatchObject({ direction: 12 })
    expect(mirrorClip(flipped, 'horizontal', lookup)).toEqual(clip)
  })

  it('turn tiles with the entities', () => {
    const withTiles = blueprint(null, { tiles: [{ name: 'concrete', position: { x: 2, y: 0 } }] })
    const turned = rotateClip(withTiles, 'cw', lookup)
    expect(turned.tiles).toEqual([{ name: 'concrete', position: { x: 2, y: 0 } }])
    const pair = blueprint(null, {
      tiles: [
        { name: 'concrete', position: { x: 0, y: 0 } },
        { name: 'concrete', position: { x: 1, y: 0 } }
      ]
    })
    expect(rotateClip(pair, 'cw', lookup).tiles?.map((t) => t.position)).toEqual([
      { x: 1, y: -1 },
      { x: 1, y: 0 }
    ])
  })
})

describe('cutEntities', () => {
  it('deletes the selection as a cut', () => {
    const result = ok(
      execute(envelope(chests), emptyHistory(), cutEntities, { indexes: [0, 2], lookup })
    )
    const bp = payload(result.envelope)
    expect(bp.entities?.map((e) => e.entity_number)).toEqual([2, 4])
    expect(bp.wires).toBeUndefined()
    expect(result.history.undo.at(-1)?.label).toBe('Cut 2 entities')
  })
})
