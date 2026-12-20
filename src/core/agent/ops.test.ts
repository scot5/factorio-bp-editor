import { describe, expect, it } from 'vitest'
import { blueprintOf, powerDb } from '../analysis/test-db'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { emptyHistory, execute, undo } from '../edit'
import type { Blueprint, BlueprintEntity } from '../model'
import { dbPrototypeLookup, fallbackPrototypeLookup, type PrototypeLookup } from '../prototypes'
import {
  AGENT_OP,
  applyAgentOps,
  describeOp,
  opEntities,
  replaceItem,
  runOps,
  type AgentOp,
  type OpContext
} from './ops'

const lookup = dbPrototypeLookup(powerDb)
const ctx: OpContext = { db: powerDb, lookup }

function envelope(): BlueprintEnvelope {
  return {
    blueprint: blueprintOf([
      ['assembling-machine-3', 1.5, 1.5],
      ['inserter', 3.5, 0.5],
      ['small-electric-pole', 4.5, 1.5]
    ]) as unknown as JsonObject
  }
}

function entitiesOf(env: BlueprintEnvelope): BlueprintEntity[] {
  return ((env as { blueprint: Blueprint }).blueprint.entities ?? []) as BlueprintEntity[]
}

describe('AGENT_OP', () => {
  it('accepts every op and rejects malformed ones', () => {
    const ops: unknown[] = [
      { op: 'place', name: 'inserter', position: { x: 0.5, y: 0.5 }, direction: 4 },
      { op: 'delete', entities: [1] },
      { op: 'move', entities: [1], dx: 1, dy: 0 },
      { op: 'rotate', entities: [1], turn: 'cw' },
      { op: 'mirror', entities: [1], axis: 'vertical' },
      { op: 'set_recipe', entities: [1], recipe: null },
      { op: 'set_quality', entities: [1], quality: 'rare' },
      { op: 'set_modules', entities: [1], modules: [{ name: 'speed-module' }, null] },
      { op: 'set_property', entities: [1], key: 'bar', value: 3 },
      { op: 'set_tiles', area: { left: 0, top: 0, right: 2, bottom: 1 }, name: 'concrete' },
      { op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: null },
      { op: 'connect_wire', from: { entity: 1, connector: 1 }, to: { entity: 2, connector: 1 } },
      { op: 'disconnect_wire', from: { entity: 1, connector: 1 }, to: { entity: 2, connector: 1 } }
    ]
    for (const op of ops) expect(AGENT_OP.safeParse(op).success).toBe(true)
    expect(AGENT_OP.safeParse({ op: 'explode', entities: [1] }).success).toBe(false)
    expect(AGENT_OP.safeParse({ op: 'delete', entities: [] }).success).toBe(false)
    expect(AGENT_OP.safeParse({ op: 'move', entities: [1], dx: 0.5, dy: 0 }).success).toBe(false)
    expect(AGENT_OP.safeParse({ op: 'place', name: 'x', position: { x: 0 } }).success).toBe(false)
  })
})

