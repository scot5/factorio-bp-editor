import { produce } from 'immer'
import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import { CommandRejected } from '../edit/command'
import type { Blueprint } from '../model'
import { fallbackPrototypeLookup, type PrototypeDb } from '../prototypes'
import { keyOf, parametersOf, type ParameterValue } from '../variants'
import {
  computeDependents,
  evaluateFormula,
  fnv1a64,
  isOutOfDate,
  materialise,
  orient,
  orientPoint,
  parseFormula,
  place,
  readLinksFile,
  renumberPlaceholders,
  sourceHash,
  staleInstances,
  usedPlaceholders,
  variablesOf,
  type Materialised,
  type Placement,
  type PlaceResult
} from '.'

/** Sub-blueprints core (docs/spec/11-sub-blueprints.md § Testing). */

const lookup = fallbackPrototypeLookup

const db = {
  items: { 'iron-plate': { stackSize: 100 }, 'iron-gear-wheel': { stackSize: 100 } },
  recipes: {
    'iron-gear-wheel': {
      categories: ['crafting'],
      energy: 0.5,
      ingredients: [{ type: 'item', name: 'iron-plate', amount: 2 }],
      results: []
    }
  },
  fluids: [],
  virtualSignals: [],
  qualities: { normal: { level: 0 } }
} as unknown as PrototypeDb

/** An unloader-like source: Provide (an id), Train Limit, and a dependent Stack = 24·p0_s. */
function unloader(): JsonObject {
  return {
    icons: [{ signal: { name: 'parameter-0' }, index: 1 }],
    entities: [
      {
        entity_number: 1,
        name: 'inserter',
        position: { x: 0.5, y: 0.5 },
        direction: 4,
        control_behavior: {
          circuit_condition: { first_signal: { name: 'parameter-0' }, constant: 24 }
        }
      },
      {
        entity_number: 2,
        name: 'iron-chest',
        position: { x: 1.5, y: 0.5 },
        bar: 3
      },
      {
        entity_number: 3,
        name: 'train-stop',
        position: { x: 3, y: 3 },
        station: '[item=parameter-0] Unload',
        manual_trains_limit: 3
      }
    ],
    wires: [[1, 1, 2, 1]],
    tiles: [{ name: 'stone-path', position: { x: 0, y: 0 } }],
    item: 'blueprint',
    label: 'Unloader',
    description: 'Unloads',
    'snap-to-grid': { x: 4, y: 4 },
    parameters: [
      { type: 'id', name: 'Provide', id: 'parameter-0' },
      { type: 'number', number: '3', name: 'Train Limit' },
      { type: 'number', number: '24', name: 'Stack', formula: '24*p0_s', dependent: true }
    ],
    version: 562954250027018
  }
}

function value(base: JsonObject, index: number, v: ParameterValue['value']): ParameterValue {
  const all = parametersOf(base)
  const parameter = all.find((p) => p.index === index)!
  return { key: keyOf(parameter, all), type: parameter.type, value: v } as ParameterValue
}

const iron = (): ParameterValue => value(unloader(), 0, { name: 'iron-plate' })
const at = (
  offset: { x: number; y: number },
  turns: Placement['turns'] = 0,
  mirror = false
): Placement => ({
  turns,
  mirror,
  offset
})

function parent(extra: JsonObject = {}): BlueprintEnvelope {
  return {
    blueprint: {
      entities: [{ entity_number: 7, name: 'iron-chest', position: { x: 20.5, y: 20.5 } }],
      item: 'blueprint',
      ...extra,
      version: 562954250027018
    }
  }
}

function placeIn(
  envelope: BlueprintEnvelope,
  materialised: Materialised,
  placement: Placement,
  id = 'a'
): { envelope: BlueprintEnvelope; result: PlaceResult } {
  let result: PlaceResult | undefined
  const next = produce(envelope, (draft) => {
    result = place(draft, {
      path: [],
      materialised,
      placement,
      lookup,
      id,
      source: 'src',
      title: 'Unloader'
    })
  })
  return { envelope: next, result: result! }
}

