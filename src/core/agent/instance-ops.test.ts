import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { emptyHistory, execute, undo, type DocumentLinks } from '../edit'
import type { LibraryEntry, LibraryIndex } from '../library'
import type { Blueprint, BlueprintEntity } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import { materialise, type SyncSource } from '../subbp'
import { VARIANT_VERSION } from '../variants'
import { ownParameters, type PlaceInstanceOp } from './instance-ops'
import {
  AGENT_OP,
  applyAgentOps,
  describeOp,
  opEntities,
  runOps,
  type AgentOp,
  type OpContext
} from './ops'

/** Agent ops on whole sub-blueprint instances (docs/spec/07-agent-acp.md § Write tools). */

const lookup = fallbackPrototypeLookup

const UNLOADER = '00000000-0000-4000-8000-000000000001'
const IRON = '00000000-0000-4000-8000-000000000002'
const OTHER = '00000000-0000-4000-8000-000000000003'
const STATION = '00000000-0000-4000-8000-000000000004'
const PARENT = '00000000-0000-4000-8000-000000000005'

/** A small source: a combinator wired to a pole, an inserter, and one tile. */
function unloader(extra = false): JsonObject {
  return {
    entities: [
      { entity_number: 1, name: 'constant-combinator', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 1.5, y: 0.5 } },
      { entity_number: 3, name: 'inserter', position: { x: 2.5, y: 0.5 }, direction: 4 },
      ...(extra ? [{ entity_number: 4, name: 'wooden-chest', position: { x: 3.5, y: 0.5 } }] : [])
    ],
    wires: [[1, 1, 2, 1]],
    tiles: [{ name: 'stone-path', position: { x: 0, y: 0 } }],
    item: 'blueprint',
    label: 'Unloader',
    version: 562954250027018
  }
}

/** A train stop whose limit is a number parameter. */
function station(): JsonObject {
  return {
    entities: [
      {
        entity_number: 1,
        name: 'train-stop',
        position: { x: 1, y: 1 },
        station: '[item=parameter-0] Load',
        manual_trains_limit: 3
      }
    ],
    item: 'blueprint',
    parameters: [
      { type: 'id', name: 'Item', id: 'parameter-0' },
      { type: 'number', number: '3', name: 'Max Trains' }
    ],
    version: 562954250027018
  }
}

const source = (title: string, blueprint: JsonObject): SyncSource => ({
  title,
  materialised: materialise({ title, blueprint })
})

const entry = (id: string, title: string, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id,
  title,
  kind: 'blueprint',
  folder: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...extra
})

const index: LibraryIndex = {
  version: 2,
  folders: [],
  entries: [
    entry(UNLOADER, 'Unloader'),
    entry(IRON, 'Iron unloader', { kind: 'variant', base: UNLOADER }),
    entry(OTHER, 'Other'),
    entry(STATION, 'Station'),
    entry(PARENT, 'Parent', { uses: [UNLOADER] })
  ]
}

const sources: Record<string, SyncSource> = {
  [UNLOADER]: source('Unloader', unloader()),
  [IRON]: source('Iron unloader', unloader(true)),
  [OTHER]: source('Other', unloader()),
  [STATION]: source('Station', station())
}

/** Ids by op, as the renderer keeps them: the same op object keeps its id. */
function ids(): (op: PlaceInstanceOp) => string {
  const made = new Map<PlaceInstanceOp, string>()
  return (op) => {
    if (!made.has(op)) made.set(op, `i${made.size + 1}`)
    return made.get(op)!
  }
}

function context(extra: Partial<OpContext> = {}): OpContext {
  return {
    db: null,
    lookup,
    instanceId: ids(),
    library: { index, sources, parent: PARENT },
    ...extra
  }
}

function parent(): BlueprintEnvelope {
  return {
    blueprint: {
      item: 'blueprint',
      entities: [{ entity_number: 1, name: 'small-electric-pole', position: { x: 20.5, y: 20.5 } }],
      version: 562954250027018
    }
  }
}

const entitiesOf = (env: BlueprintEnvelope): BlueprintEntity[] =>
  (env as { blueprint: Blueprint }).blueprint.entities ?? []

const place = (x = 10, y = 5, more: Partial<PlaceInstanceOp> = {}): PlaceInstanceOp => ({
  op: 'place_instance',
  entry: UNLOADER,
  x,
  y,
  ...more
})