describe('runOps', () => {
  it('applies ops in order and reports created entity_numbers', () => {
    const ops: AgentOp[] = [
      { op: 'place', name: 'inserter', position: { x: 3.5, y: 2.5 }, direction: 12 },
      { op: 'move', entities: [3], dx: 2, dy: 0 },
      { op: 'set_property', entities: [4], key: 'bar', value: 2 }
    ]
    const { envelope: after, results } = runOps(envelope(), ops, ctx)
    expect(results).toEqual([{ ok: true, created: 4 }, { ok: true }, { ok: true }])
    const list = entitiesOf(after)
    expect(list.find((e) => e.entity_number === 4)).toMatchObject({
      name: 'inserter',
      position: { x: 3.5, y: 2.5 },
      direction: 12,
      bar: 2
    })
    expect(list.find((e) => e.entity_number === 3)?.position).toEqual({ x: 6.5, y: 1.5 })
  })

  it('skips refused ops and keeps going', () => {
    const before = envelope()
    const { envelope: after, results } = runOps(
      before,
      [
        { op: 'delete', entities: [99] },
        { op: 'move', entities: [2], dx: 1, dy: 0 },
        { op: 'set_property', entities: [1], key: 'entity_number', value: 7 }
      ],
      ctx
    )
    expect(results[0]).toEqual({
      ok: false,
      error: expect.stringMatching(/entity_number 99.*query again/)
    })
    expect(results[1]).toEqual({ ok: true })
    expect(results[2]).toMatchObject({ ok: false })
    expect(entitiesOf(after)[1]?.position).toEqual({ x: 4.5, y: 0.5 })
    expect(entitiesOf(before)[1]?.position).toEqual({ x: 3.5, y: 0.5 }) // immutable
  })

  it('places with a recipe and quality, replacing what it lands on', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      [
        {
          op: 'place',
          name: 'assembling-machine-3',
          position: { x: 2.5, y: 1.5 },
          recipe: 'iron-gear-wheel',
          quality: 'rare'
        }
      ],
      ctx
    )
    expect(results[0]).toMatchObject({ ok: true, created: 4 })
    expect(entitiesOf(after).map((e) => e.entity_number)).toEqual([3, 4])
    expect(entitiesOf(after).at(-1)).toMatchObject({ recipe: 'iron-gear-wheel', quality: 'rare' })
  })

  it('places with other properties, and refuses keys that have their own field', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      [
        {
          op: 'place',
          name: 'inserter',
          position: { x: 6.5, y: 0.5 },
          direction: 4,
          properties: { use_filters: true, filters: [{ index: 1, name: 'coal' }] }
        },
        {
          op: 'place',
          name: 'inserter',
          position: { x: 7.5, y: 0.5 },
          properties: { direction: 8, recipe: 'x' }
        }
      ],
      ctx
    )
    expect(results[0]).toMatchObject({ ok: true, created: 4 })
    expect(entitiesOf(after).at(-1)).toMatchObject({
      entity_number: 4,
      direction: 4,
      use_filters: true,
      filters: [{ index: 1, name: 'coal' }]
    })
    expect(results[1]).toMatchObject({
      ok: false,
      error: "Set direction, recipe with the place op's own fields, not properties."
    })
    expect(entitiesOf(after)).toHaveLength(4)
  })

  it('sets the recipe on the same entity already at the spot, as the game builds nothing', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      [
        {
          op: 'place',
          name: 'assembling-machine-3',
          position: { x: 1.5, y: 1.5 },
          recipe: 'iron-gear-wheel'
        }
      ],
      ctx
    )
    expect(results[0]).toMatchObject({ ok: true, created: 1 })
    expect(entitiesOf(after)).toHaveLength(3)
    expect(entitiesOf(after)[0]).toMatchObject({ entity_number: 1, recipe: 'iron-gear-wheel' })
  })

  it('removes a property with null, deletes, rotates and wires', () => {
    const start = runOps(
      envelope(),
      [{ op: 'set_property', entities: [2], key: 'bar', value: 1 }],
      ctx
    )
    const { envelope: after, results } = runOps(
      start.envelope,
      [
        { op: 'set_property', entities: [2], key: 'bar', value: null },
        { op: 'rotate', entities: [2], turn: 'cw' },
        { op: 'connect_wire', from: { entity: 2, connector: 1 }, to: { entity: 3, connector: 1 } },
        { op: 'delete', entities: [1] }
      ],
      { ...ctx, db: null } // the small test DB has no wire connectors; without game data none are checked
    )
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }])
    const list = entitiesOf(after)
    expect(list.map((e) => e.entity_number)).toEqual([2, 3])
    expect(list[0]).not.toHaveProperty('bar')
    expect((after as { blueprint: Blueprint }).blueprint.wires).toEqual([[2, 1, 3, 1]])
  })
})

