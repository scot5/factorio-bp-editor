import { describe, expect, it } from 'vitest'
import { replaceItem, runOps } from '../agent/ops'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import type { Blueprint, BlueprintEntity, BlueprintTile } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import { lockedMembers, materialise, orientPoint, type Instance, type Materialised } from '../subbp'
import { pasteEntities } from './clipboard'
import type { Command } from './command'
import { deleteEntities, moveEntities } from './entities'
import { emptyHistory, execute, undo, type History } from './history'
import { copy, replaceEntity, setEntityProperty } from './properties'
import { NO_LINKS, type DocumentLinks, type StateCommand } from './state'
import {
  detachInstances,
  placeInstance,
  type RelinkChoices,
  syncInstances,
  type SyncInstancesArgs,
  transformInstances,
  type InstanceTransform
} from './subbp'
import { setTiles } from './tiles'
import { connectWire } from './wires'

/** Sub-blueprint commands and locking (docs/spec/11-sub-blueprints.md § Updating, § Locking). */

const lookup = fallbackPrototypeLookup

interface Doc {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
  warnings: string[]
}

function run<A>(doc: Doc, command: Command<A> | StateCommand<A>, args: A): Doc {
  const result = execute(doc.envelope, doc.history, command, args, { links: doc.links })
  if (!result.ok) throw new Error(result.message)
  return { ...result, warnings: result.warnings }
}

function refused<A>(doc: Doc, command: Command<A> | StateCommand<A>, args: A): string {
  const result = execute(doc.envelope, doc.history, command, args, { links: doc.links })
  if (result.ok) throw new Error('The edit was not refused.')
  return result.message
}

/** A small source: a combinator wired to a pole, an inserter, and one tile. */
function source(): JsonObject {
  return {
    entities: [
      { entity_number: 1, name: 'constant-combinator', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 1.5, y: 0.5 } },
      { entity_number: 3, name: 'inserter', position: { x: 2.5, y: 0.5 }, direction: 4 }
    ],
    wires: [[1, 1, 2, 1]],
    tiles: [{ name: 'stone-path', position: { x: 0, y: 0 } }],
    item: 'blueprint',
    label: 'Unloader',
    version: 562954250027018
  }
}

/** The source with every position moved, as a re-export from the game re-centres it. */
function moved(blueprint: JsonObject, dx: number, dy: number): JsonObject {
  const out = copy(blueprint)
  for (const e of out['entities'] as unknown as BlueprintEntity[]) {
    e.position.x += dx
    e.position.y += dy
  }
  for (const t of (out['tiles'] ?? []) as unknown as BlueprintTile[]) {
    t.position.x += dx
    t.position.y += dy
  }
  return out
}

const made = (blueprint: JsonObject, title = 'Unloader'): Materialised =>
  materialise({ title, blueprint })

function start(): Doc {
  return {
    envelope: {
      blueprint: {
        entities: [{ entity_number: 7, name: 'small-electric-pole', position: { x: 8.5, y: 0.5 } }],
        item: 'blueprint',
        version: 562954250027018
      }
    },
    links: NO_LINKS,
    history: emptyHistory(),
    warnings: []
  }
}

function placed(doc = start(), materialised = made(source()), offset = { x: 10, y: 0 }): Doc {
  return run(doc, placeInstance, {
    id: 'i1',
    source: 'src-a',
    title: 'Unloader',
    materialised,
    placement: { turns: 0, mirror: false, offset },
    lookup
  })
}

const blueprint = (doc: Doc): JsonObject => doc.envelope['blueprint'] as JsonObject
const entities = (doc: Doc): BlueprintEntity[] =>
  (blueprint(doc)['entities'] ?? []) as unknown as BlueprintEntity[]
const wires = (doc: Doc): number[][] => (blueprint(doc)['wires'] ?? []) as number[][]
const tiles = (doc: Doc): BlueprintTile[] =>
  (blueprint(doc)['tiles'] ?? []) as unknown as BlueprintTile[]
const instance = (doc: Doc, id = 'i1'): Instance => doc.links.instances!.find((i) => i.id === id)!
const entity = (doc: Doc, n: number): BlueprintEntity =>
  entities(doc).find((e) => e.entity_number === n)!
const indexOf = (doc: Doc, n: number): number =>
  entities(doc).findIndex((e) => e.entity_number === n)
const memberIndexes = (doc: Doc, id = 'i1'): number[] =>
  instance(doc, id).members.map((m) => indexOf(doc, m.entity))

function sync(doc: Doc, materialised: Materialised, sourceId = 'src-a', title = 'Unloader'): Doc {
  return run(doc, syncInstances, {
    updates: [{ id: 'i1', source: sourceId }],
    sources: { [sourceId]: { title, materialised } },
    lookup,
    swap: sourceId !== 'src-a'
  })
}

/** A pole with a combinator under it, wired: placed so its pole lands on Unloader's. */
function edge(extra: (string | number)[][] = [], wired = true): JsonObject {
  return {
    entities: [
      { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'constant-combinator', position: { x: 0.5, y: 1.5 } },
      ...extra.map(([n, name, y]) => ({ entity_number: n, name, position: { x: 0.5, y } }))
    ],
    ...(wired ? { wires: [[1, 1, 2, 1]] } : {}),
    item: 'blueprint',
    label: 'Edge',
    version: 562954250027018
  } as unknown as JsonObject
}

/** Unloader (i1) at x 10, and Edge (i2) at x 11 with its pole on Unloader's pole (9). */
function edged(): Doc {
  return run(placed(), placeInstance, {
    id: 'i2',
    source: 'src-b',
    title: 'Edge',
    materialised: made(edge(), 'Edge'),
    placement: { turns: 0, mirror: false, offset: { x: 11, y: 0 } },
    lookup
  })
}

const syncArgs = (materialised: Materialised, id = 'i2'): SyncInstancesArgs => ({
  updates: [{ id, source: 'src-b' }],
  sources: { 'src-b': { title: 'Edge', materialised } },
  lookup
})