describe('AGENT_OP instance ops', () => {
  it('accepts every instance op and rejects malformed ones', () => {
    const ops: unknown[] = [
      { op: 'place_instance', entry: UNLOADER, x: 1, y: 2, turns: 1, mirror: true },
      { op: 'place_instance', entry: STATION, x: 0, y: 0, parameters: [{ index: 1, value: 5 }] },
      { op: 'move_instance', id: 'i1', dx: 1, dy: -2 },
      { op: 'rotate_instance', id: 'i1', turn: 'ccw' },
      { op: 'mirror_instance', id: 'i1', axis: 'horizontal' },
      { op: 'delete_instance', id: 'i1' },
      { op: 'swap_instance', id: 'i1', entry: IRON },
      { op: 'update_instance', id: 'i1' },
      {
        op: 'set_instance_parameters',
        id: 'i1',
        parameters: [{ index: 0, value: { name: 'coal' } }]
      },
      { op: 'set_instance_parameters', id: 'i1', parameters: null },
      { op: 'detach_instance', id: 'i1' }
    ]
    for (const op of ops) expect(AGENT_OP.safeParse(op).success, JSON.stringify(op)).toBe(true)
    expect(
      AGENT_OP.safeParse({ op: 'place_instance', entry: UNLOADER, x: 0.5, y: 0 }).success
    ).toBe(false)
    expect(
      AGENT_OP.safeParse({ op: 'place_instance', entry: UNLOADER, x: 0, y: 0, turns: 4 }).success
    ).toBe(false)
    expect(AGENT_OP.safeParse({ op: 'move_instance', id: '', dx: 1, dy: 0 }).success).toBe(false)
  })
})

