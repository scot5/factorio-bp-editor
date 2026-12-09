import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { layoutEntity, type BlueprintEntity, type WireEnd } from '../model'
import {
  buildPrototypeDb,
  dbPrototypeLookup,
  fallbackPrototypeLookup,
  type PrototypeDb
} from '../prototypes'
import type { Command } from './command'
import { emptyHistory, execute, undo, type ExecuteResult } from './history'
import { placeEntity } from './place'

type ExecuteSuccess = Extract<ExecuteResult, { ok: true }>
import {
  connectPoles,
  connectWire,
  disconnectWire,
  hasWire,
  pickConnector,
  removeWires,
  wireConnectors,
  wireTuple
} from './wires'

type Vecs = Record<string, [number, number]>
const point = (wire: Vecs): { wire: Vecs; shadow: Vecs } => ({ wire, shadow: wire })
/** Points for the 4 directions: red at (x, y) and green at (-x, y) facing north, turned clockwise. */
const turn = ([x, y]: [number, number], quarter: number): [number, number] =>
  quarter === 0 ? [x, y] : turn([-y + 0, x], quarter - 1)
const turns = (x: number, y: number): ReturnType<typeof point>[] =>
  [0, 1, 2, 3].map((q) => point({ red: turn([x, y], q), green: turn([-x, y], q) }))
const box = (w: number): number[][] => [
  [-w / 2 + 0.1, -w / 2 + 0.1],
  [w / 2 - 0.1, w / 2 - 0.1]
]

/** A 2.1.25-shaped excerpt: poles, a chest, a decider combinator, a power switch and a wall. */
const db: PrototypeDb = buildPrototypeDb(
  {
    'electric-pole': {
      'small-electric-pole': {
        name: 'small-electric-pole',
        collision_box: box(1),
        maximum_wire_distance: 7.5,
        supply_area_distance: 2.5,
        connection_points: [point({ copper: [0, -2.5], red: [0.4, -2.5], green: [-0.4, -2.5] })]
      }
    },
    container: {
      'iron-chest': {
        name: 'iron-chest',
        collision_box: box(1),
        circuit_wire_max_distance: 9,
        circuit_connector: { points: point({ red: [0.3, 0.2], green: [0.4, 0.4] }) }
      }
    },
    'decider-combinator': {
      'decider-combinator': {
        name: 'decider-combinator',
        collision_box: [
          [-0.35, -0.85],
          [0.35, 0.85]
        ],
        circuit_wire_max_distance: 9,
        // N, E, S, W: the input at the back, the output at the front.
        input_connection_points: turns(-0.25, 0.5),
        output_connection_points: turns(-0.25, -0.65)
      }
    },
    'power-switch': {
      'power-switch': {
        name: 'power-switch',
        collision_box: box(2),
        circuit_wire_max_distance: 9,
        circuit_wire_connection_point: point({ red: [-0.5, 0.9], green: [-0.75, 0.9] }),
        left_wire_connection_point: point({ copper: [-0.8, -0.9] }),
        right_wire_connection_point: point({ copper: [0.9, -0.9] })
      }
    },
    wall: { 'stone-wall': { name: 'stone-wall', collision_box: box(1) } }
  },
  { gameVersion: '2.1.25', mods: [] }
)
const lookup = dbPrototypeLookup(db)

const pole = (n: number, x: number, y = 0.5): BlueprintEntity => ({
  entity_number: n,
  name: 'small-electric-pole',
  position: { x, y }
})

function envelope(entities: BlueprintEntity[], extra: JsonObject = {}): BlueprintEnvelope {
  return {
    blueprint: { icons: [], entities, ...extra, item: 'blueprint', version: 1 }
  } as unknown as BlueprintEnvelope
}

const bp = (env: BlueprintEnvelope): JsonObject => env['blueprint'] as JsonObject

function run<A>(
  env: BlueprintEnvelope,
  command: Command<A>,
  args: A
): ReturnType<typeof execute<A>> {
  return execute(env, emptyHistory(), command, args, { activePath: [] })
}

function ok<A>(env: BlueprintEnvelope, command: Command<A>, args: A): ExecuteSuccess {
  const result = run(env, command, args)
  if (!result.ok) throw new Error(result.message)
  return result
}

const end = (entity: number, connector: number): WireEnd => ({ entity, connector })