/** Every member sits where the placement puts its source position. */
function expectPlaced(doc: Doc, id = 'i1'): void {
  const { placement, members } = instance(doc, id)
  for (const m of members) {
    const p = orientPoint(m.at, placement)
    expect(entity(doc, m.entity).position).toEqual({
      x: p.x + placement.offset.x,
      y: p.y + placement.offset.y
    })
  }
}

describe('placeInstance', () => {
  it('places the source and records the instance in the links', () => {
    const doc = placed()
    expect(entities(doc).map((e) => e.entity_number)).toEqual([7, 8, 9, 10])
    expect(instance(doc).members.map((m) => m.entity)).toEqual([8, 9, 10])
    expect(instance(doc).tiles).toEqual([{ x: 10, y: 0 }])
    expect(wires(doc)).toEqual([[8, 1, 9, 1]])
    expectPlaced(doc)
    expect(doc.history.undo.at(-1)!.label).toBe('Place Unloader')
  })

  it('undoes the entities and the record together', () => {
    const doc = placed()
    const back = undo(doc.envelope, doc.history, doc.links)!
    expect(back.links).toEqual({})
    expect((back.envelope['blueprint'] as JsonObject)['entities']).toHaveLength(1)
  })

  it('refuses an id that is already placed', () => {
    const doc = placed()
    const message = refused(doc, placeInstance, {
      id: 'i1',
      source: 'src-a',
      title: 'Unloader',
      materialised: made(source()),
      placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
      lookup
    })
    expect(message).toMatch(/already placed/)
  })
})

describe('locking', () => {
  const lock = 'Part of sub-blueprint Unloader. Edit the source, or detach it.'

  it('refuses property edits, moves and deletes of members', () => {
    const doc = placed()
    const member = [indexOf(doc, 9)]
    expect(refused(doc, setEntityProperty, { indexes: member, lookup, key: 'x', value: 1 })).toBe(
      lock
    )
    expect(refused(doc, moveEntities, { indexes: member, lookup, dx: 1, dy: 0 })).toBe(lock)
    expect(refused(doc, deleteEntities, { indexes: member, lookup })).toBe(lock)
    // Even every member: whole instances go through transformInstances.
    expect(refused(doc, moveEntities, { indexes: memberIndexes(doc), lookup, dx: 1, dy: 0 })).toBe(
      lock
    )
  })

  it('allows edits to the parent’s own entities', () => {
    const doc = placed()
    const next = run(doc, moveEntities, { indexes: [indexOf(doc, 7)], lookup, dx: 0, dy: 2 })
    expect(entity(next, 7).position).toEqual({ x: 8.5, y: 2.5 })
    const deleted = run(next, deleteEntities, { indexes: [indexOf(next, 7)], lookup })
    expect(entities(deleted)).toHaveLength(3)
  })

  it('refuses a wire between two members, and allows one to an outside entity', () => {
    const doc = placed()
    const inner = {
      a: { entity: 8, connector: 2 },
      b: { entity: 9, connector: 2 },
      db: null,
      lookup
    }
    expect(refused(doc, connectWire, inner)).toBe(lock)
    const outer = { ...inner, a: { entity: 7, connector: 2 } }
    expect(wires(run(doc, connectWire, outer))).toContainEqual([7, 2, 9, 2])
  })

  it('refuses tile edits on the instance’s cells', () => {
    const doc = placed()
    expect(refused(doc, setTiles, { cells: [{ x: 10, y: 0 }], name: 'concrete' })).toBe(lock)
    expect(refused(doc, setTiles, { cells: [{ x: 10, y: 0 }], name: null })).toBe(lock)
    expect(tiles(run(doc, setTiles, { cells: [{ x: 3, y: 3 }], name: 'concrete' }))).toHaveLength(2)
  })

  it('refuses a Raw JSON edit of a member', () => {
    const doc = placed()
    const index = indexOf(doc, 9)
    const message = refused(doc, replaceEntity, {
      index,
      entity: { ...entity(doc, 9), name: 'medium-electric-pole' }
    })
    expect(message).toBe(lock)
  })

  it('keeps a member a paste lands on, and refuses replacing it without the locked list', () => {
    const doc = placed()
    const clip = {
      entities: [{ entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } }],
      item: 'blueprint'
    } as unknown as Blueprint
    const args = { clip, offset: { x: 10, y: 0 }, lookup }
    expect(refused(doc, pasteEntities, args)).toBe(lock)
    const locked = lockedMembers(doc.links.instances! ?? [])
    const result = execute(
      doc.envelope,
      doc.history,
      pasteEntities,
      { ...args, locked },
      {
        links: doc.links
      }
    )
    expect(result).toMatchObject({
      ok: true,
      changed: false,
      warnings: ['Kept 1 entity of sub-blueprint Unloader; the new one there was left out.']
    })
  })

  it('places an instance over entities of the parent, replacing them', () => {
    const own = start()
    own.envelope = {
      blueprint: {
        entities: [
          { entity_number: 1, name: 'iron-chest', position: { x: 10.5, y: 0.5 } },
          { entity_number: 2, name: 'iron-chest', position: { x: 11.5, y: 0.5 } },
          { entity_number: 7, name: 'small-electric-pole', position: { x: 8.5, y: 0.5 } }
        ],
        wires: [
          [1, 1, 2, 1],
          [1, 2, 7, 2]
        ],
        item: 'blueprint',
        version: 562954250027018
      }
    }
    const doc = placed(own)
    expect(entities(doc).map((e) => [e.entity_number, e.name])).toEqual([
      [7, 'small-electric-pole'],
      [8, 'constant-combinator'],
      [9, 'small-electric-pole'],
      [10, 'inserter']
    ])
    // The wire between the two replaced chests goes; the one to the pole moves to the combinator.
    expect(wires(doc)).toEqual([
      [7, 2, 8, 2],
      [8, 1, 9, 1]
    ])
    expect(instance(doc).members.map((m) => m.entity)).toEqual([8, 9, 10])
  })

  it('places an instance over a member of another: keeps the member and wires to it', () => {
    const doc = edged()
    expect(entities(doc).map((e) => [e.entity_number, e.name])).toEqual([
      [7, 'small-electric-pole'],
      [8, 'constant-combinator'],
      [9, 'small-electric-pole'],
      [10, 'inserter'],
      [11, 'constant-combinator']
    ])
    expect(wires(doc)).toEqual([
      [8, 1, 9, 1],
      [9, 1, 11, 1]
    ])
    expect(instance(doc, 'i2').members.map((m) => m.entity)).toEqual([11])
    expect(instance(doc, 'i2').shared).toEqual([{ src: 1, entity: 9 }])
    expect(instance(doc, 'i1').members.map((m) => m.entity)).toEqual([8, 9, 10])
    expect(instance(doc, 'i1').shared).toBeUndefined()
    expect(doc.warnings).toContain(
      'Kept 1 entity of sub-blueprint Unloader; the new one there was left out.'
    )
  })

  it('refuses agent ops on members, op by op', () => {
    const doc = placed()
    const { results } = runOps(
      doc.envelope,
      [
        { op: 'set_property', entities: [9], key: 'x', value: 1 },
        { op: 'move', entities: [7], dx: 0, dy: 1 }
      ],
      { db: null, lookup },
      doc.links
    )
    expect(results.map((r) => r.ok)).toEqual([false, true])
    expect(results[0]!.error).toBe(lock)
  })

  it('lets everything through once the instance is detached', () => {
    const doc = run(placed(), detachInstances, { ids: ['i1'] })
    expect(doc.links).toEqual({})
    const next = run(doc, deleteEntities, { indexes: [indexOf(doc, 9)], lookup })
    expect(entities(next)).toHaveLength(3)
    expect(doc.history.undo.at(-1)!.label).toBe('Detach sub-blueprint')
    const back = undo(doc.envelope, doc.history, doc.links)!
    expect(back.links.instances).toHaveLength(1)
  })
})

