import { describe, expect, it } from 'vitest'
import { analyse } from '../analysis'
import { blueprintOf, powerDb } from '../analysis/test-db'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import type { Blueprint } from '../model'
import {
  MAX_MAP_SIDE,
  MAX_REPORT_LIST,
  TOOL_DESCRIPTIONS,
  TOOL_INPUTS,
  TOOL_NAMES,
  runTool,
  ToolError,
  trimLists,
  type SimToolHost,
  type ToolContext,
  type ToolResult
} from './tools'
import { AGENT_OP, runOps } from './ops'
import { parseScenario, type HeadlessRequest, type HeadlessResult } from '../sim'
import type { LibraryEntry, LibraryIndex } from '../library'
import { fallbackPrototypeLookup } from '../prototypes'
import { materialise, type SyncSource } from '../subbp'
import type { LibraryToolHost } from './library-search'

/**
 * Contract tests for the blueprint read tools (docs/spec/07-agent-acp.md § Testing):
 * every tool's input validation and output shape.
 */

const factory = blueprintOf(
  [
    ['assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel', direction: 4 }],
    ['inserter', 3.5, 0.5, { direction: 4 }],
    ['inserter', 3.5, 2.5],
    ['small-electric-pole', 4.5, 1.5],
    ['mystery-entity', 10.5, 10.5]
  ],
  { label: '[item=iron-gear-wheel] Gears', tiles: [{ name: 'concrete', position: { x: 0, y: 4 } }] }
)

const document: BlueprintEnvelope = { blueprint: factory as unknown as JsonObject }

const planner: BlueprintEnvelope = {
  deconstruction_planner: {
    item: 'deconstruction-planner',
    label: 'Trees',
    settings: {},
    version: 562954250027018
  }
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    title: 'Gears',
    envelope: document,
    selection: [0, 3],
    db: powerDb,
    analyse: (blueprint: Blueprint) => Promise.resolve(analyse(blueprint, powerDb)),
    ...overrides
  }
}

async function ok(
  name: string,
  args: unknown = {},
  ctx = context()
): Promise<Record<string, unknown>> {
  const result = await runTool(name, args, ctx)
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result.data as Record<string, unknown>
}

async function fail(name: string, args: unknown = {}, ctx = context()): Promise<ToolResult> {
  const result = await runTool(name, args, ctx)
  expect(result.ok).toBe(false)
  return result
}

describe('tool definitions', () => {
  it('describes every tool', () => {
    for (const name of TOOL_NAMES) {
      expect(TOOL_DESCRIPTIONS[name].length).toBeGreaterThan(10)
      expect(TOOL_INPUTS[name].shape).toBeTypeOf('object')
    }
  })

  it('rejects unknown tools and invalid input', async () => {
    expect(await fail('make_coffee')).toMatchObject({ code: 'unknown-tool' })
    expect(await fail('get_entity', { entity_number: 'one' })).toMatchObject({
      code: 'invalid-input'
    })
    expect(await fail('get_analysis', { report: 'vibes' })).toMatchObject({ code: 'invalid-input' })
    expect(await fail('query_entities', { limit: 100_000 })).toMatchObject({
      code: 'invalid-input'
    })
  })

  it('reports thrown errors as internal', async () => {
    const result = await fail(
      'get_blueprint_summary',
      {},
      context({ analyse: () => Promise.reject(new Error('worker died')) })
    )
    expect(result).toEqual({ ok: false, code: 'internal', message: 'worker died' })
  })
})

describe('get_document_info', () => {
  it('describes the blueprint and the game data', async () => {
    expect(await ok('get_document_info')).toMatchObject({
      title: 'Gears',
      kind: 'blueprint',
      label: 'iron-gear-wheel Gears',
      entity_count: 5,
      game_data: { version: '2.1.25', mods: [] }
    })
  })

  it('describes a planner, without an entity count', async () => {
    expect(await ok('get_document_info', {}, context({ title: 'T', envelope: planner }))).toEqual({
      title: 'T',
      kind: 'deconstruction_planner',
      label: 'Trees',
      game_version: '2.1.25',
      game_data: { version: '2.1.25', mods: [] }
    })
  })

  it('says when no game data is loaded', async () => {
    expect(await ok('get_document_info', {}, context({ db: null }))).toMatchObject({
      game_data: null
    })
  })
})

describe('get_blueprint_summary', () => {
  it('counts entities, tiles and wires and reports the bounding box', async () => {
    const data = await ok('get_blueprint_summary')
    expect(data).toMatchObject({
      label: 'iron-gear-wheel Gears', // rich text as plain text
      entity_count: 5,
      tile_count: 1,
      wire_count: 0,
      bounding_box: { left: 0, top: 0, right: 11, bottom: 11, width: 11, height: 11 },
      entities: [
        { name: 'inserter', count: 2 },
        { name: 'assembling-machine-3', count: 1 },
        { name: 'mystery-entity', count: 1 },
        { name: 'small-electric-pole', count: 1 }
      ],
      tiles: [{ name: 'concrete', count: 1 }],
      unknown_prototypes: ['mystery-entity'],
      has_game_data: true
    })
    // Names the small test DB lacks (the mystery entity, the recipe, …).
    expect(data['warnings']).toMatchObject({ error: 3, by_code: { 'unknown-prototype': 3 } })
  })

  it('refuses a planner', async () => {
    expect(await fail('get_blueprint_summary', {}, context({ envelope: planner }))).toMatchObject({
      code: 'not-a-blueprint'
    })
  })
})