describe('instance ops in runOps', () => {
  it('places an instance and drafts its links; later ops name it by id', () => {
    const ops: AgentOp[] = [place(), { op: 'move_instance', id: 'i1', dx: 2, dy: 0 }]
    const { envelope, links, results } = runOps(parent(), ops, context())
    expect(results[0]).toEqual({ ok: true, instance: 'i1', created_entities: [2, 3, 4] })
    expect(results[1]).toEqual({ ok: true })
    const [instance] = links.instances!
    expect(instance).toMatchObject({ id: 'i1', source: UNLOADER, title: 'Unloader' })
    expect(instance!.placement).toEqual({ turns: 0, mirror: false, offset: { x: 12, y: 5 } })
    expect(entitiesOf(envelope).find((e) => e.entity_number === 2)?.position).toEqual({
      x: 12.5,
      y: 5.5
    })
    expect((envelope as { blueprint: Blueprint }).blueprint.tiles).toEqual([
      { name: 'stone-path', position: { x: 12, y: 5 } }
    ])
  })

  it('places turned and mirrored, with own parameters', () => {
    const ctx = context()
    const turned = runOps(parent(), [place(10, 5, { turns: 1, mirror: true })], ctx)
    expect(turned.links.instances![0]!.placement).toEqual({
      turns: 1,
      mirror: true,
      offset: { x: 10, y: 5 }
    })
    const own = runOps(
      parent(),
      [place(0, 0, { entry: STATION, parameters: [{ index: 1, value: 5 }] })],
      ctx
    )
    expect(own.results[0]!.ok).toBe(true)
    const stop = entitiesOf(own.envelope).find((e) => e.name === 'train-stop')!
    expect(stop['manual_trains_limit']).toBe(5)
    expect(own.links.instances![0]!.overrides?.values).toHaveLength(1)
  })

  it('refuses an entity op on a member of an instance placed earlier in the proposal', () => {
    const ops: AgentOp[] = [place(), { op: 'delete', entities: [2] }]
    const { results } = runOps(parent(), ops, context())
    expect(results[1]).toEqual({
      ok: false,
      error: 'Part of sub-blueprint Unloader. Edit the source, or detach it.'
    })
  })

  it('turns, mirrors and deletes whole instances', () => {
    const ops: AgentOp[] = [
      place(),
      { op: 'rotate_instance', id: 'i1', turn: 'cw' },
      { op: 'mirror_instance', id: 'i1', axis: 'vertical' },
      { op: 'delete_instance', id: 'i1' }
    ]
    const { envelope, links, results } = runOps(parent(), ops, context())
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true])
    expect(links).toEqual({})
    expect(entitiesOf(envelope).map((e) => e.entity_number)).toEqual([1])
    expect((envelope as { blueprint: Blueprint }).blueprint.tiles).toBeUndefined()
  })

  it('refuses an unknown instance, an unknown entry and a cycle', () => {
    const { results } = runOps(
      parent(),
      [
        { op: 'move_instance', id: 'nope', dx: 1, dy: 0 },
        place(0, 0, { entry: '00000000-0000-4000-8000-00000000ffff' }),
        place(0, 0, { entry: PARENT })
      ],
      context()
    )
    expect(results.map((r) => r.error)).toEqual([
      'No sub-blueprint instance nope. Call list_instances.',
      'No library entry 00000000-0000-4000-8000-00000000ffff. Call search_library.',
      'Parent cannot go inside itself.'
    ])
  })

  it('refuses to place in a variant document, without a library, or an entry not read', () => {
    const variant = {
      variant: { version: VARIANT_VERSION, base: UNLOADER, values: [] }
    } as DocumentLinks
    expect(runOps(parent(), [place()], context(), variant).results[0]!.error).toBe(
      'A variant cannot hold sub-blueprints: the user edits its base.'
    )
    expect(runOps(parent(), [place()], context({ library: undefined })).results[0]!.error).toBe(
      'The library is not available here.'
    )
    const unread = context({
      library: { index, sources: {}, problems: { [UNLOADER]: 'Unloader is empty.' } }
    })
    expect(runOps(parent(), [place()], unread).results[0]!.error).toBe('Unloader is empty.')
  })

  it('swaps to a variant of the same base, and refuses an unrelated entry', () => {
    const ops: AgentOp[] = [
      place(),
      { op: 'swap_instance', id: 'i1', entry: OTHER },
      { op: 'swap_instance', id: 'i1', entry: IRON }
    ]
    const { envelope, links, results } = runOps(parent(), ops, context())
    expect(results[1]!.error).toBe(
      'Other is not Unloader’s base or a variant of it: swap only between a base and its variants.'
    )
    expect(results[2]!.ok).toBe(true)
    expect(links.instances![0]).toMatchObject({ id: 'i1', source: IRON, title: 'Iron unloader' })
    expect(entitiesOf(envelope).some((e) => e.name === 'wooden-chest')).toBe(true)
  })

  it('updates an instance from its source as it is now', () => {
    const first = runOps(parent(), [place()], context())
    const changed = context({
      library: {
        index,
        parent: PARENT,
        sources: { [UNLOADER]: source('Unloader', unloader(true)) }
      }
    })
    const { envelope, results } = runOps(
      first.envelope,
      [{ op: 'update_instance', id: 'i1' }],
      changed,
      first.links
    )
    expect(results[0]!.ok).toBe(true)
    expect(entitiesOf(envelope).some((e) => e.name === 'wooden-chest')).toBe(true)
  })

  it('sets and resets own parameters, and refuses a value of the wrong type', () => {
    const ctx = context()
    const placed = runOps(parent(), [place(0, 0, { entry: STATION })], ctx)
    const limit = (env: BlueprintEnvelope): unknown =>
      entitiesOf(env).find((e) => e.name === 'train-stop')!['manual_trains_limit']
    const set = runOps(
      placed.envelope,
      [
        {
          op: 'set_instance_parameters',
          id: 'i1',
          parameters: [{ index: 1, value: 2, name: 'Limit' }]
        }
      ],
      ctx,
      placed.links
    )
    expect(set.results[0]!.ok).toBe(true)
    expect(limit(set.envelope)).toBe(2)
    expect(set.links.instances![0]!.overrides?.names?.[0]?.name).toBe('Limit')
    const reset = runOps(
      set.envelope,
      [{ op: 'set_instance_parameters', id: 'i1', parameters: null }],
      ctx,
      set.links
    )
    expect(limit(reset.envelope)).toBe(3)
    expect(reset.links.instances![0]!.overrides).toBeUndefined()
    const wrong = runOps(
      placed.envelope,
      [
        {
          op: 'set_instance_parameters',
          id: 'i1',
          parameters: [{ index: 1, value: { name: 'coal' } }]
        },
        { op: 'set_instance_parameters', id: 'i1', parameters: [{ index: 9, value: 1 }] }
      ],
      ctx,
      placed.links
    )
    expect(wrong.results.map((r) => r.error)).toEqual([
      'Parameter 1 of Station is a number: give a whole number.',
      'Station has no parameter 9: search_library lists its parameters.'
    ])
  })

  it('detaches: the entities stay, the link goes', () => {
    const ops: AgentOp[] = [place(), { op: 'detach_instance', id: 'i1' }]
    const { envelope, links } = runOps(parent(), ops, context())
    expect(links).toEqual({})
    expect(entitiesOf(envelope)).toHaveLength(4)
  })

  it('accepts some of the ops: each place keeps its id', () => {
    const a = place(0, 0)
    const b = place(10, 0)
    const ctx = context()
    runOps(parent(), [a, b], ctx)
    const { links } = runOps(parent(), [b], ctx)
    expect(links.instances!.map((i) => [i.id, i.placement.offset.x])).toEqual([['i2', 10]])
  })

  it('applies as one undo step, links included', () => {
    const ops: AgentOp[] = [place(), { op: 'move_instance', id: 'i1', dx: 0, dy: 3 }]
    const result = execute(
      parent(),
      emptyHistory(),
      applyAgentOps,
      { ...context(), ops, label: 'Agent: 2 edits' },
      { links: {} }
    )
    if (!result.ok) throw new Error(result.message)
    expect(result.history.undo).toHaveLength(1)
    expect(result.links.instances![0]!.placement.offset).toEqual({ x: 10, y: 8 })
    const undone = undo(result.envelope, result.history, result.links)!
    expect(undone.links).toEqual({})
    expect(undone.envelope).toEqual(parent())
  })

  it('without instanceId, gives a place an id no instance has', () => {
    const { links } = runOps(
      parent(),
      [place(0, 0), place(10, 0)],
      context({ instanceId: undefined })
    )
    expect(links.instances!.map((i) => i.id)).toEqual(['agent-1', 'agent-2'])
  })
})