describe('syncInstances', () => {
  it('changes nothing for an unchanged source', () => {
    const doc = placed()
    const result = execute(
      doc.envelope,
      doc.history,
      syncInstances,
      {
        updates: [{ id: 'i1', source: 'src-a' }],
        sources: { 'src-a': { title: 'Unloader', materialised: made(source()) } },
        lookup
      },
      { links: doc.links }
    )
    expect(result).toMatchObject({ ok: true, changed: false })
  })

  it('keeps matched entities in place with their numbers, removes and adds the rest', () => {
    const doc = placed()
    const next = source()
    const list = next['entities'] as unknown as BlueprintEntity[]
    list[2] = {
      entity_number: 3,
      name: 'fast-inserter',
      position: { x: 2.5, y: 0.5 },
      direction: 4
    }
    list.splice(1, 1) // the pole goes, with its wire
    list.push({ entity_number: 4, name: 'iron-chest', position: { x: 0.5, y: 1.5 } })
    next['wires'] = []
    const after = sync(doc, made(next))
    expect(entities(after).map((e) => [e.entity_number, e.name])).toEqual([
      [7, 'small-electric-pole'],
      [8, 'constant-combinator'],
      [10, 'fast-inserter'],
      [11, 'iron-chest']
    ])
    expect(wires(after)).toEqual([])
    expect(instance(after).members.map((m) => [m.entity, m.src])).toEqual([
      [8, 1],
      [10, 3],
      [11, 4]
    ])
    expectPlaced(after)
    expect(after.history.undo.at(-1)!.label).toBe('Update sub-blueprint')
  })

  it('keeps unchanged entities in place when the source was re-centred', () => {
    const doc = placed()
    const after = sync(doc, made(moved(source(), -3, 2)))
    expect(entities(after)).toEqual(entities(doc))
    expect(tiles(after)).toEqual(tiles(doc))
    expect(instance(after).placement.offset).toEqual({ x: 13, y: -2 })
    expectPlaced(after)
  })

  it('keeps unchanged entities in place when the source grew on one side', () => {
    const doc = placed()
    const grown = moved(source(), 2, 0)
    ;(grown['entities'] as unknown as BlueprintEntity[]).unshift({
      entity_number: 9,
      name: 'iron-chest',
      position: { x: 0.5, y: 0.5 }
    })
    const after = sync(doc, made(grown))
    for (const n of [8, 9, 10]) expect(entity(after, n)).toEqual(entity(doc, n))
    // It lands on the parent's own pole and replaces it, as placing does.
    expect(entity(after, 11)).toMatchObject({ name: 'iron-chest', position: { x: 8.5, y: 0.5 } })
    expect(entity(after, 7)).toBeUndefined()
    expect(after.warnings).toEqual([])
    expectPlaced(after)
  })

  it('keeps wires to outside entities on matched members, and drops the others with a warning', () => {
    let doc = placed()
    doc = run(doc, connectWire, {
      a: { entity: 7, connector: 1 },
      b: { entity: 9, connector: 1 },
      db: null,
      lookup
    })
    doc = run(doc, connectWire, {
      a: { entity: 7, connector: 2 },
      b: { entity: 8, connector: 2 },
      db: null,
      lookup
    })
    const next = source()
    ;(next['entities'] as unknown as BlueprintEntity[]).splice(1, 1)
    next['wires'] = []
    const after = sync(doc, made(next))
    expect(wires(after)).toEqual([[7, 2, 8, 2]])
    expect(after.warnings).toContain('Dropped 1 wire to entities no longer in Unloader.')
  })

  it('swaps to another source, keeping the placement and outside wires', () => {
    let doc = placed()
    doc = run(doc, connectWire, {
      a: { entity: 7, connector: 1 },
      b: { entity: 9, connector: 1 },
      db: null,
      lookup
    })
    const copper = source()
    ;(copper['entities'] as unknown as BlueprintEntity[])[2]!.name = 'long-handed-inserter'
    const after = sync(doc, made(copper, 'Copper'), 'src-b', 'Copper')
    expect(instance(after)).toMatchObject({ source: 'src-b', title: 'Copper' })
    expect(entity(after, 10).name).toBe('long-handed-inserter')
    expect(wires(after)).toContainEqual([7, 1, 9, 1])
    expect(after.history.undo.at(-1)!.label).toBe('Swap to Copper')
  })

  it('refuses an empty source', () => {
    const empty = { ...source(), entities: [], wires: [], tiles: [] }
    const doc = placed()
    expect(() => sync(doc, made(empty))).toThrow(/Unloader is empty/)
  })

  it('is one undo step', () => {
    const doc = placed()
    const next = source()
    ;(next['entities'] as unknown as BlueprintEntity[]).pop()
    const after = sync(doc, made(next))
    const back = undo(after.envelope, after.history, after.links)!
    expect(back.envelope).toEqual(doc.envelope)
    expect(back.links).toEqual(doc.links)
  })

  it('shares placeholders, updates its own entries and leaves the parent’s', () => {
    const withParameters = (limit: string, extra = false): JsonObject => {
      const b = source()
      ;(b['entities'] as JsonObject[])[0]!['control_behavior'] = {
        sections: {
          sections: [{ index: 1, filters: [{ index: 1, name: 'parameter-0', count: 1 }] }]
        }
      }
      b['parameters'] = [
        { type: 'id', name: 'Provide', id: 'parameter-0' },
        { type: 'number', number: limit, name: 'Max' },
        ...(extra ? [{ type: 'number', number: '7', name: 'Extra' }] : [])
      ]
      return b
    }
    const host = start()
    blueprint(host)['parameters'] = [{ type: 'id', name: 'Own', id: 'parameter-0' }]
    const doc = placed(host, made(withParameters('3')))
    // parameter-0 is the parent's own: shared, and never the instance's to change.
    expect(instance(doc).entries).toEqual(['name:Max'])
    const after = sync(doc, made(withParameters('4', true)))
    expect(blueprint(after)['parameters']).toEqual([
      { type: 'id', name: 'Own', id: 'parameter-0' },
      { type: 'number', number: '4', name: 'Max' },
      { type: 'number', number: '7', name: 'Extra' }
    ])
    expect(instance(after).entries).toEqual(['name:Max', 'name:Extra'])
    // The member's filter still names the parent's parameter-0.
    expect(JSON.stringify(entity(after, instance(after).members[0]!.entity))).toContain(
      'parameter-0'
    )
    // An entry no instance needs any more goes; the parent's own stays.
    const plain = sync(after, made(source()))
    expect(blueprint(plain)['parameters']).toEqual([{ type: 'id', name: 'Own', id: 'parameter-0' }])
  })

  it('leaves an entry another instance still needs', () => {
    const withLimit = (limit: string): JsonObject => ({
      ...source(),
      parameters: [{ type: 'number', number: limit, name: 'Max' }]
    })
    const one = placed(start(), made(withLimit('3')))
    const two = run(one, placeInstance, {
      id: 'i2',
      source: 'src-a',
      title: 'Unloader',
      materialised: made(withLimit('3')),
      placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
      lookup
    })
    expect(blueprint(two)['parameters']).toEqual([{ type: 'number', number: '3', name: 'Max' }])
    const after = sync(two, made(source()))
    expect(blueprint(after)['parameters']).toEqual([{ type: 'number', number: '3', name: 'Max' }])
  })

  it('moves a record from before build step 7 back to the source’s placeholders', () => {
    const withParameter = (): JsonObject => {
      const b = source()
      ;(b['entities'] as JsonObject[])[0]!['control_behavior'] = {
        sections: {
          sections: [{ index: 1, filters: [{ index: 1, name: 'parameter-0', count: 1 }] }]
        }
      }
      b['parameters'] = [{ type: 'id', name: 'Provide', id: 'parameter-0' }]
      return b
    }
    const doc = placed(start(), made(withParameter()))
    // As the old code left it: renumbered to parameter-1, with a prefixed entry.
    const old: Doc = {
      ...doc,
      envelope: {
        blueprint: {
          ...blueprint(doc),
          entities: JSON.parse(
            JSON.stringify(blueprint(doc)['entities']).replaceAll('parameter-0', 'parameter-1')
          ) as JsonObject[],
          parameters: [
            { type: 'id', name: 'Own', id: 'parameter-0' },
            { type: 'id', name: 'Unloader: Provide', id: 'parameter-1' }
          ]
        }
      },
      links: {
        instances: [
          {
            ...(JSON.parse(JSON.stringify(instance(doc))) as Instance),
            parameters: [{ from: 'parameter-0', to: 'parameter-1' }],
            entries: undefined
          } as unknown as Instance
        ]
      }
    }
    delete (old.links.instances! as unknown as JsonObject[])[0]!['entries']
    const next = withParameter()
    ;(next['entities'] as JsonObject[])[2]!['direction'] = 8
    const after = sync(old, made(next))
    expect(blueprint(after)['parameters']).toEqual([{ type: 'id', name: 'Own', id: 'parameter-0' }])
    expect(JSON.stringify(blueprint(after)['entities'])).not.toContain('parameter-1')
    expect(instance(after).parameters).toEqual([])
  })
})