describe('set_tiles', () => {
  const tileCtx: OpContext = { ...ctx, db: { ...powerDb, tiles: ['concrete'] } }
  const tilesOf = (env: BlueprintEnvelope): unknown =>
    (env as { blueprint: Blueprint }).blueprint.tiles

  it('lays a tile on an area and removes it on cells', () => {
    const area = { left: 0, top: 0, right: 2, bottom: 2 }
    const laid = runOps(envelope(), [{ op: 'set_tiles', area, name: 'concrete' }], tileCtx)
    expect(laid.results).toEqual([{ ok: true }])
    expect(tilesOf(laid.envelope)).toHaveLength(4)
    const removed = runOps(
      laid.envelope,
      [{ op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: null }],
      tileCtx
    )
    expect(tilesOf(removed.envelope)).toHaveLength(3)
  })

  it('refuses an unknown tile with game data, both or neither of area and cells, and an empty area', () => {
    const refused = (op: AgentOp): string | undefined =>
      runOps(envelope(), [op], tileCtx).results[0]!.error
    expect(refused({ op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: 'lava' })).toBe(
      'Unknown tile lava.'
    )
    expect(refused({ op: 'set_tiles', name: 'concrete' })).toBe('Give area or cells (one of them).')
    expect(
      refused({
        op: 'set_tiles',
        area: { left: 0, top: 0, right: 1, bottom: 1 },
        cells: [],
        name: 'concrete'
      })
    ).toBe('Give area or cells (one of them).')
    expect(
      refused({ op: 'set_tiles', area: { left: 2, top: 0, right: 2, bottom: 1 }, name: 'concrete' })
    ).toBe('The area is empty.')
    // Without game data any name goes.
    const plain = runOps(envelope(), [{ op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: 'lava' }], {
      ...ctx,
      db: null
    })
    expect(plain.results[0]!.ok).toBe(true)
  })
})

describe('applyAgentOps', () => {
  it('applies all ops as one undo step', () => {
    const before = envelope()
    const result = execute(before, emptyHistory(), applyAgentOps, {
      ...ctx,
      label: 'Agent edits',
      ops: [
        { op: 'move', entities: [1], dx: 0, dy: 3 },
        { op: 'delete', entities: [3] }
      ]
    })
    if (!result.ok) throw new Error(result.message)
    expect(result.history.undo).toHaveLength(1)
    expect(result.history.undo[0]?.label).toBe('Agent edits')
    expect(entitiesOf(result.envelope)).toHaveLength(2)
    expect(undo(result.envelope, result.history)?.envelope).toEqual(before)
  })

  it('rejects the whole step when one op is refused', () => {
    const result = execute(envelope(), emptyHistory(), applyAgentOps, {
      ...ctx,
      label: 'x',
      ops: [
        { op: 'move', entities: [1], dx: 1, dy: 0 },
        { op: 'delete', entities: [42] }
      ]
    })
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/42/) })
  })
})

describe('replaceItem', () => {
  it('replaces the item and undoes back to the original', () => {
    const before = envelope()
    const item = { item: 'blueprint', label: 'New', version: 1 }
    const result = execute(before, emptyHistory(), replaceItem, {
      item,
      label: 'Replace'
    })
    if (!result.ok) throw new Error(result.message)
    expect(result.envelope).toEqual({ blueprint: item })
    expect(undo(result.envelope, result.history)?.envelope).toEqual(before)
  })

  it('drops the sub-blueprint links of the replaced blueprint, with a warning (11 § Instance)', () => {
    const instance = {
      id: 'i',
      source: 's',
      title: 'Unloader',
      placement: { turns: 0 as const, mirror: false, offset: { x: 0, y: 0 } },
      members: [],
      tiles: [],
      parameters: [],
      hash: 'h'
    }
    const links = { instances: [instance, { ...instance, id: 'j' }] }
    const item = { item: 'blueprint', label: 'New', version: 1 }
    const result = execute(
      envelope(),
      emptyHistory(),
      replaceItem,
      { item, label: 'Replace' },
      { links }
    )
    if (!result.ok) throw new Error(result.message)
    expect(result.links).toEqual({})
    expect(result.warnings).toEqual([
      'Removed 2 sub-blueprint links; the new blueprint has no link to them.'
    ])
    expect(undo(result.envelope, result.history, result.links)?.links).toEqual(links)
  })
})