describe('ownParameters', () => {
  it('drops a name set back to the source’s, and refuses an index twice', () => {
    const src = sources[STATION]!
    const named = ownParameters(src, undefined, [{ index: 0, name: 'Cargo' }])!
    expect(named.names).toHaveLength(1)
    expect(ownParameters(src, named, [{ index: 0, name: null }])).toBeNull()
    expect(() =>
      ownParameters(src, undefined, [
        { index: 1, value: 1 },
        { index: 1, value: 2 }
      ])
    ).toThrow('Each parameter index once per op.')
  })

  it('refuses a clear that would let an orphan take over the parameter', () => {
    // The source had Wagons, sharing Max Trains' base number; it has since lost it.
    const old = station()
    ;(old['parameters'] as JsonObject[]).push({ type: 'number', number: '3', name: 'Wagons' })
    const own = ownParameters(source('Station', old), undefined, [
      { index: 1, value: 5 },
      { index: 2, value: 7 }
    ])!
    const src = sources[STATION]!
    expect(() => ownParameters(src, own, [{ index: 1, value: null }])).toThrow(
      /Clearing parameter 1 of Station would let another of the instance’s values/
    )
    // Without the orphan, the clear goes through.
    const single = ownParameters(src, undefined, [{ index: 1, value: 5 }])!
    expect(ownParameters(src, single, [{ index: 1, value: null }])).toBeNull()
  })
})

describe('describeOp and opEntities for instance ops', () => {
  it('names entries and instances when titles are known', () => {
    const names = { entry: () => 'Unloader', instance: () => 'Unloader' }
    expect(describeOp(place(1, 2, { turns: 2, mirror: true }), names)).toBe(
      'Place "Unloader" at 1, 2, mirrored, turned 180°'
    )
    expect(describeOp(place(1, 2))).toBe(`Place library entry ${UNLOADER} at 1, 2`)
    expect(describeOp({ op: 'move_instance', id: 'i1', dx: 1, dy: 2 }, names)).toBe(
      'Move sub-blueprint "Unloader" by 1, 2'
    )
    expect(describeOp({ op: 'swap_instance', id: 'i1', entry: IRON })).toBe(
      `Swap sub-blueprint i1 to library entry ${IRON}`
    )
    expect(describeOp({ op: 'set_instance_parameters', id: 'i1', parameters: null })).toBe(
      'Reset the parameters of sub-blueprint i1'
    )
    expect(describeOp({ op: 'detach_instance', id: 'i1' })).toBe('Detach sub-blueprint i1')
  })

  it('highlights the members of the instance in the draft', () => {
    const ops: AgentOp[] = [
      place(),
      { op: 'move_instance', id: 'i1', dx: 1, dy: 0 },
      { op: 'delete_instance', id: 'i1' }
    ]
    const { links, results } = runOps(parent(), ops.slice(0, 2), context())
    expect(opEntities(ops[0]!, results[0])).toEqual([2, 3, 4])
    expect(opEntities(ops[1]!, results[1], links.instances)).toEqual([2, 3, 4])
    expect(opEntities(ops[2]!, { ok: true }, links.instances)).toEqual([])
  })

  it('highlights a placed instance as it ends up after a later swap', () => {
    const ops: AgentOp[] = [place(), { op: 'swap_instance', id: 'i1', entry: IRON }]
    const { links, results } = runOps(parent(), ops, context())
    expect(results[0]!.created_entities).toEqual([2, 3, 4])
    const members = links.instances![0]!.members.map((m) => m.entity)
    expect(members).toHaveLength(4)
    expect(opEntities(ops[0]!, results[0], links.instances)).toEqual(members)
  })
})