describe('transformInstances', () => {
  const transform = (doc: Doc, t: InstanceTransform, indexes = memberIndexes(doc)): Doc =>
    run(doc, transformInstances, { indexes, lookup, transform: t })

  const cases: [string, InstanceTransform[]][] = [
    ['move', [{ kind: 'move', dx: 3, dy: -2 }]],
    ['rotate', [{ kind: 'rotate', turn: 'cw' }]],
    [
      'rotate twice',
      [
        { kind: 'rotate', turn: 'cw' },
        { kind: 'rotate', turn: 'cw' }
      ]
    ],
    ['rotate ccw', [{ kind: 'rotate', turn: 'ccw' }]],
    ['mirror', [{ kind: 'mirror', axis: 'horizontal' }]],
    ['mirror vertically', [{ kind: 'mirror', axis: 'vertical' }]],
    [
      'mirror, then rotate',
      [
        { kind: 'mirror', axis: 'horizontal' },
        { kind: 'rotate', turn: 'cw' }
      ]
    ]
  ]

  it.each(cases)('%s: the placement follows, and an update changes nothing', (_, steps) => {
    let doc = placed()
    for (const t of steps) doc = transform(doc, t)
    expectPlaced(doc)
    const [tile] = tiles(doc)
    expect(instance(doc).tiles).toEqual([{ x: tile!.position.x, y: tile!.position.y }])
    const result = execute(
      doc.envelope,
      doc.history,
      syncInstances,
      {
        updates: [{ id: 'i1', source: 'src-a' }],
        sources: { 'src-a': { title: 'Unloader', materialised: made(source()) } },
        lookup
      },
      { links: doc.links }
    )
    expect(result).toMatchObject({ ok: true, changed: false })
  })

  it('takes the parent’s own entities along', () => {
    const doc = placed()
    const after = transform(doc, { kind: 'rotate', turn: 'cw' }, [
      indexOf(doc, 7),
      ...memberIndexes(doc)
    ])
    expect(entity(after, 7).position).not.toEqual(entity(doc, 7).position)
    expectPlaced(after)
  })

  it('refuses a selection with only some members', () => {
    const doc = placed()
    const message = refused(doc, transformInstances, {
      indexes: memberIndexes(doc).slice(1),
      lookup,
      transform: { kind: 'move', dx: 1, dy: 0 }
    })
    expect(message).toBe('Part of sub-blueprint Unloader. Edit the source, or detach it.')
  })

  it('deletes whole instances with their record and tiles, in one undo step', () => {
    const doc = placed()
    const after = transform(doc, { kind: 'delete' })
    expect(entities(after).map((e) => e.entity_number)).toEqual([7])
    expect(blueprint(after)['tiles']).toBeUndefined()
    expect(blueprint(after)['wires']).toBeUndefined()
    expect(after.links).toEqual({})
    const back = undo(after.envelope, after.history, after.links)!
    expect(back.envelope).toEqual(doc.envelope)
    expect(back.links).toEqual(doc.links)
  })

  /** The source with a placeholder filter on its combinator and the given entries. */
  const withEntries = (entries: JsonObject[]): JsonObject => {
    const b = source()
    ;(b['entities'] as JsonObject[])[0]!['control_behavior'] = {
      sections: {
        sections: [{ index: 1, filters: [{ index: 1, name: 'parameter-0', count: 1 }] }]
      }
    }
    b['parameters'] = entries
    return b
  }
  const provide = { type: 'id', name: 'Provide', id: 'parameter-0' }
  const stack = { type: 'number', number: '50', name: 'Stack', variable: 'ts' }

  it('deletes the entries only the deleted instances held, in the same undo step', () => {
    const host = start()
    const own = { type: 'number', number: '9', name: 'Own' }
    blueprint(host)['parameters'] = [own]
    const doc = placed(host, made(withEntries([provide, stack])))
    expect(blueprint(doc)['parameters']).toEqual([own, provide, stack])
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toEqual([own])
    const back = undo(after.envelope, after.history, after.links)!
    expect(back.envelope).toEqual(doc.envelope)
  })

  it('removes the list it made when the parent had none', () => {
    const doc = placed(start(), made(withEntries([provide])))
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toBeUndefined()
  })

  it('keeps entries another instance holds', () => {
    const one = placed(start(), made(withEntries([provide, stack])))
    const two = run(one, placeInstance, {
      id: 'i2',
      source: 'src-a',
      title: 'Unloader',
      materialised: made(withEntries([provide, stack])),
      placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
      lookup
    })
    const after = transform(two, { kind: 'delete' }, memberIndexes(two, 'i1'))
    expect(blueprint(after)['parameters']).toEqual([provide, stack])
  })

  it('keeps entries the parent still uses', () => {
    const doc = placed(start(), made(withEntries([provide, stack])))
    // A plain copy of the combinator still names parameter-0.
    const member = entity(doc, instance(doc).members[0]!.entity)
    const clip = {
      entities: [{ ...copy(member as unknown as JsonObject), entity_number: 1 }],
      item: 'blueprint'
    } as unknown as Blueprint
    const pasted = run(doc, pasteEntities, { clip, offset: { x: 0, y: 5 }, lookup })
    const after = transform(pasted, { kind: 'delete' }, memberIndexes(pasted))
    expect(blueprint(after)['parameters']).toEqual([provide])
  })

  it('keeps an entry a formula left in the list reads', () => {
    const host = start()
    const own = { type: 'number', number: '200', name: 'Wagon', formula: '4*ts+p0_s' }
    blueprint(host)['parameters'] = [own]
    const doc = placed(host, made(withEntries([provide, stack])))
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toEqual([own, provide, stack])
  })

  it('keeps what a kept formula reads, through the chain', () => {
    // The parent's Wagon reads ts; ts (the instance's) reads p0_s, so parameter-0 stays too.
    const host = start()
    const own = { type: 'number', number: '200', name: 'Wagon', formula: '4*ts' }
    blueprint(host)['parameters'] = [own]
    const chained = { ...stack, formula: 'p0_s' }
    const extra = { type: 'number', number: '7', name: 'Extra', variable: 'x' }
    const doc = placed(host, made(withEntries([provide, chained, extra])))
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toEqual([own, provide, chained])
  })

  it('keeps every name a formula the parser cannot read mentions', () => {
    const host = start()
    const own = { type: 'number', number: '100', name: 'Cap', formula: 'min(ts,100)' }
    blueprint(host)['parameters'] = [own]
    const doc = placed(host, made(withEntries([provide, stack])))
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toEqual([own, stack])
  })

  it('keeps the placeholder a kept entry names in ingredient-of', () => {
    const host = start()
    const own = {
      type: 'id',
      name: 'Ingredient',
      id: 'parameter-1',
      'ingredient-of': 'parameter-0'
    }
    blueprint(host)['parameters'] = [own]
    const doc = placed(host, made(withEntries([provide])))
    const after = transform(doc, { kind: 'delete' })
    expect(blueprint(after)['parameters']).toEqual([own, provide])
  })

  it('makes detached entries the parent’s, so deleting another instance keeps them', () => {
    const one = placed(start(), made(withEntries([provide, stack])))
    const two = run(one, placeInstance, {
      id: 'i2',
      source: 'src-a',
      title: 'Unloader',
      materialised: made(withEntries([provide, stack])),
      placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
      lookup
    })
    expect(instance(two, 'i2').entries).toEqual(['id:parameter-0', 'variable:ts'])
    const detached = run(two, detachInstances, { ids: ['i1'] })
    expect(instance(detached, 'i2').entries).toEqual([])
    const after = transform(detached, { kind: 'delete' }, memberIndexes(detached, 'i2'))
    expect(blueprint(after)['parameters']).toEqual([provide, stack])
  })

  it('keeps the entries when the instance is detached', () => {
    const doc = placed(start(), made(withEntries([provide, stack])))
    const after = run(doc, detachInstances, { ids: ['i1'] })
    expect(blueprint(after)['parameters']).toEqual([provide, stack])
  })

  it('works like the entity command on a selection without instances', () => {
    const doc = placed()
    const after = transform(doc, { kind: 'move', dx: 0, dy: 1 }, [indexOf(doc, 7)])
    expect(entity(after, 7).position).toEqual({ x: 8.5, y: 1.5 })
    expect(after.history.undo.at(-1)!.label).toBe('Move entity')
  })
})