describe('query_entities', () => {
  it('filters by name, type, recipe and area', async () => {
    expect(await ok('query_entities', { name: 'inserter' })).toEqual({
      total: 2,
      offset: 0,
      entities: [
        { entity_number: 2, name: 'inserter', position: { x: 3.5, y: 0.5 }, direction: 4 },
        { entity_number: 3, name: 'inserter', position: { x: 3.5, y: 2.5 } }
      ]
    })
    expect(await ok('query_entities', { type: 'electric-pole' })).toMatchObject({
      total: 1,
      entities: [{ entity_number: 4 }]
    })
    expect(await ok('query_entities', { recipe: 'iron-gear-wheel' })).toMatchObject({
      entities: [{ entity_number: 1, recipe: 'iron-gear-wheel' }]
    })
    expect(
      await ok('query_entities', { area: { left: 3, top: 0, right: 4, bottom: 1 } })
    ).toMatchObject({ total: 1, entities: [{ entity_number: 2 }] })
  })

  it('pages with offset and limit', async () => {
    const first = await ok('query_entities', { limit: 2 })
    expect(first).toMatchObject({ total: 5, offset: 0, next_offset: 2 })
    expect(first['entities']).toHaveLength(2)
    const last = await ok('query_entities', { offset: 4, limit: 2 })
    expect(last['next_offset']).toBeUndefined()
    expect(last['entities']).toEqual([
      { entity_number: 5, name: 'mystery-entity', position: { x: 10.5, y: 10.5 } }
    ])
  })

  it('finds entities with warnings', async () => {
    // The unknown entity, and the assembler whose recipe the test DB lacks.
    const unknown = await ok('query_entities', { has_warning: 'unknown-prototype' })
    expect(unknown['entities']).toContainEqual(expect.objectContaining({ name: 'mystery-entity' }))
    expect(await ok('query_entities', { has_warning: 'overlap' })).toMatchObject({ total: 0 })
    const any = await ok('query_entities', { has_warning: true })
    expect(any['total']).toBeGreaterThanOrEqual(1)
  })

  it('gives the whole entity JSON and the wires among the page with detail full', async () => {
    const wired: BlueprintEnvelope = {
      blueprint: {
        ...(factory as unknown as JsonObject),
        wires: [
          [2, 1, 3, 1],
          [3, 2, 4, 2]
        ]
      }
    }
    const result = await ok(
      'query_entities',
      { name: 'inserter', detail: 'full' },
      context({ envelope: wired })
    )
    expect(result['entities']).toEqual(
      factory.entities!.filter((e) => e.name === 'inserter') as unknown[]
    )
    expect(result['wires']).toEqual([[2, 1, 3, 1]])
    expect(await ok('query_entities', { name: 'inserter' })).not.toHaveProperty('wires')
  })

  it('needs game data for type filters', async () => {
    expect(await fail('query_entities', { type: 'inserter' }, context({ db: null }))).toMatchObject(
      {
        code: 'no-game-data'
      }
    )
  })
})

describe('get_entity', () => {
  it('returns the full entity, its footprint and prototype facts', async () => {
    const data = await ok('get_entity', { entity_number: 1 })
    expect(data).toMatchObject({
      entity: { entity_number: 1, name: 'assembling-machine-3', recipe: 'iron-gear-wheel' },
      footprint: { left: 0, top: 0, right: 3, bottom: 3 },
      prototype: { type: 'assembling-machine', size: { width: 3, height: 3 } }
    })
    expect(data['prototype']).not.toHaveProperty('graphics')
  })

  it('lists the entity’s warnings', async () => {
    const data = await ok('get_entity', { entity_number: 5 })
    expect(data['warnings']).toContainEqual(expect.objectContaining({ code: 'unknown-prototype' }))
  })

  it('reports a stale entity_number', async () => {
    const result = await fail('get_entity', { entity_number: 99 })
    expect(result).toMatchObject({ code: 'stale-entity' })
    if (!result.ok) expect(result.message).toMatch(/query again/)
  })
})

describe('get_analysis', () => {
  it('returns one report', async () => {
    const data = await ok('get_analysis', { report: 'inventory' })
    expect(data).toMatchObject({ report: 'inventory', data: { entityCount: 5 } })
    expect(data['truncated']).toBeUndefined()
  })

  it('says when a report needs game data', async () => {
    const ctx = context({ db: null, analyse: (b) => Promise.resolve(analyse(b, null)) })
    expect(await fail('get_analysis', { report: 'power' }, ctx)).toMatchObject({
      code: 'no-game-data'
    })
    expect(await ok('get_analysis', { report: 'circuits' }, ctx)).toMatchObject({
      report: 'circuits'
    })
  })

  it('cuts long lists and flags it', () => {
    const state = { truncated: false }
    const long = { rows: Array.from({ length: MAX_REPORT_LIST + 5 }, (_, i) => ({ i })) }
    const trimmed = trimLists(long, state) as { rows: unknown[] }
    expect(trimmed.rows).toHaveLength(MAX_REPORT_LIST)
    expect(state.truncated).toBe(true)
  })
})