describe('wireConnectors', () => {
  it('reads the connectors from the wire points', () => {
    expect(wireConnectors(db, lookup, 'small-electric-pole')).toEqual({
      red: [1],
      green: [2],
      copper: [5]
    })
    expect(wireConnectors(db, lookup, 'decider-combinator')).toEqual({
      red: [1, 3],
      green: [2, 4],
      copper: []
    })
    expect(wireConnectors(db, lookup, 'power-switch')).toEqual({
      red: [1],
      green: [2],
      copper: [5, 6]
    })
    expect(wireConnectors(db, lookup, 'iron-chest').copper).toEqual([])
    expect(wireConnectors(db, lookup, 'stone-wall')).toEqual({ red: [], green: [], copper: [] })
  })

  it('falls back to the type without game data', () => {
    const fb = fallbackPrototypeLookup
    expect(wireConnectors(null, fb, 'medium-electric-pole').copper).toEqual([5])
    expect(wireConnectors(null, fb, 'arithmetic-combinator').red).toEqual([1, 3])
    expect(wireConnectors(null, fb, 'power-switch').copper).toEqual([5, 6])
    expect(wireConnectors(null, fb, 'iron-chest')).toEqual({ red: [1], green: [2], copper: [] })
  })
})

describe('pickConnector', () => {
  const decider = layoutEntity(
    { entity_number: 1, name: 'decider-combinator', position: { x: 0.5, y: 1 } },
    0,
    lookup('decider-combinator')
  )

  it('picks the combinator input or output nearest to the click', () => {
    expect(pickConnector(db, lookup, decider, 'red', { x: 0.5, y: 1.6 })).toBe(1)
    expect(pickConnector(db, lookup, decider, 'red', { x: 0.5, y: 0.3 })).toBe(3)
    expect(pickConnector(db, lookup, decider, 'green', { x: 0.5, y: 0.3 })).toBe(4)
    expect(pickConnector(db, lookup, decider, 'copper', { x: 0.5, y: 1 })).toBeNull()
  })

  it('follows the entity direction', () => {
    // Facing south, the output is at the bottom.
    const south = layoutEntity({ ...decider.entity, direction: 8 }, 0, lookup('decider-combinator'))
    expect(pickConnector(db, lookup, south, 'red', { x: 0.5, y: 1.6 })).toBe(3)
  })

  it('picks the power switch side', () => {
    const ps = layoutEntity(
      { entity_number: 1, name: 'power-switch', position: { x: 1, y: 1 } },
      0,
      lookup('power-switch')
    )
    expect(pickConnector(db, lookup, ps, 'copper', { x: 0.2, y: 0.5 })).toBe(5)
    expect(pickConnector(db, lookup, ps, 'copper', { x: 1.8, y: 0.5 })).toBe(6)
  })
})

describe('wireTuple', () => {
  it('puts the lower entity_number, then connector, first (as the game does)', () => {
    expect(wireTuple(end(7, 1), end(3, 1))).toEqual([3, 1, 7, 1])
    expect(wireTuple(end(4, 3), end(4, 1))).toEqual([4, 1, 4, 3])
  })
})