describe('review fixes', () => {
  const update = (doc: Doc, args: Partial<Parameters<typeof syncInstances.run>[1]>): string =>
    refused(doc, syncInstances, {
      updates: [{ id: 'i1', source: 'src-a' }],
      sources: { 'src-a': { title: 'Unloader', materialised: made(source()) } },
      lookup,
      ...args
    })

  it('refuses an instance listed twice, and a source that is not loaded', () => {
    const doc = placed()
    const twice = [
      { id: 'i1', source: 'src-a' },
      { id: 'i1', source: 'src-a' }
    ]
    expect(update(doc, { updates: twice })).toMatch(/listed twice/)
    expect(update(doc, { updates: [{ id: 'i1', source: 'toString' }], sources: {} })).toMatch(
      /not loaded/
    )
  })

  it('locks instances whose id holds a |', () => {
    const doc = run(start(), placeInstance, {
      id: 'a|b',
      source: 'src-a',
      title: 'Unloader',
      materialised: made(source()),
      placement: { turns: 0, mirror: false, offset: { x: 10, y: 0 } },
      lookup
    })
    const inner = {
      a: { entity: 8, connector: 2 },
      b: { entity: 9, connector: 2 },
      db: null,
      lookup
    }
    expect(refused(doc, connectWire, inner)).toMatch(/Part of sub-blueprint/)
  })

  it('moves by zero without a change, and refuses moving tiles onto another instance', () => {
    let doc = placed()
    const zero = execute(
      doc.envelope,
      doc.history,
      transformInstances,
      { indexes: memberIndexes(doc), lookup, transform: { kind: 'move', dx: 0, dy: 0 } },
      { links: doc.links }
    )
    expect(zero).toMatchObject({ ok: true, changed: false })
    doc = run(doc, placeInstance, {
      id: 'i2',
      source: 'src-a',
      title: 'Second',
      materialised: made(source()),
      placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
      lookup
    })
    const message = refused(doc, transformInstances, {
      indexes: memberIndexes(doc),
      lookup,
      transform: { kind: 'move', dx: 10, dy: 0 }
    })
    expect(message).toBe('Part of sub-blueprint Second. Edit the source, or detach it.')
  })

  it('moves and deletes an instance of tiles only, by id', () => {
    const floor = { tiles: [{ name: 'concrete', position: { x: 0, y: 0 } }], item: 'blueprint' }
    let doc = placed(start(), made(floor))
    doc = run(doc, transformInstances, {
      indexes: [],
      ids: ['i1'],
      lookup,
      transform: { kind: 'move', dx: 2, dy: 3 }
    })
    expect(tiles(doc)).toEqual([{ name: 'concrete', position: { x: 12, y: 3 } }])
    expect(instance(doc).placement.offset).toEqual({ x: 12, y: 3 })
    expect(doc.history.undo.at(-1)!.label).toBe('Move sub-blueprint')
    doc = run(doc, transformInstances, {
      indexes: [],
      ids: ['i1'],
      lookup,
      transform: { kind: 'delete' }
    })
    expect(blueprint(doc)['tiles']).toBeUndefined()
    expect(doc.links).toEqual({})
  })

  it('replaces a tile whose data changed', () => {
    const doc = placed()
    const next = source()
    ;(next['tiles'] as JsonObject[])[0]!['extra'] = 1
    expect(tiles(sync(doc, made(next)))[0]).toMatchObject({ extra: 1 })
  })
})

