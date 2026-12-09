import { describe, expect, it } from 'vitest'
import { analyse } from '../analysis'
import { blueprintOf, powerDb } from '../analysis/test-db'
import { decode, type BlueprintEnvelope, type JsonObject } from '../codec'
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
import { parseScenario, type HeadlessRequest, type HeadlessResult } from '../sim'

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

const book: BlueprintEnvelope = {
  blueprint_book: {
    item: 'blueprint-book',
    label: 'Book',
    active_index: 1,
    version: 562954250027018,
    blueprints: [
      { index: 0, deconstruction_planner: { item: 'deconstruction-planner', settings: {} } },
      { index: 1, blueprint: factory as unknown as JsonObject }
    ]
  }
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    title: 'Book',
    envelope: book,
    activePath: [1],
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
  it('lists the book tree, the open item and the game data', async () => {
    expect(await ok('get_document_info')).toEqual({
      title: 'Book',
      kind: 'blueprint_book',
      label: 'Book',
      game_version: '2.1.25',
      game_data: { version: '2.1.25', mods: [] },
      active_path: [1],
      tree: [
        { path: [], kind: 'blueprint_book', label: 'Book' },
        { path: [0], kind: 'deconstruction_planner' },
        { path: [1], kind: 'blueprint', label: 'iron-gear-wheel Gears', entity_count: 5 }
      ]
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
      path: [1],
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

  it('takes a path and rejects paths to non-blueprints', async () => {
    expect(await fail('get_blueprint_summary', { path: [0] })).toMatchObject({
      code: 'not-a-blueprint'
    })
    expect(await fail('get_blueprint_summary', { path: [7] })).toMatchObject({ code: 'bad-path' })
  })
})

describe('query_entities', () => {
  it('filters by name, type, recipe and area', async () => {
    expect(await ok('query_entities', { name: 'inserter' })).toEqual({
      path: [1],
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
      path: [1],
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
    expect(data).toMatchObject({ path: [1], report: 'inventory', data: { entityCount: 5 } })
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
      path: [1],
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

describe('get_selection, export_string and render_snapshot', () => {
  it('maps selected indexes to entity_numbers', async () => {
    expect(await ok('get_selection')).toEqual({ path: [1], entity_numbers: [1, 4] })
  })

  it('exports the whole document as a string that decodes back', async () => {
    const { string } = (await ok('export_string')) as { string: string }
    expect(decode(string)).toEqual(book)
  })

  it('refuses snapshots unless the app provides them', async () => {
    expect(await fail('render_snapshot')).toMatchObject({ code: 'disabled' })
  })

  it('returns the snapshot as an image next to the data', async () => {
    const paths: unknown[] = []
    const ctx = context({
      snapshot: (p) => {
        paths.push(p)
        return Promise.resolve({ data: 'iVBOR', mimeType: 'image/png' })
      }
    })
    const result = await runTool('render_snapshot', {}, ctx)
    expect(result).toMatchObject({
      ok: true,
      data: { path: [1] },
      image: { data: 'iVBOR', mimeType: 'image/png' }
    })
    expect(paths).toEqual([[1]])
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
      proposeScenario: (path, s, summary) => ({ path, name: s.name, summary }),
      proposeBreakpoints: (path, breakpoints, watches, summary) => ({
        path,
        breakpoints: breakpoints.length,
        watches: watches.length,
        summary
      })
    }
  }

  it('fails with disabled where the debugger is not available', async () => {
    expect(await fail('sim_get_session')).toMatchObject({ code: 'disabled' })
  })

  it('sim_get_config returns the blueprint’s config with its path', async () => {
    const data = await ok('sim_get_config', {}, context({ sim: host() }))
    expect(data).toMatchObject({ path: [1], active: 's1', breakpoints: [], watches: [] })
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
      path: [1],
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
      path: [1],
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