describe('get_ascii_map', () => {
  it('draws one character per tile with a legend', async () => {
    const data = await ok('get_ascii_map', { area: { left: 0, top: 0, right: 6, bottom: 5 } })
    expect(data).toEqual({
      origin: { x: 0, y: 0 },
      width: 6,
      height: 5,
      rows: ['BBBA..', 'BBB.C.', 'BBBA..', '......', ',.....'],
      legend: {
        A: 'inserter',
        B: 'assembling-machine-3',
        C: 'small-electric-pole',
        '.': 'empty',
        ',': 'tile only'
      }
    })
  })

  it('maps the whole blueprint by default and can drop the legend', async () => {
    const data = await ok('get_ascii_map', { legend: false })
    expect(data).toMatchObject({ width: 11, height: 11, origin: { x: 0, y: 0 } })
    expect(data['legend']).toBeUndefined()
    expect((data['rows'] as string[])[10]).toBe('..........C')
  })

  it('refuses areas that are too large', async () => {
    const result = await fail('get_ascii_map', {
      area: { left: 0, top: 0, right: MAX_MAP_SIDE + 1, bottom: 1 }
    })
    expect(result).toMatchObject({ code: 'too-large' })
  })
})

describe('lookup_prototype', () => {
  it('returns entity facts', async () => {
    expect(await ok('lookup_prototype', { name: 'small-electric-pole' })).toMatchObject({
      name: 'small-electric-pole',
      entity: { type: 'electric-pole', size: { width: 1, height: 1 } },
      has_game_data: true
    })
  })

  it('falls back to the built-in size table without game data', async () => {
    expect(
      await ok('lookup_prototype', { name: 'assembling-machine-2' }, context({ db: null }))
    ).toMatchObject({ entity: { size: { width: 3, height: 3 } }, has_game_data: false })
  })

  it('reports unknown names', async () => {
    expect(await fail('lookup_prototype', { name: 'nope' })).toMatchObject({
      code: 'unknown-prototype'
    })
  })
})

describe('get_selection and render_snapshot', () => {
  it('maps selected indexes to entity_numbers', async () => {
    expect(await ok('get_selection')).toEqual({ entity_numbers: [1, 4] })
  })

  it('has no tool that hands out the blueprint string', async () => {
    expect(await fail('export_string')).toMatchObject({ code: 'unknown-tool' })
  })

  it('refuses snapshots unless the app provides them', async () => {
    expect(await fail('render_snapshot')).toMatchObject({ code: 'disabled' })
  })

  it('returns the snapshot as an image next to the data', async () => {
    const ctx = context({
      snapshot: () => Promise.resolve({ data: 'iVBOR', mimeType: 'image/png' })
    })
    const result = await runTool('render_snapshot', {}, ctx)
    expect(result).toMatchObject({
      ok: true,
      data: { note: expect.any(String) },
      image: { data: 'iVBOR', mimeType: 'image/png' }
    })
  })
})