describe('updating over other instances', () => {
  it('changes nothing for an unchanged source that shares a member', () => {
    const doc = edged()
    const result = execute(
      doc.envelope,
      doc.history,
      syncInstances,
      syncArgs(made(edge(), 'Edge')),
      {
        links: doc.links
      }
    )
    expect(result).toMatchObject({ ok: true, changed: false, warnings: [] })
  })

  it('wires new source entities to the shared member, without adding it again', () => {
    const grown = edge([[3, 'constant-combinator', 2.5]])
    ;(grown['wires'] as unknown as number[][]).push([1, 2, 3, 2])
    const doc = run(edged(), syncInstances, syncArgs(made(grown, 'Edge')))
    expect(entities(doc).map((e) => e.entity_number)).toEqual([7, 8, 9, 10, 11, 12])
    expect(wires(doc)).toEqual([
      [8, 1, 9, 1],
      [9, 1, 11, 1],
      [9, 2, 12, 2]
    ])
    expect(instance(doc, 'i2').members.map((m) => m.entity)).toEqual([11, 12])
    expect(instance(doc, 'i2').shared).toEqual([{ src: 1, entity: 9 }])
    expect(doc.warnings).toEqual([])
  })

  it('removes a wire to the shared member that the source no longer has', () => {
    const doc = run(edged(), syncInstances, syncArgs(made(edge([], false), 'Edge')))
    expect(wires(doc)).toEqual([[8, 1, 9, 1]])
    expect(entities(doc)).toHaveLength(5)
  })

  it('replaces an entity of the parent that a new entity lands on, moving its wires', () => {
    // Detached, Unloader's entities are the parent's own: Edge's pole now replaces pole 9.
    const doc = run(run(edged(), detachInstances, { ids: ['i1'] }), syncInstances, {
      ...syncArgs(made(edge(), 'Edge')),
      updates: [{ id: 'i2', source: 'src-b' }]
    })
    expect(entities(doc).map((e) => [e.entity_number, e.name])).toEqual([
      [7, 'small-electric-pole'],
      [8, 'constant-combinator'],
      [10, 'inserter'],
      [11, 'constant-combinator'],
      [12, 'small-electric-pole']
    ])
    expect(wires(doc)).toEqual([
      [8, 1, 12, 1],
      [11, 1, 12, 1]
    ])
    expect(instance(doc, 'i2').members.map((m) => m.entity)).toEqual([12, 11])
    expect(instance(doc, 'i2').shared).toBeUndefined()
  })

  it('no longer shares a member once the source does not land on it', () => {
    const doc = edged()
    const turned = run(doc, syncInstances, {
      ...syncArgs(made(edge(), 'Edge')),
      // The combinator now sits above the pole, and the pole beside Unloader's.
      sources: {
        'src-b': {
          title: 'Edge',
          materialised: made(
            {
              ...edge(),
              entities: [
                { entity_number: 1, name: 'small-electric-pole', position: { x: 0.5, y: -1.5 } },
                { entity_number: 2, name: 'constant-combinator', position: { x: 0.5, y: 1.5 } }
              ]
            } as unknown as JsonObject,
            'Edge'
          )
        }
      }
    })
    expect(instance(turned, 'i2').shared).toBeUndefined()
    expect(entity(turned, 12)).toMatchObject({ name: 'small-electric-pole' })
    expect(wires(turned)).toEqual([
      [8, 1, 9, 1],
      [11, 1, 12, 1]
    ])
  })
})

