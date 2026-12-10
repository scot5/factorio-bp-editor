import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import type { Blueprint } from '../model'
import {
  MAX_TILES_PER_EDIT,
  boxCells,
  mostUsedTile,
  emptyHistory,
  execute,
  setTiles,
  tileAt,
  tileBrush,
  tileRect,
  undo,
  type ExecuteResult,
  type SetTilesArgs
} from '.'

const tile = (x: number, y: number, name = 'stone-path'): JsonObject => ({
  position: { x, y },
  name
})

function envelope(extra: JsonObject = {}): BlueprintEnvelope {
  return {
    blueprint: {
      icons: [],
      entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } }],
      ...extra,
      item: 'blueprint',
      version: 562954250027018
    }
  }
}

const bp = (env: BlueprintEnvelope): JsonObject => env['blueprint'] as JsonObject

function run(env: BlueprintEnvelope, args: Omit<SetTilesArgs, 'path'>): ExecuteResult {
  return execute(env, emptyHistory(), setTiles, { ...args })
}

function applied(result: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  if (!result.ok) throw new Error(result.message)
  return result
}

describe('setTiles', () => {
  it('creates the tiles list where the game puts it, tiles as { position, name }', () => {
    const result = applied(
      run(envelope(), {
        cells: [
          { x: 0, y: 0 },
          { x: 1, y: 0 }
        ],
        name: 'concrete'
      })
    )
    expect(Object.keys(bp(result.envelope))).toEqual([
      'icons',
      'entities',
      'tiles',
      'item',
      'version'
    ])
    expect(bp(result.envelope)['tiles']).toEqual([tile(0, 0, 'concrete'), tile(1, 0, 'concrete')])
    expect(Object.keys((bp(result.envelope)['tiles'] as JsonObject[])[0]!)).toEqual([
      'position',
      'name'
    ])
    expect(result.history.undo.at(-1)?.label).toBe('Place 2 tiles')
  })

  it('replaces another tile in place, keeping its other keys, and appends new ones', () => {
    const env = envelope({ tiles: [{ ...tile(0, 0), extra: 1 }, tile(5, 5)] })
    const result = applied(
      run(env, {
        cells: [
          { x: 0, y: 0 },
          { x: 0, y: 0 },
          { x: 2, y: 0 }
        ],
        name: 'concrete'
      })
    )
    expect(bp(result.envelope)['tiles']).toEqual([
      { ...tile(0, 0, 'concrete'), extra: 1 },
      tile(5, 5),
      tile(2, 0, 'concrete')
    ])
  })

  it('changes nothing when the tiles are already there', () => {
    const env = envelope({ tiles: [tile(0, 0)] })
    const result = applied(run(env, { cells: [{ x: 0, y: 0 }], name: 'stone-path' }))
    expect(result.changed).toBe(false)
    expect(applied(run(envelope(), { cells: [{ x: 0, y: 0 }], name: null })).changed).toBe(false)
  })

  it('removes tiles, and the list once it is empty; undo puts it back in place', () => {
    const env = envelope({ tiles: [tile(0, 0), tile(1, 0)] })
    const one = applied(
      run(env, {
        cells: [
          { x: 1, y: 0 },
          { x: 9, y: 9 }
        ],
        name: null
      })
    )
    expect(bp(one.envelope)['tiles']).toEqual([tile(0, 0)])
    expect(one.history.undo.at(-1)?.label).toBe('Remove 2 tiles')

    const all = applied(run(env, { cells: tileRect({ x: 0, y: 0 }, { x: 1, y: 0 })!, name: null }))
    expect('tiles' in bp(all.envelope)).toBe(false)
    const back = undo(all.envelope, all.history)!
    expect(Object.keys(bp(back.envelope))).toEqual(Object.keys(bp(env)))
    expect(bp(back.envelope)['tiles']).toEqual([tile(0, 0), tile(1, 0)])
  })

  it('merges the edits of one stroke into one undo step', () => {
    let env = envelope()
    let history = emptyHistory()
    for (const x of [0, 1, 2]) {
      const r = execute(env, history, setTiles, {
        cells: [{ x, y: 0 }],
        name: 'concrete',
        stroke: 4
      })
      if (!r.ok) throw new Error(r.message)
      ;({ envelope: env, history } = r)
    }
    expect(history.undo).toHaveLength(1)
    expect(history.undo[0]!.label).toBe('Place tiles')
    expect(bp(undo(env, history)!.envelope)['tiles']).toBeUndefined()
  })

  it('refuses fractional cells, an empty name, too many cells and a planner', () => {
    const fail = (result: ExecuteResult): string => (result.ok ? '' : result.message)
    expect(fail(run(envelope(), { cells: [{ x: 0.5, y: 0 }], name: 'concrete' }))).toMatch(/whole/)
    expect(fail(run(envelope(), { cells: [{ x: 0, y: 0 }], name: '' }))).toMatch(/Pick a tile/)
    const many = Array.from({ length: MAX_TILES_PER_EDIT + 1 }, (_, x) => ({ x, y: 0 }))
    expect(fail(run(envelope(), { cells: many, name: 'concrete' }))).toMatch(/At most/)
    const planner: BlueprintEnvelope = {
      deconstruction_planner: { item: 'deconstruction-planner', version: 0 }
    }
    const missing = execute(planner, emptyHistory(), setTiles, {
      cells: [{ x: 0, y: 0 }],
      name: 'concrete'
    })
    expect(fail(missing)).toMatch(/not a blueprint/)
  })
})