describe('opEntities', () => {
  const ok = { ok: true }
  it('names the entities an applied op touches in the draft', () => {
    expect(
      opEntities(
        { op: 'place', name: 'inserter', position: { x: 0, y: 0 } },
        { ok: true, created: 7 }
      )
    ).toEqual([7])
    expect(opEntities({ op: 'place', name: 'inserter', position: { x: 0, y: 0 } }, ok)).toEqual([])
    expect(opEntities({ op: 'rotate', entities: [1, 2], turn: 'cw' }, ok)).toEqual([1, 2])
    expect(opEntities({ op: 'delete', entities: [3] }, ok)).toEqual([])
    expect(opEntities({ op: 'set_tiles', cells: [], name: null }, ok)).toEqual([])
    expect(
      opEntities(
        { op: 'connect_wire', from: { entity: 1, connector: 1 }, to: { entity: 4, connector: 1 } },
        ok
      )
    ).toEqual([1, 4])
  })

  it('names nothing for a refused or unknown result', () => {
    const op: AgentOp = { op: 'move', entities: [1], dx: 1, dy: 0 }
    expect(opEntities(op, { ok: false, error: 'no' })).toEqual([])
    expect(opEntities(op, undefined)).toEqual([])
  })
})

describe('describeOp', () => {
  it('describes ops briefly', () => {
    expect(
      describeOp({ op: 'place', name: 'inserter', position: { x: 1.5, y: 2.5 }, recipe: 'r' })
    ).toBe('Place inserter at 1.5, 2.5 (r)')
    expect(describeOp({ op: 'delete', entities: [4] })).toBe('Delete entity 4')
    expect(describeOp({ op: 'rotate', entities: [1, 2], turn: 'ccw' })).toBe(
      'Rotate 2 entities anticlockwise'
    )
    expect(describeOp({ op: 'set_recipe', entities: [1], recipe: null })).toBe(
      'Clear recipe of entity 1'
    )
    expect(
      describeOp({
        op: 'set_tiles',
        area: { left: -2, top: 0, right: 2, bottom: 3 },
        name: 'concrete'
      })
    ).toBe('Lay concrete on 4×3 at -2, 0')
    expect(describeOp({ op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: null })).toBe(
      'Remove tiles on 1 cell'
    )
  })
})

describe('proposalDiff', () => {
  it('counts and locates what the ops change', async () => {
    const { proposalDiff } = await import('./proposal')
    const before = envelope()
    const { envelope: after } = runOps(
      before,
      [
        { op: 'place', name: 'inserter', position: { x: 3.5, y: 2.5 } },
        { op: 'delete', entities: [3] },
        { op: 'set_property', entities: [1], key: 'recipe', value: 'iron-gear-wheel' }
      ],
      ctx
    )
    const bp = (e: BlueprintEnvelope): Blueprint => (e as { blueprint: Blueprint }).blueprint
    const diff = proposalDiff(bp(before), bp(after), lookup)
    expect(diff.counts).toMatchObject({ added: 1, removed: 1, changed: 1 })
    expect(diff.added).toEqual([2]) // the new inserter, after the delete
    expect(diff.changed).toEqual([0])
    expect(diff.removed).toEqual([{ left: 4, top: 1, right: 5, bottom: 2 }])
  })
})