describe('sim tools', () => {
  const scenario = { version: 1, id: 's1', name: 'Busy', seed: 0 }
  const result: HeadlessResult = {
    finalTick: 60,
    watches: [{ id: 'w', points: [[0, 1]] }],
    hits: [],
    trainEvents: [],
    notSimulated: [],
    unbound: [],
    truncated: false
  }

  function host(runs: HeadlessRequest[] = []): SimToolHost {
    const parsed = parseScenario(scenario)
    if (!parsed.ok) throw new Error(parsed.message)
    return {
      config: () => ({ scenarios: [parsed.scenario], active: 's1', breakpoints: [], watches: [] }),
      run: (_blueprint, request) => {
        runs.push(request)
        return Promise.resolve(result)
      },
      session: () => null,
      proposeScenario: (s, summary) => ({ name: s.name, summary }),
      proposeBreakpoints: (breakpoints, watches, summary) => ({
        breakpoints: breakpoints.length,
        watches: watches.length,
        summary
      })
    }
  }

  it('fails with disabled where the debugger is not available', async () => {
    expect(await fail('sim_get_session')).toMatchObject({ code: 'disabled' })
  })

  it('sim_get_config returns the blueprint’s config', async () => {
    const data = await ok('sim_get_config', {}, context({ sim: host() }))
    expect(data).toEqual({
      scenarios: [expect.objectContaining({ id: 's1' })],
      active: 's1',
      breakpoints: [],
      watches: []
    })
    expect(data['scenarios']).toHaveLength(1)
  })

  it('sim_run passes the scenario by id, the watches and the ticks to the host', async () => {
    const runs: HeadlessRequest[] = []
    const target = {
      signal: { type: 'virtual', name: 'signal-A' },
      at: { entity: { entity: 1 }, side: 'output', wires: 'both' }
    }
    const data = await ok(
      'sim_run',
      { scenario_id: 's1', ticks: 60, watches: [{ id: 'w', target }] },
      context({ sim: host(runs) })
    )
    expect(data).toEqual({
      final_tick: 60,
      watches: [{ id: 'w', points: [[0, 1]] }],
      hits: [],
      train_events: [],
      not_simulated: [],
      unbound: []
    })
    expect(runs[0]).toMatchObject({ ticks: 60, scenario: { id: 's1' } })
    expect(runs[0]!.watches).toEqual([{ id: 'w', target, color: 0 }])
  })

  it('sim_run with draft: true runs the open proposal’s draft', async () => {
    const blueprints: unknown[] = []
    const sim = host()
    const draftBlueprint = blueprintOf([['constant-combinator', 0.5, 0.5]])
    const ctx = context({
      sim: {
        ...sim,
        run: (blueprint, request) => {
          blueprints.push(blueprint)
          return sim.run(blueprint, request)
        }
      },
      proposals: {
        edits: () => Promise.resolve({}),
        importBlueprint: () => Promise.resolve({}),
        discard: () => ({}),
        draft: () => ({ envelope: { blueprint: draftBlueprint as unknown as JsonObject } })
      }
    })
    await ok('sim_run', { ticks: 1, draft: true }, ctx)
    await ok('sim_run', { ticks: 1 }, ctx)
    expect(blueprints[0]).toBe(draftBlueprint)
    expect(blueprints[1]).not.toBe(draftBlueprint)
  })

  it('sim_run takes a whole scenario and checks it', async () => {
    const runs: HeadlessRequest[] = []
    await ok('sim_run', { scenario, ticks: 1 }, context({ sim: host(runs) }))
    expect(runs[0]!.scenario?.name).toBe('Busy')
    const bad = await fail('sim_run', { scenario: { id: 'x' }, ticks: 1 }, context({ sim: host() }))
    expect(bad).toMatchObject({ code: 'invalid-input' })
  })

  it('sim_run refuses both scenario kinds, an unknown id, and too many ticks', async () => {
    const ctx = context({ sim: host() })
    expect(await fail('sim_run', { scenario, scenario_id: 's1', ticks: 1 }, ctx)).toMatchObject({
      code: 'invalid-input'
    })
    const unknown = await fail('sim_run', { scenario_id: 'nope', ticks: 1 }, ctx)
    expect(unknown).toMatchObject({
      code: 'invalid-input',
      message: 'No scenario nope in this blueprint.'
    })
    expect(await fail('sim_run', { ticks: 36_001 }, ctx)).toMatchObject({ code: 'invalid-input' })
  })

  it('sim_run passes a timeout through', async () => {
    const sim: SimToolHost = {
      ...host(),
      run: () => Promise.reject(new ToolError('timeout', 'The run did not finish in time.'))
    }
    expect(await fail('sim_run', { ticks: 10 }, context({ sim }))).toMatchObject({
      code: 'timeout'
    })
  })

  it('propose_scenario checks the scenario and hands it to the host', async () => {
    const ctx = context({ sim: host() })
    expect(await ok('propose_scenario', { scenario, summary: 'Busy station' }, ctx)).toEqual({
      name: 'Busy',
      summary: 'Busy station'
    })
    expect(
      await fail('propose_scenario', { scenario: { id: 'x' }, summary: 'x' }, ctx)
    ).toMatchObject({ code: 'invalid-input' })
  })

  it('propose_breakpoints needs a breakpoint or a watch, and takes at most 8 watches', async () => {
    const ctx = context({ sim: host() })
    const target = {
      signal: { type: 'virtual', name: 'signal-A' },
      at: { entity: { entity: 1 }, side: 'output', wires: 'both' }
    }
    expect(
      await ok(
        'propose_breakpoints',
        { breakpoints: [], watches: [{ id: 'w', target }], summary: 'x' },
        ctx
      )
    ).toMatchObject({ breakpoints: 0, watches: 1 })
    expect(await fail('propose_breakpoints', { breakpoints: [], summary: 'x' }, ctx)).toMatchObject(
      {
        code: 'invalid-input',
        message: 'Give at least one breakpoint or watch.'
      }
    )
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `w${i}`, target }))
    expect(
      await fail('propose_breakpoints', { breakpoints: [], watches: nine, summary: 'x' }, ctx)
    ).toMatchObject({ code: 'invalid-input' })
  })

  it('sim_get_session is null when no session runs', async () => {
    const result = await runTool('sim_get_session', {}, context({ sim: host() }))
    expect(result).toEqual({ ok: true, data: null })
  })
})

describe('propose_import', () => {
  function importing(): { ctx: ToolContext; items: JsonObject[] } {
    const items: JsonObject[] = []
    const ctx = context({
      proposals: {
        edits: () => Promise.resolve({}),
        importBlueprint: (item) => {
          items.push(item)
          return Promise.resolve({ ok: true })
        },
        discard: () => ({})
      }
    })
    return { ctx, items }
  }

  it('builds the blueprint from plain JSON, keeping the label and version', async () => {
    const { ctx, items } = importing()
    const blueprint = {
      entities: [
        { name: 'underground-belt', position: { x: 0.5, y: 0.5 }, direction: 8, type: 'input' },
        { name: 'splitter', position: { x: 1, y: 2.5 }, input_priority: 'left' }
      ]
    }
    expect(await ok('propose_import', { blueprint, summary: 'Flatter' }, ctx)).toEqual({ ok: true })
    expect(items[0]).toMatchObject({
      item: 'blueprint',
      label: factory.label,
      version: factory.version,
      entities: [
        { entity_number: 1, name: 'underground-belt', type: 'input' },
        { entity_number: 2, name: 'splitter', input_priority: 'left' }
      ]
    })
    expect(items[0]).not.toHaveProperty('tiles')
  })

  it('takes a blueprint string', async () => {
    const { ctx, items } = importing()
    await ok('propose_import', { string: encode(document), summary: 'Same' }, ctx)
    expect(items[0]).toEqual(factory)
  })

  it('refuses neither or both, bad strings and planners', async () => {
    const { ctx } = importing()
    const blueprint = { entities: [] }
    expect(await fail('propose_import', { summary: 's' }, ctx)).toMatchObject({
      code: 'invalid-input'
    })
    expect(
      await fail('propose_import', { blueprint, string: encode(document), summary: 's' }, ctx)
    ).toMatchObject({ code: 'invalid-input' })
    expect(await fail('propose_import', { string: 'nope', summary: 's' }, ctx)).toMatchObject({
      code: 'invalid-input'
    })
    expect(
      await fail('propose_import', { string: encode(planner), summary: 's' }, ctx)
    ).toMatchObject({ code: 'invalid-input', message: expect.stringContaining('not a book') })
  })
})