describe('replaceItem keeps sub-blueprint links (11 § Replacing the parent)', () => {
  /** The parent as the game re-exports it: re-centred, renumbered from 101 in reverse order. */
  function reexported(doc: Doc, dx = -3, dy = 2): JsonObject {
    const out = moved(blueprint(doc), dx, dy)
    const list = out['entities'] as unknown as BlueprintEntity[]
    const numbers = new Map(list.map((e, i) => [e.entity_number, 100 + list.length - i]))
    for (const e of list) e.entity_number = numbers.get(e.entity_number)!
    list.reverse()
    out['wires'] = wires(doc).map(([a, ca, b, cb]) => [
      numbers.get(a!)!,
      ca!,
      numbers.get(b!)!,
      cb!
    ])
    return out
  }
  const replace = (doc: Doc, item: JsonObject, choices?: RelinkChoices): Doc =>
    run(doc, replaceItem, { item, label: 'Replace from string', ...choices })
  const restore: RelinkChoices = {
    choices: { i1: 'restore' },
    sources: { 'src-a': { title: 'Unloader', materialised: made(source()) } },
    lookup
  }
  /** A re-export without the inserter, and the combinator turned. */
  function edited(doc: Doc): JsonObject {
    const item = reexported(doc, 0, 0)
    const list = item['entities'] as unknown as BlueprintEntity[]
    list.splice(
      list.findIndex((e) => e.name === 'inserter'),
      1
    )
    list.find((e) => e.name === 'constant-combinator')!.direction = 4
    return item
  }
  const named = (doc: Doc, name: string): BlueprintEntity[] =>
    entities(doc).filter((e) => e.name === name)

  it('re-finds the members in a re-centred, renumbered re-export', () => {
    const before = placed()
    const after = replace(before, reexported(before))
    expect(after.warnings).toEqual([])
    const old = instance(before)
    const now = instance(after)
    expect(now.placement.offset).toEqual({ x: old.placement.offset.x - 3, y: 2 })
    expect(now.members.map((m) => entity(after, m.entity).name)).toEqual(
      old.members.map((m) => m.name)
    )
    expect(now.tiles).toEqual(old.tiles.map((t) => ({ x: t.x - 3, y: t.y + 2 })))
    expectPlaced(after)
    // An update from the unchanged source finds nothing to do.
    const synced = run(after, syncInstances, {
      updates: [{ id: 'i1', source: 'src-a' }],
      sources: { 'src-a': { title: 'Unloader', materialised: made(source()) } },
      lookup
    })
    expect(synced.history.undo).toHaveLength(after.history.undo.length)
  })

  it('unmarks an instance changed in the game when there is no choice, with a warning', () => {
    const before = placed()
    const after = replace(before, edited(before))
    expect(after.warnings).toEqual([
      'Unmarked Unloader: 1 part removed and 1 part changed in the game.'
    ])
    expect(after.links).toEqual({})
    expect(entities(after)).toHaveLength(entities(before).length - 1)
  })

  it('unmarks on the unmark choice, keeping the entities as they are', () => {
    const before = placed()
    const after = replace(before, edited(before), { choices: { i1: 'unmark' } })
    expect(after.warnings).toEqual([])
    expect(after.links).toEqual({})
    expect(named(after, 'constant-combinator')[0]!.direction).toBe(4)
  })

  it('re-adds in full: removed and changed parts come back from the source, in one step', () => {
    const before = placed()
    const after = replace(before, edited(before), restore)
    expect(after.warnings).toEqual([])
    expect(named(after, 'inserter')).toHaveLength(1)
    expect(named(after, 'constant-combinator')[0]!.direction).toBeUndefined()
    expect(instance(after).placement).toEqual(instance(before).placement)
    expect(instance(after).members).toHaveLength(3)
    expectPlaced(after)
    expect(after.history.undo).toHaveLength(before.history.undo.length + 1)
    const back = undo(after.envelope, after.history, after.links)!
    expect(back.envelope).toEqual(before.envelope)
    expect(back.links).toEqual(before.links)
  })

  it('re-adds an upgraded member as the source has it, without moving the instance', () => {
    const before = placed()
    const item = reexported(before, 0, 0)
    const list = item['entities'] as unknown as BlueprintEntity[]
    list.find((e) => e.name === 'inserter')!.name = 'fast-inserter'
    // Without a choice it is unmarked: the upgrade counts as a change.
    expect(replace(before, item, { lookup }).warnings).toEqual([
      'Unmarked Unloader: 1 part changed in the game.'
    ])
    const after = replace(before, item, restore)
    expect(instance(after).placement).toEqual(instance(before).placement)
    expect(named(after, 'inserter')).toHaveLength(1)
    expect(named(after, 'fast-inserter')).toHaveLength(0)
    expectPlaced(after)
  })

  it('refuses a re-add when an entity stands where the sub-blueprint builds', () => {
    const before = placed()
    const item = edited(before)
    const list = item['entities'] as unknown as BlueprintEntity[]
    list.push({ entity_number: 200, name: 'wooden-chest', position: { x: 12.5, y: 0.5 } })
    expect(refused(before, replaceItem, { item, label: 'Replace', ...restore })).toBe(
      'wooden-chest at 12.5, 0.5 stands where Unloader builds inserter.'
    )
    // Unmarking it is still possible.
    expect(replace(before, item, { choices: { i1: 'unmark' } }).links).toEqual({})
  })

  it('takes over a shared entity when its instance is unmarked', () => {
    const before = edged()
    const item = reexported(before, 0, 0)
    const list = item['entities'] as unknown as BlueprintEntity[]
    // A part of each instance is turned; their shared pole is as it was.
    for (const e of list) if (e.name === 'constant-combinator') e.direction = 4
    const args: RelinkChoices = {
      choices: { i1: 'unmark', i2: 'restore' },
      sources: { 'src-b': { title: 'Edge', materialised: made(edge(), 'Edge') } },
      lookup
    }
    const after = replace(before, item, args)
    expect(after.links.instances!.map((i) => i.id)).toEqual(['i2'])
    expect(entities(after)).toHaveLength(entities(before).length)
    expect(instance(after, 'i2').shared).toBeUndefined()
    expect(instance(after, 'i2').members.map((m) => entity(after, m.entity).name)).toEqual([
      'small-electric-pole',
      'constant-combinator'
    ])
    expectPlaced(after, 'i2')
    // The pole stays the same entity, with the unmarked instance's wire to it.
    expect(wires(after)).toHaveLength(2)

    // Another entity at that spot still blocks.
    list.find((e) => e.name === 'small-electric-pole' && e.position.x === 11.5)!.name =
      'medium-electric-pole'
    expect(refused(before, replaceItem, { item, label: 'Replace', ...args })).toBe(
      'medium-electric-pole at 11.5, 0.5 stands where Edge builds small-electric-pole.'
    )
  })

  it('takes a shared entity over once, keeping it shared by the other instances', () => {
    const third = (choice: NonNullable<RelinkChoices['choices']>): Doc => {
      // i3 is Edge again on the same pole, with its combinator above it.
      const up = edge()
      const combinator = (up['entities'] as unknown as BlueprintEntity[])[1]!
      combinator.position.y = -0.5
      const before = run(edged(), placeInstance, {
        id: 'i3',
        source: 'src-c',
        title: 'Up',
        materialised: made(up, 'Up'),
        placement: { turns: 0, mirror: false, offset: { x: 11, y: 0 } },
        lookup
      })
      expect(instance(before, 'i3').shared).toEqual([{ src: 1, entity: 9 }])
      const item = reexported(before, 0, 0)
      for (const e of item['entities'] as unknown as BlueprintEntity[])
        if (e.name === 'constant-combinator' && (choice['i3'] || e.position.y !== -0.5))
          e.direction = 4
      return replace(before, item, {
        choices: choice,
        sources: {
          'src-b': { title: 'Edge', materialised: made(edge(), 'Edge') },
          'src-c': { title: 'Up', materialised: made(up, 'Up') }
        },
        lookup
      })
    }
    const cases: NonNullable<RelinkChoices['choices']>[] = [
      { i1: 'unmark', i2: 'restore' },
      { i1: 'unmark', i2: 'restore', i3: 'restore' }
    ]
    for (const choice of cases) {
      const after = third(choice)
      const poles = named(after, 'small-electric-pole').filter((e) => e.position.x === 11.5)
      expect(poles).toHaveLength(1)
      const pole = poles[0]!.entity_number
      expect(instance(after, 'i2').members.map((m) => m.entity)).toContain(pole)
      expect(instance(after, 'i3').shared).toEqual([{ src: 1, entity: pole }])
      expect(instance(after, 'i3').members).toHaveLength(1)
      expect(wires(after)).toHaveLength(3)
    }
  })

  it('aligns by tiles when the parent has no entities', () => {
    const tilesOnly: JsonObject = {
      tiles: [
        { name: 'stone-path', position: { x: 0, y: 0 } },
        { name: 'concrete', position: { x: 1, y: 0 } }
      ],
      item: 'blueprint',
      label: 'Floor',
      version: 562954250027018
    }
    const doc: Doc = {
      ...start(),
      envelope: { blueprint: { item: 'blueprint', version: 562954250027018 } }
    }
    const before = placed(doc, made(tilesOnly))
    const item = copy(blueprint(before))
    for (const t of item['tiles'] as unknown as BlueprintTile[]) {
      t.position.x -= 3
      t.position.y += 2
    }
    const after = replace(before, item)
    expect(after.warnings).toEqual([])
    expect(instance(after).placement.offset).toEqual({ x: 7, y: 2 })
    expect(instance(after).tiles).toEqual(
      instance(before).tiles.map((t) => ({ x: t.x - 3, y: t.y + 2 }))
    )
  })

  it('drops an instance with nothing left in the new blueprint, and undoes back to the links', () => {
    const before = placed()
    const item = { item: 'blueprint', label: 'Other', version: 562954250027018 }
    const after = replace(before, item)
    expect(after.links).toEqual({})
    expect(after.warnings).toEqual([
      'Removed 1 sub-blueprint link; the new blueprint has no link to them.'
    ])
    expect(undo(after.envelope, after.history, after.links)?.links).toEqual(before.links)
  })
})