describe('place_line and copy', () => {
  const noData: OpContext = { db: null, lookup: fallbackPrototypeLookup }
  const empty = (): BlueprintEnvelope => ({ blueprint: blueprintOf([]) as unknown as JsonObject })

  it('place_line lays a straight run facing the way it goes', () => {
    const op: AgentOp = {
      op: 'place_line',
      name: 'transport-belt',
      from: { x: 0.5, y: 0.5 },
      to: { x: 3.5, y: 0.5 }
    }
    expect(AGENT_OP.safeParse(op).success).toBe(true)
    const { envelope: out, results } = runOps(empty(), [op], noData)
    expect(results).toEqual([{ ok: true, created_entities: [1, 2, 3, 4] }])
    expect(entitiesOf(out).map((e) => [e.position.x, e.direction])).toEqual([
      [0.5, 4],
      [1.5, 4],
      [2.5, 4],
      [3.5, 4]
    ])
    expect(opEntities(op, results[0])).toEqual([1, 2, 3, 4])
    expect(describeOp(op)).toBe('Place transport-belt from 0.5, 0.5 to 3.5, 0.5')
  })

  it('place_line steps by the footprint, takes a direction and refuses a diagonal', () => {
    const { envelope: out } = runOps(
      empty(),
      [
        {
          op: 'place_line',
          name: 'assembling-machine-3',
          from: { x: 1.5, y: 1.5 },
          to: { x: 1.5, y: 7.5 },
          direction: 4
        }
      ],
      noData
    )
    expect(entitiesOf(out).map((e) => [e.position.y, e.direction])).toEqual([
      [1.5, 4],
      [4.5, 4],
      [7.5, 4]
    ])
    const diagonal = runOps(
      empty(),
      [{ op: 'place_line', name: 'pipe', from: { x: 0.5, y: 0.5 }, to: { x: 2.5, y: 2.5 } }],
      noData
    )
    expect(diagonal.results[0]).toMatchObject({ ok: false, error: /one row or column/ })
  })

  it('place_line keeps the footprint of a prototype that cannot rotate', () => {
    const wideLookup: PrototypeLookup = (name) =>
      name === 'wide-chest'
        ? { type: 'container', width: 3, height: 1, rotatable: false }
        : fallbackPrototypeLookup(name)
    const { envelope: out } = runOps(
      empty(),
      [{ op: 'place_line', name: 'wide-chest', from: { x: 1.5, y: 0.5 }, to: { x: 7.5, y: 0.5 } }],
      { db: null, lookup: wideLookup }
    )
    expect(entitiesOf(out).map((e) => [e.position.x, e.direction])).toEqual([
      [1.5, undefined],
      [4.5, undefined],
      [7.5, undefined]
    ])
  })

  it('copy repeats entities with the wires among them', () => {
    const wired: BlueprintEnvelope = {
      blueprint: blueprintOf(
        [
          ['assembling-machine-3', 1.5, 1.5],
          ['inserter', 3.5, 0.5],
          ['small-electric-pole', 4.5, 1.5]
        ],
        { wires: [[2, 1, 3, 1]] }
      ) as unknown as JsonObject
    }
    const op: AgentOp = { op: 'copy', entities: [2, 3], dx: 0, dy: 4, count: 2 }
    const { envelope: out, results } = runOps(wired, [op], ctx)
    expect(results).toEqual([{ ok: true, created_entities: [4, 5, 6, 7] }])
    const list = entitiesOf(out)
    expect(list.slice(3).map((e) => [e.name, e.position.x, e.position.y])).toEqual([
      ['inserter', 3.5, 4.5],
      ['small-electric-pole', 4.5, 5.5],
      ['inserter', 3.5, 8.5],
      ['small-electric-pole', 4.5, 9.5]
    ])
    expect((out as { blueprint: Blueprint }).blueprint.wires).toEqual([
      [2, 1, 3, 1],
      [4, 1, 5, 1],
      [6, 1, 7, 1]
    ])
    expect(describeOp(op)).toBe('Copy 2 entities 2 times by 0, 4')
    expect(
      runOps(wired, [{ op: 'copy', entities: [2], dx: 0, dy: 0 }], ctx).results[0]
    ).toMatchObject({
      ok: false
    })
  })
})