describe('sub-blueprint instances and parameters', () => {
  const unloader = {
    id: 'i1',
    source: 'entry-1',
    title: 'Iron unloader',
    placement: { turns: 0 as const, mirror: false, offset: { x: 0, y: 0 } },
    members: [
      { entity: 2, src: 1, name: 'inserter', at: { x: 0, y: 0 } },
      { entity: 3, src: 2, name: 'inserter', at: { x: 0, y: 2 } }
    ],
    tiles: [],
    parameters: [],
    hash: 'h'
  }
  const withInstance = (): ToolContext => context({ instances: [unloader], variantOf: 'Unloader' })

  it('list_instances lists them, and one with its members', async () => {
    const all = await ok('list_instances', {}, withInstance())
    expect(all).toEqual({
      instances: [expect.objectContaining({ id: 'i1', title: 'Iron unloader', entity_count: 2 })]
    })
    expect(await ok('list_instances', { id: 'i1' }, withInstance())).toMatchObject({
      instances: [{ id: 'i1', entity_numbers: [2, 3] }]
    })
    expect(await fail('list_instances', { id: 'nope' }, withInstance())).toMatchObject({
      code: 'invalid-input'
    })
    expect(await ok('list_instances')).toEqual({ instances: [] })
    expect(await fail('list_instances', {}, context({ envelope: planner }))).toMatchObject({
      code: 'not-a-blueprint'
    })
  })

  it('query_entities and get_entity say which entities are locked members', async () => {
    const page = await ok('query_entities', {}, withInstance())
    expect(page['instances']).toEqual([{ id: 'i1', title: 'Iron unloader', entities: [2, 3] }])
    expect(await ok('query_entities')).not.toHaveProperty('instances')
    expect(await ok('get_entity', { entity_number: 2 }, withInstance())).toMatchObject({
      instance: { id: 'i1', title: 'Iron unloader', locked: true }
    })
    expect(await ok('get_entity', { entity_number: 1 }, withInstance())).not.toHaveProperty(
      'instance'
    )
  })

  it('draft reads use the draft’s instances, not the document’s', async () => {
    const host = (instances?: (typeof unloader)[]): ToolContext['proposals'] => ({
      edits: () => Promise.resolve({}),
      importBlueprint: () => Promise.resolve({}),
      discard: () => ({}),
      draft: () => ({ envelope: document, ...(instances ? { instances } : {}) })
    })
    const read = (instances?: (typeof unloader)[]): Promise<Record<string, unknown>> =>
      ok(
        'get_entity',
        { entity_number: 2, draft: true },
        context({ instances: [unloader], proposals: host(instances) })
      )
    expect(await read([unloader])).toMatchObject({ instance: { id: 'i1', locked: true } })
    expect(await read()).not.toHaveProperty('instance')
  })

  it('get_document_info names a variant’s base and counts instances', async () => {
    expect(await ok('get_document_info', {}, withInstance())).toMatchObject({
      variant_of: 'Unloader',
      instance_count: 1
    })
    const plain = await ok('get_document_info')
    expect(plain).not.toHaveProperty('variant_of')
    expect(plain).not.toHaveProperty('instance_count')
  })

  it('get_document_info lists what a variant excludes, by number in the base', async () => {
    const entity = { entity_number: 7, name: 'steel-chest', position: { x: 0.5, y: 0.5 }, bar: 1 }
    const variant = context({ variantOf: 'Unloader', excluded: [{ index: 3, entity }] })
    expect(await ok('get_document_info', {}, variant)).toMatchObject({
      excluded: [{ entity_number: 7, name: 'steel-chest', position: { x: 0.5, y: 0.5 } }]
    })
    expect(await ok('get_document_info', {}, context({ excluded: [] }))).not.toHaveProperty(
      'excluded'
    )
  })

  it('get_parameters lists the entries with their uses', async () => {
    const params = {
      ...factory,
      parameters: [{ type: 'id', id: 'iron-gear-wheel', name: 'Product' }]
    }
    const envelope: BlueprintEnvelope = { blueprint: params as unknown as JsonObject }
    expect(await ok('get_parameters', {}, context({ envelope }))).toEqual({
      parameters: [
        { index: 0, type: 'id', id: 'iron-gear-wheel', name: 'Product', asked: true, used_by: [1] }
      ],
      addable: { signals: [], amounts: [] }
    })
  })

  it('get_parameters lists what can be added, and reads the draft', async () => {
    const env: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        entities: [
          {
            entity_number: 1,
            name: 'train-stop',
            position: { x: 1, y: 1 },
            station: '[item=coal] Load',
            manual_trains_limit: 3
          }
        ],
        version: 562954250027018
      }
    }
    const ops = AGENT_OP.array().parse([
      { op: 'add_parameter', target: 'coal' },
      { op: 'add_parameter', target: 3 },
      { op: 'set_parameter', index: 1, change: { name: 'Limit' } }
    ])
    const { envelope } = runOps(env, ops, { db: null, lookup: fallbackPrototypeLookup })
    const ctx = context({
      envelope: env,
      proposals: {
        edits: () => Promise.resolve({}),
        importBlueprint: () => Promise.resolve({}),
        discard: () => ({}),
        draft: () => ({ envelope })
      }
    })
    expect(await ok('get_parameters', {}, ctx)).toEqual({
      parameters: [],
      addable: { signals: ['coal'], amounts: [3] }
    })
    expect(await ok('get_parameters', { draft: true }, ctx)).toEqual({
      parameters: [
        { index: 0, type: 'id', id: 'parameter-0', asked: true, used_by: [1] },
        { index: 1, type: 'number', name: 'Limit', number: '3', asked: true, used_by: [1] }
      ],
      addable: { signals: [], amounts: [] }
    })
    // A variant's list comes from its base.
    expect(await ok('get_parameters', {}, { ...ctx, variantOf: 'Station' })).toEqual({
      parameters: []
    })
  })
})