describe('connectWire', () => {
  const chest = (n: number, x: number): BlueprintEntity => ({
    entity_number: n,
    name: 'iron-chest',
    position: { x, y: 0.5 }
  })

  it('adds a wire after entities, in order, and undo removes the key again', () => {
    const env = envelope([pole(1, 0.5), pole(2, 5.5)])
    const result = ok(env, connectWire, { path: [], a: end(2, 5), b: end(1, 5), db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([[1, 5, 2, 5]])
    expect(Object.keys(bp(result.envelope))).toEqual([
      'icons',
      'entities',
      'wires',
      'item',
      'version'
    ])
    expect(result.warnings).toEqual([])
    expect(result.history.undo.at(-1)?.label).toBe('Connect copper wire')
    const back = undo(result.envelope, result.history)
    expect(back?.envelope).toEqual(env)
  })

  it('puts wires after schedules and before tiles, also when item comes first', () => {
    const env = {
      blueprint: {
        item: 'blueprint',
        entities: [pole(1, 0.5), pole(2, 2.5)],
        schedules: [],
        tiles: [],
        version: 1
      }
    } as unknown as BlueprintEnvelope
    const result = ok(env, connectWire, { path: [], a: end(1, 5), b: end(2, 5), db, lookup })
    expect(Object.keys(bp(result.envelope))).toEqual([
      'item',
      'entities',
      'schedules',
      'wires',
      'tiles',
      'version'
    ])
  })

  it('appends to an existing list and ignores a wire that exists either way round', () => {
    const env = envelope([pole(1, 0.5), pole(2, 2.5), chest(3, 3.5)], { wires: [[1, 5, 2, 5]] })
    const again = ok(env, connectWire, { path: [], a: end(2, 5), b: end(1, 5), db, lookup })
    expect(again.changed).toBe(false)
    const red = ok(env, connectWire, { path: [], a: end(3, 1), b: end(2, 1), db, lookup })
    expect(bp(red.envelope)['wires']).toEqual([
      [1, 5, 2, 5],
      [2, 1, 3, 1]
    ])
  })

  it('connects a combinator input to its own output', () => {
    const env = envelope([
      { entity_number: 1, name: 'decider-combinator', position: { x: 0.5, y: 1 } }
    ])
    const result = ok(env, connectWire, { path: [], a: end(1, 4), b: end(1, 2), db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([[1, 2, 1, 4]])
  })

  it('warns when the wire is longer than the shorter reach, and still connects', () => {
    const env = envelope([pole(1, 0.5), pole(2, 9.5)])
    const result = ok(env, connectWire, { path: [], a: end(1, 5), b: end(2, 5), db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([[1, 5, 2, 5]])
    expect(result.warnings).toEqual([
      'Wire small-electric-pole – small-electric-pole is 9 tiles long; reach is 7.5.'
    ])
    // Without game data there is no reach check.
    const blind = ok(env, connectWire, {
      path: [],
      a: end(1, 5),
      b: end(2, 5),
      db: null,
      lookup: fallbackPrototypeLookup
    })
    expect(blind.warnings).toEqual([])
  })

  it('rejects mixed colours, missing connectors, missing entities and self wires', () => {
    const env = envelope([pole(1, 0.5), chest(2, 1.5), pole(3, 2.5)])
    const message = (a: WireEnd, b: WireEnd): string | null => {
      const result = run(env, connectWire, { path: [], a, b, db, lookup })
      return result.ok ? null : result.message
    }
    expect(message(end(1, 1), end(3, 2))).toMatch(/same colour/)
    expect(message(end(1, 5), end(2, 5))).toBe('iron-chest has no copper wire connector there.')
    expect(message(end(1, 3), end(3, 3))).toBe(
      'small-electric-pole has no red wire connector there.'
    )
    expect(message(end(1, 1), end(9, 1))).toMatch(/no longer exists/)
    expect(message(end(1, 1), end(1, 1))).toMatch(/two different ends/)
    const ps = envelope([{ entity_number: 1, name: 'power-switch', position: { x: 1, y: 1 } }])
    const self = run(ps, connectWire, { path: [], a: end(1, 5), b: end(1, 6), db, lookup })
    expect(self.ok).toBe(false)
  })
})

describe('disconnectWire and removeWires', () => {
  const wires = [
    [1, 5, 2, 5],
    [1, 1, 2, 1],
    [2, 5, 3, 5],
    [2, 2, 3, 2]
  ]
  const env = envelope([pole(1, 0.5), pole(2, 2.5), pole(3, 4.5)], { wires })

  it('removes one wire, given either way round', () => {
    const result = ok(env, disconnectWire, { path: [], a: end(2, 1), b: end(1, 1) })
    expect(bp(result.envelope)['wires']).toEqual([wires[0], wires[2], wires[3]])
    expect(result.history.undo.at(-1)?.label).toBe('Disconnect red wire')
    expect(ok(env, disconnectWire, { path: [], a: end(1, 2), b: end(2, 2) }).changed).toBe(false)
  })

  it('removes the wires of an entity, by colour', () => {
    const copper = ok(env, removeWires, { path: [], entities: [2], color: 'copper' })
    expect(bp(copper.envelope)['wires']).toEqual([wires[1], wires[3]])
    expect(copper.history.undo.at(-1)?.label).toBe('Remove copper wires')
    const all = ok(env, removeWires, { path: [], entities: [1, 3] })
    expect(bp(all.envelope)['wires']).toBeUndefined()
    const back = undo(all.envelope, all.history)
    expect(back?.envelope).toEqual(env)
    expect(Object.keys(bp(back!.envelope))).toEqual(Object.keys(bp(env)))
  })

  it('hasWire matches either way round', () => {
    expect(hasWire(bp(env), end(2, 5), end(1, 5))).toBe(true)
    expect(hasWire(bp(env), end(1, 5), end(3, 5))).toBe(false)
  })
})

describe('connectPoles', () => {
  it('joins the poles with the fewest, shortest wires in reach', () => {
    // A row 5 apart: each pole reaches its neighbours (5) but not the next one (10).
    const env = envelope([pole(1, 0.5), pole(2, 5.5), pole(3, 10.5), pole(4, 15.5)])
    const result = ok(env, connectPoles, { path: [], indexes: [0, 1, 2, 3], db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([
      [1, 5, 2, 5],
      [2, 5, 3, 5],
      [3, 5, 4, 5]
    ])
    expect(result.history.undo.at(-1)?.label).toBe('Connect poles')
  })

  it('makes no triangles and skips poles already joined, also through others', () => {
    // 1–2–3 in a triangle within reach; 1 and 3 are joined through pole 4, outside the selection.
    const env = envelope([pole(1, 0.5), pole(2, 3.5), pole(3, 1.5, 3.5), pole(4, 0.5, 6.5)], {
      wires: [
        [1, 5, 4, 5],
        [3, 5, 4, 5]
      ]
    })
    const result = ok(env, connectPoles, { path: [], indexes: [0, 1, 2], db, lookup })
    const added = (bp(result.envelope)['wires'] as unknown[]).slice(2)
    expect(added).toHaveLength(1)
    expect(added[0]).toEqual([1, 5, 2, 5])
  })

  it('leaves poles out of reach unconnected, and ignores other entities', () => {
    const env = envelope([
      pole(1, 0.5),
      pole(2, 20.5),
      pole(3, 25.5),
      { entity_number: 4, name: 'iron-chest', position: { x: 1.5, y: 0.5 } }
    ])
    const result = ok(env, connectPoles, { path: [], indexes: [0, 1, 2, 3], db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([[2, 5, 3, 5]])
  })

  it('joins a pole exactly at the reach', () => {
    const reach = db.entities['small-electric-pole']!.stats!.maxWireDistance!
    const env = envelope([pole(1, 0.5), pole(2, 0.5 + reach)])
    const result = ok(env, connectPoles, { path: [], indexes: [0, 1], db, lookup })
    expect(bp(result.envelope)['wires']).toEqual([[1, 5, 2, 5]])
  })

  it('joins a large grid with one wire per pole but one, between neighbours', () => {
    const side = 40
    const poles = Array.from({ length: side * side }, (_, i) =>
      pole(i + 1, (i % side) * 5 + 0.5, Math.floor(i / side) * 5 + 0.5)
    )
    const env = envelope(poles)
    const indexes = poles.map((_, i) => i)
    const result = ok(env, connectPoles, { path: [], indexes, db, lookup })
    const added = bp(result.envelope)['wires'] as [number, number, number, number][]
    expect(added).toHaveLength(side * side - 1)
    for (const [a, , b] of added) expect([1, side]).toContain(Math.abs(a - b))
  })

  it('says so when everything is connected already, and rejects without poles or game data', () => {
    const env = envelope([pole(1, 0.5), pole(2, 2.5)], { wires: [[1, 5, 2, 5]] })
    const same = ok(env, connectPoles, { path: [], indexes: [0, 1], db, lookup })
    expect(same.changed).toBe(false)
    expect(same.warnings).toEqual(['The selected poles are already connected.'])
    expect(run(env, connectPoles, { path: [], indexes: [0], db, lookup }).ok).toBe(false)
    expect(
      run(env, connectPoles, {
        path: [],
        indexes: [0, 1],
        db: null,
        lookup: fallbackPrototypeLookup
      }).ok
    ).toBe(false)
  })
})

describe('placing a pole with connect', () => {
  const place = (env: BlueprintEnvelope, x: number, connect = true): ExecuteSuccess =>
    ok(env, placeEntity, {
      path: [],
      name: 'small-electric-pole',
      point: { x, y: 0.5 },
      direction: 0,
      lookup,
      db,
      connect
    })

  it('wires the new pole to the nearest pole of each network in reach, in the same step', () => {
    // 1 and 2 are joined; 3 is a network of its own. The new pole at 4.5 reaches all three.
    const env = envelope([pole(1, 0.5), pole(2, 2.5), pole(3, 7.5)], { wires: [[1, 5, 2, 5]] })
    const result = place(env, 4.5)
    expect(bp(result.envelope)['wires']).toEqual([
      [1, 5, 2, 5],
      [2, 5, 4, 5],
      [3, 5, 4, 5]
    ])
    expect(result.history.undo).toHaveLength(1)
  })

  it('adds nothing out of reach, for other entities, or without connect', () => {
    const env = envelope([pole(1, 0.5)])
    expect(bp(place(env, 20.5).envelope)['wires']).toBeUndefined()
    expect(bp(place(env, 2.5, false).envelope)['wires']).toBeUndefined()
    const chest = ok(env, placeEntity, {
      path: [],
      name: 'iron-chest',
      point: { x: 1.5, y: 0.5 },
      direction: 0,
      lookup,
      db,
      connect: true
    })
    expect(bp(chest.envelope)['wires']).toBeUndefined()
  })
})