const bp = (envelope: BlueprintEnvelope): JsonObject => envelope['blueprint'] as JsonObject
const list = (b: JsonObject, key: string): JsonObject[] => (b[key] ?? []) as JsonObject[]

describe('fnv1a64', () => {
  it('gives the reference values', () => {
    expect(fnv1a64('')).toBe('cbf29ce484222325')
    expect(fnv1a64('a')).toBe('af63dc4c8601ec8c')
    expect(fnv1a64('foobar')).toBe('85944171f73967e8')
  })

  it('hashes UTF-8 bytes', () => {
    expect(fnv1a64('é')).not.toBe(fnv1a64('e'))
    expect(fnv1a64('é')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('sourceHash and isOutOfDate', () => {
  it('ignores what the parent does not get, and sees what it does', () => {
    const a = unloader()
    const relabelled = { ...unloader(), label: 'Other', icons: [] }
    const moved = unloader()
    list(moved, 'entities')[1]!['bar'] = 4
    expect(sourceHash(relabelled)).toBe(sourceHash(a))
    expect(sourceHash(moved)).not.toBe(sourceHash(a))
  })

  it('adds the formula inputs as a second part, in a stable order', () => {
    const h = sourceHash(unloader(), { p1_s: 50, p0_s: 100 })
    expect(h).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/)
    expect(sourceHash(unloader(), { p0_s: 100, p1_s: 50 })).toBe(h)
    expect(sourceHash(unloader(), {})).toBe(sourceHash(unloader()))
  })

  it('compares game data only when the current hash has it', () => {
    const plain = sourceHash(unloader())
    const withData = sourceHash(unloader(), { p0_s: 100 })
    const otherData = sourceHash(unloader(), { p0_s: 50 })
    expect(isOutOfDate(withData, plain)).toBe(false) // no game data loaded now
    expect(isOutOfDate(withData, withData)).toBe(false)
    expect(isOutOfDate(withData, otherData)).toBe(true)
    expect(isOutOfDate(plain, withData)).toBe(true) // placed without game data
    const changed = unloader()
    changed['entities'] = []
    expect(isOutOfDate(plain, sourceHash(changed))).toBe(true)
  })

  it('lists the stale instances of the sources it knows', () => {
    const plain = sourceHash(unloader())
    const changed = unloader()
    changed['entities'] = []
    const now = sourceHash(changed)
    const instances = [
      { id: 'a', source: 'u', hash: plain },
      { id: 'b', source: 'u', hash: now },
      { id: 'c', source: 'gone', hash: plain }
    ]
    expect([...staleInstances(instances, new Map([['u', now]]))]).toEqual(['a'])
    expect(staleInstances(instances, new Map()).size).toBe(0)
  })
})

describe('formulas', () => {
  const run = (text: string, values: Record<string, number> = {}): number => {
    const f = parseFormula(text)
    if (!f) throw new Error(`no parse: ${text}`)
    return evaluateFormula(f, new Map(Object.entries(values)))
  }

  it('reads the corpus formulas', () => {
    expect(run('8*p0_s', { p0_s: 100 })).toBe(800)
    expect(run('-8*p0_s', { p0_s: 100 })).toBe(-800)
    expect(run('p0_i1+p1_s', { p0_i1: 2, p1_s: 100 })).toBe(102)
    expect(run('4*ts', { ts: 8000 })).toBe(32000)
  })

  it('follows precedence, brackets and spaces', () => {
    expect(run('1+2*3')).toBe(7)
    expect(run(' (1 + 2) * 3 ')).toBe(9)
    expect(run('10-4-3')).toBe(3)
    expect(run('7/2')).toBe(3.5)
    expect(run('-(2+3)')).toBe(-5)
    expect(run('2.5*2')).toBe(5)
  })

  it('refuses what it cannot read', () => {
    for (const bad of ['', '8**2', '8^2', '(1+2', '1+', 'p0_s(', '1 2', 'a.b', '#'])
      expect(parseFormula(bad), bad).toBeNull()
    expect(parseFormula('('.repeat(200) + '1' + ')'.repeat(200))).toBeNull()
  })

  it('lists variables, and has no value for missing ones or a division by zero', () => {
    expect(variablesOf(parseFormula('p0_i1+p1_s*p0_i1')!)).toEqual(['p0_i1', 'p1_s'])
    expect(run('p0_s')).toBeNaN()
    expect(run('1/0')).toBeNaN()
  })
})

describe('computeDependents', () => {
  const filled = (): JsonObject => {
    const b = unloader()
    list(b, 'parameters')[0]!['id'] = 'iron-plate'
    return b
  }

  it('works out formulas with game data, and records the inputs', () => {
    const out = computeDependents(filled(), db)
    expect([...out.values]).toEqual([[24, 2400]])
    expect(out.inputs).toEqual({ p0_s: 100 })
    expect(out.kept).toEqual([])
  })

  it('keeps the literal without game data, or for an unset placeholder', () => {
    expect(computeDependents(filled()).kept.map((k) => k.reason)).toEqual(['needs game data'])
    expect(computeDependents(unloader(), db).kept.map((k) => k.reason)).toEqual([
      'uses the unset parameter Provide'
    ])
  })

  it('reads recipe ingredients, named variables and refuses what it cannot compute', () => {
    const b: JsonObject = {
      parameters: [
        { type: 'id', name: 'Recipe', id: 'iron-gear-wheel', parameter: false },
        { type: 'number', number: '1', formula: 'p0_i1+p0_i2', dependent: true },
        { type: 'number', number: '2', variable: 'ts', formula: '10*p0_s', dependent: true },
        { type: 'number', number: '3', formula: '4*ts', dependent: true },
        { type: 'number', number: '4', formula: 'p0_t', dependent: true },
        { type: 'number', number: '5', formula: 'nope', dependent: true },
        { type: 'number', number: '6', formula: 'p9_s', dependent: true },
        { type: 'number', number: '7', variable: 'a', formula: 'b', dependent: true },
        { type: 'number', number: '8', variable: 'b', formula: 'a', dependent: true },
        { type: 'number', number: '9', formula: '1/0', dependent: true }
      ]
    }
    const out = computeDependents(b, db)
    expect([...out.values]).toEqual([
      [1, 2],
      [2, 1000],
      [3, 4000]
    ])
    expect(out.inputs).toEqual({ p0_i1: 2, p0_i2: 0, p0_s: 100 })
    expect(out.kept.map((k) => [k.parameter.number, k.reason])).toEqual([
      ['4', 'uses p0_t, which the editor cannot work out'],
      ['5', 'uses the unknown variable nope'],
      ['6', 'uses p9_s, which names no id parameter'],
      ['7', 'has a formula that uses itself'],
      ['8', 'has a formula that uses itself'],
      ['9', 'has no value (a division by zero?)']
    ])
  })

  it('reads pN as the parameter with placeholder N, or the one at position N once filled', () => {
    const b: JsonObject = {
      parameters: [
        { type: 'id', id: 'iron-plate', parameter: false },
        { type: 'number', number: '1', formula: 'p0_s', dependent: true },
        { type: 'id', id: 'parameter-1' },
        { type: 'id', id: 'parameter-3' }
      ]
    }
    expect([...computeDependents(b, db).values]).toEqual([[1, 100]])
    // After a rename, p3 is the entry named parameter-3, not the one at position 3.
    list(b, 'parameters')[1]!['formula'] = 'p3_s'
    list(b, 'parameters')[3]!['id'] = 'iron-gear-wheel'
    list(b, 'parameters')[0]!['id'] = 'parameter-3'
    expect(computeDependents(b, db).kept.map((k) => k.reason)).toEqual([
      'uses the unset parameter parameter-3'
    ])
  })

  it('keeps the literal of a first dependent that cannot be worked out', () => {
    const b: JsonObject = {
      parameters: [
        { type: 'id', id: 'iron-plate', parameter: false },
        { type: 'number', number: '5', formula: 'p0_t', dependent: true },
        { type: 'number', number: '5', formula: 'p0_s', dependent: true }
      ]
    }
    const out = computeDependents(b, db)
    expect([...out.values]).toEqual([])
    expect(out.kept.map((k) => k.reason)).toEqual([
      'uses p0_t, which the editor cannot work out',
      'shares its value with another dependent parameter'
    ])
  })

  it('records game data that is loaded but lacks a value, so the hash shows it', () => {
    const b = filled()
    list(b, 'parameters')[0]!['id'] = 'unknown-item'
    const out = computeDependents(b, db)
    expect(out.inputs).toEqual({ p0_s: null })
    expect(sourceHash(b, out.inputs)).toMatch(/:/)
    expect(computeDependents(b).inputs).toEqual({})
  })

  it('lets the first of two dependents with one literal win', () => {
    const b: JsonObject = {
      parameters: [
        { type: 'id', id: 'iron-plate', parameter: false },
        { type: 'number', number: '5', formula: 'p0_s', dependent: true },
        { type: 'number', number: '5', formula: '2*p0_s', dependent: true }
      ]
    }
    const out = computeDependents(b, db)
    expect([...out.values]).toEqual([[5, 100]])
    expect(out.kept.map((k) => k.reason)).toEqual([
      'shares its value with another dependent parameter'
    ])
  })
})

describe('placeholders', () => {
  it('finds placeholders in settings, rich text and the parameter list', () => {
    const b = unloader()
    list(b, 'parameters').push({ type: 'id', id: 'parameter-4' })
    expect([...usedPlaceholders(b)].sort()).toEqual(['parameter-0', 'parameter-4'])
  })

  it('takes free placeholders in order, and reports when they run out', () => {
    const r = renumberPlaceholders(
      new Set(['parameter-1', 'parameter-0']),
      new Set(['parameter-0', 'parameter-2'])
    )
    expect([...r.map]).toEqual([
      ['parameter-0', 'parameter-1'],
      ['parameter-1', 'parameter-3']
    ])
    const all = new Set(Array.from({ length: 9 }, (_, i) => `parameter-${i}`))
    const full = renumberPlaceholders(new Set(['parameter-0', 'parameter-1']), all)
    expect([...full.map]).toEqual([['parameter-0', 'parameter-9']])
    expect(full.clashing).toEqual(['parameter-1'])
  })

  it('never renames onto a placeholder that keeps its name when they run out', () => {
    const parent = new Set(Array.from({ length: 9 }, (_, i) => `parameter-${i}`))
    const r = renumberPlaceholders(new Set(['parameter-0', 'parameter-9']), parent)
    expect([...r.map]).toEqual([['parameter-9', 'parameter-9']])
    expect(r.clashing).toEqual(['parameter-0'])
    const some = renumberPlaceholders(
      new Set(['parameter-0', 'parameter-1', 'parameter-9']),
      new Set(Array.from({ length: 8 }, (_, i) => `parameter-${i}`))
    )
    expect([...some.map]).toEqual([
      ['parameter-9', 'parameter-9'],
      ['parameter-0', 'parameter-8']
    ])
    expect(some.clashing).toEqual(['parameter-1'])
  })
})

describe('materialise', () => {
  it('keeps only the placed parts, and lists unset placeholders with the source title', () => {
    const m = materialise({ title: 'Unloader', blueprint: unloader() })
    expect(Object.keys(m.blueprint)).toEqual(['entities', 'wires', 'tiles', 'item', 'version'])
    expect(m.parameters).toEqual([{ type: 'id', name: 'Unloader: Provide', id: 'parameter-0' }])
    expect(m.placeholders).toEqual(['parameter-0'])
    expect(m.warnings).toEqual(['Unloader: Stack uses the unset parameter Provide, kept at 24.'])
  })

  it('resolves a variant and works out its formulas', () => {
    const m = materialise(
      {
        title: 'Iron',
        blueprint: unloader(),
        variant: { values: [iron(), value(unloader(), 1, 2)] }
      },
      db
    )
    const [inserter, , stop] = list(m.blueprint as JsonObject, 'entities')
    expect(inserter!['control_behavior']).toEqual({
      circuit_condition: { first_signal: { name: 'iron-plate' }, constant: 2400 }
    })
    expect(stop!['station']).toBe('[item=iron-plate] Unload')
    expect(stop!['manual_trains_limit']).toBe(2)
    expect(m.parameters).toEqual([])
    expect(m.placeholders).toEqual([])
    expect(m.warnings).toEqual([])
    expect(m.hash).toMatch(/:/)
  })

  it('names the missing game data in its warning', () => {
    const m = materialise({ title: 'Iron', blueprint: unloader(), variant: { values: [iron()] } })
    expect(m.warnings).toEqual(['Iron: Stack needs game data, kept at 24.'])
    expect(m.hash).not.toMatch(/:/)
    expect(list(m.blueprint as JsonObject, 'entities')[0]!['control_behavior']).toMatchObject({
      circuit_condition: { constant: 24 }
    })
  })

  it('does not change the source', () => {
    const source = unloader()
    materialise({ title: 'Iron', blueprint: source, variant: { values: [iron()] } }, db)
    expect(source).toEqual(unloader())
  })

  it('names an unnamed placeholder after the source', () => {
    const b = unloader()
    delete list(b, 'parameters')[0]!['name']
    expect(materialise({ title: 'U', blueprint: b }).parameters).toEqual([
      { type: 'id', name: 'U', id: 'parameter-0' }
    ])
  })
})

describe('orient', () => {
  const clip = (): Blueprint => materialise({ title: 'U', blueprint: unloader() }).blueprint

  it('turns and mirrors around the origin, whatever the clip transforms pivot on', () => {
    for (const mirror of [false, true])
      for (const turns of [0, 1, 2, 3] as const) {
        const source = clip()
        const out = orient(source, { turns, mirror }, lookup)
        out.entities!.forEach((e, i) =>
          expect(e.position, `${turns} ${mirror}`).toEqual(
            orientPoint(source.entities![i]!.position, { turns, mirror })
          )
        )
        const tile = out.tiles![0]!.position
        const centre = orientPoint({ x: 0.5, y: 0.5 }, { turns, mirror })
        expect({ x: tile.x + 0.5, y: tile.y + 0.5 }).toEqual(centre)
      }
  })

  it('turns directions like a paste', () => {
    const out = orient(clip(), { turns: 1, mirror: false }, lookup)
    expect(out.entities![0]!.direction).toBe(8)
    const mirrored = orient(clip(), { turns: 0, mirror: true }, lookup)
    expect(mirrored.entities![0]!.direction).toBe(12)
  })
})

describe('place', () => {
  it('adds the entities numbered on, with wires, tiles and the instance record', () => {
    const m = materialise(
      { title: 'Iron', blueprint: unloader(), variant: { values: [iron()] } },
      db
    )
    const { envelope, result } = placeIn(parent(), m, at({ x: 10, y: 4 }))
    const b = bp(envelope)
    const ents = list(b, 'entities')
    expect(ents.map((e) => e['entity_number'])).toEqual([7, 8, 9, 10])
    expect(ents[1]!['position']).toEqual({ x: 10.5, y: 4.5 })
    expect(b['wires']).toEqual([[8, 1, 9, 1]])
    expect(b['tiles']).toEqual([{ name: 'stone-path', position: { x: 10, y: 4 } }])
    expect(result.instance).toEqual({
      id: 'a',
      source: 'src',
      title: 'Unloader',
      placement: at({ x: 10, y: 4 }),
      members: [
        { entity: 8, src: 1, name: 'inserter', at: { x: 0.5, y: 0.5 } },
        { entity: 9, src: 2, name: 'iron-chest', at: { x: 1.5, y: 0.5 } },
        { entity: 10, src: 3, name: 'train-stop', at: { x: 3, y: 3 } }
      ],
      tiles: [{ x: 10, y: 4 }],
      parameters: [],
      hash: m.hash
    })
    expect(b['parameters']).toBeUndefined()
    expect(result.warnings).toEqual([])
    expect(() => encode(envelope)).not.toThrow()
  })

  it('places each member where the placement puts its source position', () => {
    const m = materialise({ title: 'U', blueprint: unloader() })
    for (const mirror of [false, true])
      for (const turns of [0, 1, 2, 3] as const) {
        const placement = at({ x: -4, y: 6 }, turns, mirror)
        const { envelope, result } = placeIn(parent(), m, placement)
        const ents = list(bp(envelope), 'entities')
        for (const member of result.instance.members) {
          const e = ents.find((x) => x['entity_number'] === member.entity)!
          const p = orientPoint(member.at, placement)
          expect(e['position']).toEqual({ x: p.x - 4, y: p.y + 6 })
        }
      }
  })

  it('renumbers unset placeholders to free ones and lists them in the parent', () => {
    const m = materialise({ title: 'Unloader', blueprint: unloader() })
    const own = parent({ parameters: [{ type: 'id', name: 'Mine', id: 'parameter-0' }] })
    const first = placeIn(own, m, at({ x: 0, y: 0 }))
    const second = placeIn(first.envelope, m, at({ x: 10, y: 0 }), 'b')
    expect(first.result.instance.parameters).toEqual([{ from: 'parameter-0', to: 'parameter-1' }])
    expect(second.result.instance.parameters).toEqual([{ from: 'parameter-0', to: 'parameter-2' }])
    const b = bp(second.envelope)
    expect(b['parameters']).toEqual([
      { type: 'id', name: 'Mine', id: 'parameter-0' },
      { type: 'id', name: 'Unloader: Provide', id: 'parameter-1' },
      { type: 'id', name: 'Unloader: Provide', id: 'parameter-2' }
    ])
    const stations = list(b, 'entities')
      .filter((e) => e['name'] === 'train-stop')
      .map((e) => e['station'])
    expect(stations).toEqual(['[item=parameter-1] Unload', '[item=parameter-2] Unload'])
    // The source still says parameter-0.
    expect(m.placeholders).toEqual(['parameter-0'])
  })

  it('still places when the placeholders run out, with a warning', () => {
    const full = parent({
      parameters: Array.from({ length: 10 }, (_, i) => ({ type: 'id', id: `parameter-${i}` }))
    })
    const m = materialise({ title: 'Unloader', blueprint: unloader() })
    const { envelope, result } = placeIn(full, m, at({ x: 0, y: 0 }))
    expect(result.instance.parameters).toEqual([])
    expect(list(bp(envelope), 'parameters')).toHaveLength(10)
    expect(result.warnings).toContain(
      "Unloader: no free parameter left for parameter-0; the game will treat it as the parent's own."
    )
  })

  it('warns about overlaps, and refuses half tiles and rails off the rail grid', () => {
    const m = materialise({ title: 'U', blueprint: unloader() })
    const { result } = placeIn(parent(), m, at({ x: 20, y: 20 }))
    expect(result.warnings).toContain('1 entity overlap what is already there.')
    expect(() => placeIn(parent(), m, at({ x: 0.5, y: 0 }))).toThrow(CommandRejected)
    // The train stop is on the rail grid.
    expect(() => placeIn(parent(), m, at({ x: 1, y: 0 }))).toThrow(
      'That would put the rails off the rail grid.'
    )
  })

  it('refuses a missing blueprint and an empty source', () => {
    const m = materialise({ title: 'U', blueprint: unloader() })
    const book: BlueprintEnvelope = { blueprint_book: { item: 'blueprint-book', blueprints: [] } }
    expect(() => placeIn(book, m, at({ x: 0, y: 0 }))).toThrow('That blueprint no longer exists.')
    const empty = materialise({ title: 'E', blueprint: { item: 'blueprint' } })
    expect(() => placeIn(parent(), empty, at({ x: 0, y: 0 }))).toThrow('Nothing to paste.')
  })
})

describe('readLinksFile', () => {
  it('reads a valid file and refuses a broken one', () => {
    const m = materialise({ title: 'U', blueprint: unloader() })
    const { result } = placeIn(parent(), m, at({ x: 0, y: 0 }))
    const file = { version: 1, instances: { '': [result.instance] } }
    expect(readLinksFile(JSON.parse(JSON.stringify(file)))).toEqual(file)
    expect(readLinksFile({ version: 2, instances: {} })).toBeNull()
    expect(
      readLinksFile({
        version: 1,
        instances: { '': [{ ...result.instance, placement: at({ x: 0.5, y: 0 }) }] }
      })
    ).toBeNull()
  })
})