describe('explain_network', () => {
  const wired = {
    ...blueprintOf([
      ['constant-combinator', 0.5, 0.5],
      ['small-lamp', 2.5, 0.5]
    ]),
    wires: [[1, 1, 2, 1]]
  }
  const ctx = (): ToolContext =>
    context({ envelope: { blueprint: wired as unknown as JsonObject }, db: null })

  it('lists the networks an entity is on by entity_number', async () => {
    const result = await ok('explain_network', { entity_number: 2 }, ctx())
    expect(result).toMatchObject({
      entity: { entity_number: 2, name: 'small-lamp' },
      networks: [{ color: 'red', member_count: 2 }]
    })
    expect(await fail('explain_network', { entity_number: 9 }, ctx())).toMatchObject({
      code: 'stale-entity'
    })
  })
})

describe('trace_belt and check_balancer', () => {
  const belts = blueprintOf([
    ['transport-belt', 0.5, 2.5, { direction: 0 }],
    ['transport-belt', 1.5, 2.5, { direction: 0 }],
    ['splitter', 1, 1.5, { direction: 0 }],
    ['transport-belt', 0.5, 0.5, { direction: 0 }],
    ['transport-belt', 1.5, 0.5, { direction: 0 }],
    ['wooden-chest', 5.5, 5.5]
  ])
  const ctx = (): ToolContext =>
    context({ envelope: { blueprint: belts as unknown as JsonObject }, db: null })

  it('trace_belt follows a line by entity_number', async () => {
    expect(await ok('trace_belt', { entity_number: 1 }, ctx())).toEqual({
      steps: [
        {
          entity_number: 1,
          name: 'transport-belt',
          position: { x: 0.5, y: 2.5 },
          kind: 'belt',
          direction: 0
        },
        {
          entity_number: 3,
          name: 'splitter',
          position: { x: 1, y: 1.5 },
          kind: 'splitter',
          direction: 0,
          joined_by: [2]
        }
      ],
      end: { reason: 'splitter', branches: [4, 5] }
    })
    expect(await fail('trace_belt', { entity_number: 6 }, ctx())).toMatchObject({
      code: 'invalid-input'
    })
    expect(await fail('trace_belt', { entity_number: 99 }, ctx())).toMatchObject({
      code: 'stale-entity'
    })
  })

  it('check_balancer reports ports, shares and throughput', async () => {
    const result = await ok('check_balancer', {}, ctx())
    expect(result).toMatchObject({
      inputs: [
        { id: 'I1', entity_number: 1 },
        { id: 'I2', entity_number: 2 }
      ],
      outputs: [
        { id: 'O1', entity_number: 4 },
        { id: 'O2', entity_number: 5 }
      ],
      shares: [
        [0.5, 0.5],
        [0.5, 0.5]
      ],
      all_reach_all: true,
      balanced: true,
      throughput_unlimited: { ok: true, checked: 'all', failures: [] }
    })
    expect(
      await ok('check_balancer', { area: { left: 0, top: 1, right: 2, bottom: 3 } }, ctx())
    ).toMatchObject({ outputs: [{ id: 'O1', half_front: { x: 0.5, y: 0.5 } }, { id: 'O2' }] })
    expect(await fail('check_balancer', { entity_numbers: [6] }, ctx())).toMatchObject({
      code: 'invalid-input'
    })
  })
})