describe('tileRect and tileAt', () => {
  it('lists the cells between two corners in rows, either way round', () => {
    expect(tileRect({ x: 1.7, y: -0.2 }, { x: 0.1, y: 0.4 })).toEqual([
      { x: 0, y: -1 },
      { x: 1, y: -1 },
      { x: 0, y: 0 },
      { x: 1, y: 0 }
    ])
    expect(tileRect({ x: 0, y: 0 }, { x: 0, y: 0 })).toEqual([{ x: 0, y: 0 }])
  })

  it('refuses a rectangle larger than one edit may touch', () => {
    expect(tileRect({ x: 0, y: 0 }, { x: 1000, y: 1000 })).toBeNull()
  })

  it('finds the cell under a point', () => {
    expect(tileAt({ x: -0.5, y: 2.99 })).toEqual({ x: -1, y: 2 })
  })
})

describe('tileBrush and boxCells', () => {
  it('centres an odd brush on the cell under the point, an even one on the nearest corner', () => {
    expect(tileBrush({ x: 3.7, y: -0.2 }, 1)).toEqual({ left: 3, top: -1, right: 4, bottom: 0 })
    expect(tileBrush({ x: 3.7, y: 0.2 }, 3)).toEqual({ left: 2, top: -1, right: 5, bottom: 2 })
    expect(tileBrush({ x: 3.7, y: 0.2 }, 2)).toEqual({ left: 3, top: -1, right: 5, bottom: 1 })
  })

  it('lists the cells of a box in rows', () => {
    expect(boxCells({ left: 0, top: 0, right: 2, bottom: 2 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 }
    ])
  })
})

describe('mostUsedTile', () => {
  it('names the most used tile, the first of equals, or nothing', () => {
    const bp = (tiles: JsonObject[]): Blueprint =>
      ({ item: 'blueprint', tiles }) as unknown as Blueprint
    expect(mostUsedTile(bp([tile(0, 0, 'a'), tile(1, 0, 'b'), tile(2, 0, 'b')]))).toBe('b')
    expect(mostUsedTile(bp([tile(0, 0, 'a'), tile(1, 0, 'b')]))).toBe('a')
    expect(mostUsedTile(bp([]))).toBeUndefined()
  })
})