describe('find_balancer', () => {
  const ctx = (): ToolContext => context({ db: null })

  it('returns a checked template as place ops at the origin', async () => {
    const result = (await ok(
      'find_balancer',
      { inputs: 2, outputs: 2, origin: { x: 4, y: 10 }, direction: 4 },
      ctx()
    )) as { ops: unknown[] }
    expect(result).toMatchObject({
      found: true,
      template: { id: '2-2', inputs: 2, outputs: 2, tu: true, width: 2, length: 2 },
      belts: { belt: 'transport-belt', underground: 'underground-belt', splitter: 'splitter' },
      area: { left: 4, top: 10, right: 6, bottom: 12 },
      inputs: [{ id: 'I1', direction: 4 }, { id: 'I2' }],
      outputs: [{ id: 'O1' }, { id: 'O2' }],
      check: { balanced: true, all_reach_all: true, throughput_unlimited: true }
    })
    expect(result.ops).toContainEqual({
      op: 'place',
      name: 'splitter',
      position: { x: 5.5, y: 11 },
      direction: 4
    })
    for (const op of result.ops) expect(AGENT_OP.safeParse(op).success).toBe(true)
  })

  it('names the underground type and follows the belt tier', async () => {
    const result = (await ok(
      'find_balancer',
      { inputs: 4, outputs: 4, tu: true, belt: 'fast-transport-belt', origin: { x: 0, y: 0 } },
      ctx()
    )) as { ops: { name: string; properties?: unknown }[] }
    expect(result).toMatchObject({
      template: { id: '4-4-tu' },
      check: { throughput_unlimited: true }
    })
    expect(result.ops.filter((o) => o.properties)).toHaveLength(4)
    expect(new Set(result.ops.map((o) => o.name))).toEqual(
      new Set(['fast-transport-belt', 'fast-underground-belt', 'fast-splitter'])
    )
  })

  it('checks a tier the lookup does not know as the base game parts', async () => {
    const result = await ok(
      'find_balancer',
      { inputs: 2, outputs: 2, belt: 'custom-transport-belt', origin: { x: 0, y: 0 } },
      ctx()
    )
    expect(result).toMatchObject({
      found: true,
      belts: { underground: 'custom-underground-belt', splitter: 'custom-splitter' },
      inputs: [{ id: 'I1', name: 'custom-transport-belt' }, { id: 'I2' }],
      outputs: [{ id: 'O1' }, { id: 'O2' }],
      check: { balanced: true, all_reach_all: true, throughput_unlimited: true }
    })
  })

  it('lists the sizes there are when nothing fits', async () => {
    const result = await ok(
      'find_balancer',
      { inputs: 5, outputs: 5, origin: { x: 0, y: 0 } },
      ctx()
    )
    expect(result).toMatchObject({
      found: false,
      available: expect.arrayContaining([
        { id: '2-2', inputs: 2, outputs: 2, tu: true, width: 2, length: 2 }
      ])
    })
    expect(
      await fail(
        'find_balancer',
        { inputs: 2, outputs: 2, belt: 'conveyor', origin: { x: 0, y: 0 } },
        ctx()
      )
    ).toMatchObject({ code: 'invalid-input' })
    expect(
      await fail('find_balancer', { inputs: 2, outputs: 2, origin: { x: 0.5, y: 0 } }, ctx())
    ).toMatchObject({ code: 'invalid-input' })
  })
})

describe('draft reads', () => {
  const draftBlueprint = blueprintOf([['transport-belt', 0.5, 0.5, { direction: 4 }]])
  const proposals = (envelope: BlueprintEnvelope | null): ToolContext['proposals'] => ({
    edits: () => Promise.resolve({}),
    importBlueprint: () => Promise.resolve({}),
    discard: () => ({}),
    draft: () => (envelope ? { envelope } : null)
  })

  it('reads the open proposal’s draft instead of the document', async () => {
    const ctx = context({
      proposals: proposals({ blueprint: draftBlueprint as unknown as JsonObject })
    })
    expect(await ok('query_entities', { draft: true }, ctx)).toMatchObject({
      total: 1,
      entities: [{ name: 'transport-belt' }]
    })
    expect(await ok('query_entities', {}, ctx)).toMatchObject({ total: 5 })
    expect(await ok('trace_belt', { entity_number: 1, draft: true }, ctx)).toMatchObject({
      end: { reason: 'end', blocked: false }
    })
  })

  it('refuses a draft read without an open proposal', async () => {
    for (const ctx of [context(), context({ proposals: proposals(null) })]) {
      expect(await fail('get_ascii_map', { draft: true }, ctx)).toMatchObject({
        code: 'invalid-input'
      })
    }
  })
})

describe('search_library and instance drafts', () => {
  const BASE = '00000000-0000-4000-8000-000000000001'
  const VARIANT = '00000000-0000-4000-8000-000000000002'
  const BOOK = '00000000-0000-4000-8000-000000000003'
  const SELF = '00000000-0000-4000-8000-000000000004'
  const BROKEN = '00000000-0000-4000-8000-000000000005'
  const FOLDER = '00000000-0000-4000-8000-000000000006'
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
    folders: [{ id: FOLDER, name: 'Trains', parent: null, slot: 0 }],
    entries: [
      entry(BASE, 'Station', { folder: FOLDER, description: 'Loads one wagon' }),
      entry(VARIANT, 'Iron station', { kind: 'variant', base: BASE }),
      entry(BOOK, 'Book', { kind: 'blueprint_book' }),
      entry(SELF, 'This one', { uses: [BASE] }),
      entry(BROKEN, 'Broken')
    ]
  }
  const station: JsonObject = {
    item: 'blueprint',
    entities: [
      { entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 }, manual_trains_limit: 3 },
      { entity_number: 2, name: 'small-electric-pole', position: { x: 3.5, y: 0.5 } }
    ],
    parameters: [{ type: 'number', number: '3', name: 'Max Trains' }],
    version: 562954250027018
  }
  const source = (title: string): SyncSource => ({
    title,
    materialised: materialise({ title, blueprint: station })
  })
  const reads: string[] = []
  const library: LibraryToolHost = {
    index,
    parent: SELF,
    source: (e) => {
      reads.push(e.id)
      return Promise.resolve(
        e.id === BROKEN
          ? { ok: false, message: 'Broken is empty.' }
          : { ok: true, value: source(e.title) }
      )
    }
  }

  it('lists the blueprints and variants, with a summary read from each, never a string', async () => {
    const result = await ok('search_library', {}, context({ library }))
    expect(result['total']).toBe(4)
    const rows = result['entries'] as Record<string, unknown>[]
    expect(rows.map((r) => r['title'])).toEqual(['Broken', 'Iron station', 'Station', 'This one'])
    expect(rows[2]).toEqual({
      id: BASE,
      title: 'Station',
      kind: 'blueprint',
      folder: 'Trains',
      description: 'Loads one wagon',
      entity_count: 2,
      tile_count: 0,
      box: { left: 0, top: 0, right: 4, bottom: 2 },
      size: { width: 4, height: 2 },
      entities: [
        { name: 'small-electric-pole', count: 1 },
        { name: 'train-stop', count: 1 }
      ],
      parameters: [{ index: 0, type: 'number', name: 'Max Trains', number: '3' }]
    })
    expect(rows[1]).toMatchObject({ kind: 'variant', variant_of: 'Station' })
    expect(rows[0]).toMatchObject({ problem: 'Broken is empty.' })
    expect(rows[0]).not.toHaveProperty('entity_count')
    expect(rows[3]).toMatchObject({ is_document: true, cannot_place: 'It is this document.' })
    expect(JSON.stringify(result)).not.toContain('0eN')
  })

  it('lists parameters by their raw index when an earlier entry is skipped', async () => {
    const skipped: JsonObject = {
      ...station,
      parameters: [{}, { type: 'number', number: '3', name: 'Limit' }]
    }
    const host: LibraryToolHost = {
      index: { ...index, entries: [entry(BASE, 'Station')] },
      source: (e) =>
        Promise.resolve({
          ok: true,
          value: {
            title: e.title,
            materialised: materialise({ title: e.title, blueprint: skipped })
          }
        })
    }
    const result = await ok('search_library', {}, context({ library: host }))
    expect((result['entries'] as Record<string, unknown>[])[0]!['parameters']).toEqual([
      { index: 1, type: 'number', name: 'Limit', number: '3' }
    ])
  })

  it('filters by text and kind, pages, and marks cycles', async () => {
    const byText = await ok('search_library', { query: 'TRAINS' }, context({ library }))
    expect((byText['entries'] as { id: string }[]).map((r) => r.id)).toEqual([BASE])
    const variants = await ok('search_library', { kind: 'variant' }, context({ library }))
    expect((variants['entries'] as { id: string }[]).map((r) => r.id)).toEqual([VARIANT])
    reads.length = 0
    const page = await ok('search_library', { limit: 1, offset: 1 }, context({ library }))
    expect(page).toMatchObject({ total: 4, offset: 1, next_offset: 2 })
    expect(reads).toEqual([VARIANT])
    const inside = { ...library, parent: BASE }
    const cycle = await ok('search_library', { query: 'this' }, context({ library: inside }))
    expect((cycle['entries'] as Record<string, unknown>[])[0]).toMatchObject({
      cannot_place: 'This one already uses Station, so it cannot go inside Station.'
    })
    expect(await ok('search_library')).toEqual({ total: 0, entries: [] })
    expect(await fail('search_library', { limit: 500 }, context({ library }))).toMatchObject({
      code: 'invalid-input'
    })
  })

  it('draft reads show an instance the proposal places', async () => {
    const env: BlueprintEnvelope = {
      blueprint: { item: 'blueprint', entities: [], version: 562954250027018 }
    }
    const ops = AGENT_OP.array().parse([{ op: 'place_instance', entry: BASE, x: 10, y: 0 }])
    const draft = runOps(env, ops, {
      db: null,
      lookup: fallbackPrototypeLookup,
      library: { index, sources: { [BASE]: source('Station') } }
    })
    const ctx = context({
      envelope: env,
      proposals: {
        edits: () => Promise.resolve({}),
        importBlueprint: () => Promise.resolve({}),
        discard: () => ({}),
        draft: () => ({ envelope: draft.envelope, instances: draft.links.instances! })
      }
    })
    expect(await ok('list_instances', {}, ctx)).toEqual({ instances: [] })
    expect(await ok('list_instances', { draft: true }, ctx)).toMatchObject({
      instances: [{ id: 'agent-1', title: 'Station', source: BASE, entity_count: 2 }]
    })
    expect(await ok('query_entities', { draft: true }, ctx)).toMatchObject({
      total: 2,
      instances: [{ id: 'agent-1', entities: [1, 2] }]
    })
  })
})
