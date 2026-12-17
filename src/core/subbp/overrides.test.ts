import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { emptyHistory, execute, placeInstance, syncInstances, transformInstances } from '../edit'
import type { DocumentLinks, History, InstanceUpdate, SyncInstancesArgs } from '../edit'
import { fallbackPrototypeLookup, type PrototypeDb } from '../prototypes'
import {
  keyOf,
  parametersOf,
  variantTargets,
  type ParameterChanges,
  type ParameterValue
} from '../variants'
import { materialise, readLinksFile, workOut, type Instance } from '.'

/** An instance's own parameters (docs/spec/11-sub-blueprints.md § Own parameters). */

const lookup = fallbackPrototypeLookup
const db = {
  items: { 'iron-plate': { stackSize: 100 }, coal: { stackSize: 50 } },
  recipes: {},
  entities: {}
} as unknown as PrototypeDb

/** A station like the corpus's: an item, a limit, and stack → wagon → train. */
function station(): JsonObject {
  return {
    entities: [
      {
        entity_number: 1,
        name: 'train-stop',
        position: { x: 1, y: 1 },
        station: '[item=parameter-0] Load',
        manual_trains_limit: 3
      },
      {
        entity_number: 2,
        name: 'decider-combinator',
        position: { x: 4.5, y: 1 },
        control_behavior: {
          circuit_condition: { first_signal: { name: 'parameter-0' }, constant: 1011 }
        }
      },
      {
        entity_number: 3,
        name: 'decider-combinator',
        position: { x: 6.5, y: 1 },
        control_behavior: { circuit_condition: { constant: 40440 } }
      },
      { entity_number: 4, name: 'iron-chest', position: { x: 8.5, y: 0.5 }, bar: 7 }
    ],
    item: 'blueprint',
    parameters: [
      { type: 'id', name: 'Item', id: 'parameter-0' },
      { type: 'number', number: '3', name: 'Max Trains' },
      {
        type: 'number',
        number: '1011',
        name: 'Stack',
        variable: 'stack',
        formula: 'p0_s',
        dependent: true
      },
      {
        type: 'number',
        number: '40440',
        name: 'Wagon',
        variable: 'wagon',
        formula: 'stack*40',
        dependent: true
      }
    ],
    version: 562954250027018
  }
}

const key = (index: number, base = station()): ParameterValue['key'] => {
  const all = variantTargets(base)
  return keyOf(
    all.find((p) => p.index === index)!,
    all
  )
}
const id = (index: number, name: string, base = station()): ParameterValue => ({
  key: key(index, base),
  type: 'id',
  value: { name }
})
const number = (index: number, value: number): ParameterValue => ({
  key: key(index),
  type: 'number',
  value
})

interface Doc {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
  warnings: string[]
}

const at = (x: number): Instance['placement'] => ({
  turns: 0,
  mirror: false,
  offset: { x, y: 0 }
})

/** A parent with `count` stations, `s0`, `s1`, …, each 20 tiles on. */
function grid(count: number): Doc {
  let doc: Doc = {
    envelope: { blueprint: { item: 'blueprint', version: 562954250027018 } },
    links: {},
    history: emptyHistory(),
    warnings: []
  }
  const materialised = materialise({ title: 'Station', blueprint: station() })
  for (let i = 0; i < count; i++) {
    const result = execute(
      doc.envelope,
      doc.history,
      placeInstance,
      { id: `s${i}`, source: 'src', title: 'Station', materialised, placement: at(i * 20), lookup },
      { links: doc.links }
    )
    if (!result.ok) throw new Error(result.message)
    doc = result
  }
  return doc
}

function sync(
  doc: Doc,
  updates: InstanceUpdate[],
  {
    source = station(),
    data = db,
    ...more
  }: Partial<SyncInstancesArgs> & {
    source?: JsonObject
    data?: PrototypeDb | null
  } = {}
): Doc & { changed: boolean } {
  const args: SyncInstancesArgs = {
    updates,
    sources: {
      src: {
        title: 'Station',
        materialised: materialise({ title: 'Station', blueprint: source })
      }
    },
    lookup,
    db: data,
    ...more
  }
  const result = execute(doc.envelope, doc.history, syncInstances, args, { links: doc.links })
  if (!result.ok) throw new Error(result.message)
  return result
}

const change = (
  doc: Doc,
  n: number,
  overrides: ParameterChanges | null,
  more: Parameters<typeof sync>[2] = {}
): Doc & { changed: boolean } => sync(doc, [{ id: `s${n}`, source: 'src', overrides }], more)

const blueprintOf = (doc: Doc): JsonObject => (doc.envelope as { blueprint: JsonObject }).blueprint
/** Instance `n`'s entities, in the source's order. */
function members(doc: Doc, n: number): Record<string, never>[] {
  const entities = blueprintOf(doc)['entities'] as unknown as { entity_number: number }[]
  return doc.links.instances![n]!.members.map(
    (m) => entities.find((e) => e.entity_number === m.entity) as never
  )
}
const constant = (doc: Doc, n: number, member: number): unknown =>
  (members(doc, n)[member] as never as { control_behavior: { circuit_condition: JsonObject } })
    .control_behavior.circuit_condition['constant']
const entries = (doc: Doc): JsonObject[] => (blueprintOf(doc)['parameters'] ?? []) as JsonObject[]
const named = (doc: Doc, name: string): JsonObject | undefined =>
  entries(doc).find((e) => e['name'] === name)

describe('an item for a placeholder', () => {
  it('fills one instance in, works its formulas out and leaves the others alone', () => {
    const before = grid(2)
    const doc = change(before, 1, { values: [id(0, 'iron-plate')] })
    expect(members(doc, 1)[0]!['station']).toBe('[item=iron-plate] Load')
    expect(constant(doc, 1, 1)).toBe(100)
    expect(constant(doc, 1, 2)).toBe(4000)
    expect(members(doc, 0)).toEqual(members(before, 0))
    // The game still asks for the other's, and computes its formulas.
    expect(entries(doc)).toEqual(entries(before))
    expect(doc.warnings).toEqual([])
    expect(doc.links.instances![1]!.entries).toEqual(['name:Max Trains'])
  })

  it('takes the entries along when no other instance needs them', () => {
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate')] })
    expect(entries(doc).map((e) => e['name'])).toEqual(['Max Trains'])
  })

  it('keeps the formulas with a warning without game data', () => {
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate')] }, { data: null })
    expect(named(doc, 'Stack')).toMatchObject({ formula: 'p0_s', number: '1011' })
    expect(doc.warnings).toEqual([
      expect.stringContaining('Stack reads parameter-0, which it fills in'),
      'Station: load game data and update it to work its formulas out.'
    ])
  })

  it('works out a formula that reads the item by its place, with another placeholder', () => {
    // The only item is `parameter-1`, first in the list, and the formula says `p0_s`.
    const base = station()
    ;(base['parameters'] as JsonObject[])[0]!['id'] = 'parameter-1'
    const worked = (name: string): ReturnType<typeof workOut> =>
      workOut(base, { values: [id(0, name, base)] }, db)
    expect([...worked('iron-plate').values]).toEqual([
      [2, 100],
      [3, 4000]
    ])
    // Given another placeholder, the formula follows it; left alone, it stays.
    expect(worked('parameter-2').formulas.get(2)).toBe('p2_s')
    expect(workOut(base, { values: [] }, db).formulas.size).toBe(0)
  })

  it('keeps what a formula still reads from the game', () => {
    const source = station()
    ;(source['parameters'] as JsonObject[])[3]!['formula'] = 'stack*max'
    ;(source['parameters'] as JsonObject[])[1]!['variable'] = 'max'
    const out = workOut(source, { values: [id(0, 'iron-plate', source)] }, db)
    expect([...out.values]).toEqual([[2, 100]])
    expect([...out.formulas]).toEqual([[3, '100*max']])
  })

  it('works out what the source’s variant filled in, once the instance has its own', () => {
    const source = materialise({
      title: 'Iron',
      blueprint: station(),
      variant: { values: [id(0, 'iron-plate')] }
    }).source
    const same = workOut(source, { values: [number(1, 5)] }, db)
    expect([...same.values]).toEqual([
      [2, 100],
      [3, 4000]
    ])
    const coal = workOut(source, { values: [id(0, 'coal', source)] }, db)
    expect(coal.values.get(3)).toBe(2000)
    // Back to a placeholder: the formula reads it, and the game asks for it.
    const asked = workOut(source, { values: [id(0, 'parameter-2', source)] }, db)
    expect([...asked.formulas]).toEqual([[2, 'p2_s']])
  })
})

describe('numbers and formulas', () => {
  it('gives a changed number an entry of its own', () => {
    const doc = change(grid(2), 1, { values: [number(1, 5)] })
    expect(members(doc, 1)[0]!['manual_trains_limit']).toBe(5)
    expect(members(doc, 0)[0]!['manual_trains_limit']).toBe(3)
    expect(named(doc, 'Max Trains')!['number']).toBe('3')
    expect(named(doc, 'Max Trains 2')!['number']).toBe('5')
    expect(doc.warnings).toEqual([])
  })

  it('gives a changed formula, and those that read it, their own variables and literals', () => {
    const doc = change(grid(2), 1, {
      values: [],
      formulas: [{ key: key(2), type: 'number', formula: 'p0_s/2' }]
    })
    expect(named(doc, 'Stack')).toMatchObject({ variable: 'stack', formula: 'p0_s' })
    expect(named(doc, 'Wagon')).toMatchObject({ variable: 'wagon', formula: 'stack*40' })
    expect(named(doc, 'Stack 2')).toMatchObject({
      variable: 'stack_2',
      formula: 'p0_s/2',
      number: '1012'
    })
    expect(named(doc, 'Wagon 2')).toMatchObject({
      variable: 'wagon_2',
      formula: 'stack_2*40',
      number: '40441'
    })
    expect([constant(doc, 0, 1), constant(doc, 1, 1)]).toEqual([1011, 1012])
    expect([constant(doc, 0, 2), constant(doc, 1, 2)]).toEqual([40440, 40441])
    expect(doc.warnings).toEqual([])
  })

  it('does not mix up an instance placed later', () => {
    const doc = change(grid(1), 0, { values: [number(1, 5)] })
    const materialised = materialise({ title: 'Station', blueprint: station() })
    const placed = execute(
      doc.envelope,
      doc.history,
      placeInstance,
      { id: 'late', source: 'src', title: 'Station', materialised, placement: at(40), lookup },
      { links: doc.links }
    )
    if (!placed.ok) throw new Error(placed.message)
    expect(placed.warnings).toEqual([])
    expect(named(placed, 'Max Trains')!['number']).toBe('3')
  })

  it('keeps names and variables the user gave', () => {
    const doc = change(grid(2), 1, {
      values: [number(1, 5)],
      names: [{ key: key(1), type: 'number', name: 'Coal trains' }],
      variables: [{ key: key(2), type: 'number', variable: 'coal_stack' }]
    })
    expect(named(doc, 'Coal trains')!['number']).toBe('5')
    expect(named(doc, 'Stack 2')).toMatchObject({ variable: 'coal_stack' })
    expect(named(doc, 'Wagon 2')).toMatchObject({ formula: 'coal_stack*40' })
  })

  it('gives formulas of a renamed placeholder their own entries', () => {
    const doc = change(grid(2), 1, { values: [id(0, 'parameter-1')] })
    expect(
      entries(doc)
        .filter((e) => e['type'] === 'id')
        .map((e) => e['id'])
    ).toEqual(['parameter-0', 'parameter-1'])
    expect(named(doc, 'Stack 2')).toMatchObject({ formula: 'p1_s' })
    expect(named(doc, 'Stack')).toMatchObject({ formula: 'p0_s' })
  })

  it('warns when the game would change a number together with another parameter', () => {
    const doc = change(grid(2), 1, { values: [{ ...number(4, 3), key: key(4) }] })
    expect(members(doc, 1)[3]!['bar']).toBe(3)
    expect(doc.warnings).toEqual([
      'Station: Amount 7 is now 3, the same as Max Trains; the game will change them together.'
    ])
  })
})

describe('an instance of a variant', () => {
  it('asks in game again for an item the variant filled in', () => {
    const source = materialise({
      title: 'Iron',
      blueprint: station(),
      variant: { values: [id(0, 'iron-plate')] }
    }).source
    const doc = change(
      sync(grid(1), [{ id: 's0', source: 'src' }], { source }),
      0,
      { values: [id(0, 'parameter-2', source)] },
      { source }
    )
    expect(members(doc, 0)[0]!['station']).toBe('[item=parameter-2] Load')
    expect(named(doc, 'Item')).toEqual({ type: 'id', name: 'Item', id: 'parameter-2' })
    expect(named(doc, 'Stack 2')).toMatchObject({ formula: 'p2_s' })
    expect(doc.warnings).toEqual([])
  })
})

describe('review fixes', () => {
  const list = (source: JsonObject): JsonObject[] => source['parameters'] as JsonObject[]
  const dependent = (number: string, name: string, formula: string): JsonObject => ({
    type: 'number',
    number,
    name,
    formula,
    dependent: true
  })

  it('picks a literal for a number too large to count on from', () => {
    const source = station()
    list(source)[2]!['number'] = '-18014398509481984'
    const doc = change(
      grid(1),
      0,
      { values: [], names: [{ key: key(2, source), type: 'number', name: 'Mine' }] },
      { source }
    )
    expect(named(doc, 'Mine')!['number']).toBe('1')
  })

  it('renames a placeholder it just translated only once', () => {
    const base = station()
    list(base).push({ type: 'id', name: 'Other', id: 'parameter-2' }, dependent('77', 'B', 'p2_s'))
    const source = materialise({
      title: 'Iron',
      blueprint: base,
      variant: { values: [id(0, 'iron-plate', base)] }
    }).source
    const doc = change(
      grid(1),
      0,
      { values: [id(0, 'parameter-2', source), id(4, 'parameter-3', source)] },
      { source }
    )
    expect(named(doc, 'Stack 2')!['formula']).toBe('p2_s')
    expect(named(doc, 'B 2')!['formula']).toBe('p3_s')
  })

  it('does not pick a number it worked out', () => {
    const source = station()
    list(source).splice(
      2,
      2,
      dependent('101', 'A', 'p0_s'),
      { type: 'number', number: '9', name: 'Limit', variable: 'limit' },
      dependent('99', 'B', 'p0_s*limit')
    )
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate', source)] }, { source })
    expect(named(doc, 'B 2')).toMatchObject({ formula: '100*limit', number: '102' })
  })

  it('leaves formulas that share a literal but differ to the game, with a warning', () => {
    const source = station()
    list(source).splice(2, 2, dependent('1011', 'A', 'p0_s'), dependent('1011', 'B', '2*p0_s'))
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate', source)] }, { source })
    expect(named(doc, 'A 2')).toMatchObject({ formula: '100', number: '1012' })
    expect(named(doc, 'B 2')).toMatchObject({ formula: '2*100', number: '1012' })
    expect(doc.warnings).toEqual([
      'Station: A and B share a value in the source but need different ones, so their formulas were not worked out.'
    ])
  })

  it('passes on what is wrong with the changes themselves', () => {
    const source = station()
    list(source).push({ type: 'number', number: '3', name: 'Other limit' })
    const doc = change(
      grid(1),
      0,
      {
        values: [
          { key: key(1, source), type: 'number', value: 4 },
          { key: key(4, source), type: 'number', value: 9 }
        ],
        formulas: [{ key: key(2, source), type: 'number', formula: 'unknown+1' }]
      },
      { source }
    )
    expect(doc.warnings).toContain(
      'Station: Max Trains and Other limit both hold 3 in the source, so they cannot differ: Other limit gets 4, not 9.'
    )
    expect(doc.warnings).toContain(
      "Station: The formula of Stack reads unknown, which is no parameter's variable."
    )
  })

  it('picks again when the source starts using what it picked', () => {
    const half: ParameterChanges = {
      values: [],
      formulas: [{ key: key(2), type: 'number', formula: 'p0_s/2' }]
    }
    const doc = change(grid(1), 0, half)
    expect(named(doc, 'Stack 2')!['number']).toBe('1012')
    const source = station()
    list(source).push({ type: 'number', number: '1012', name: 'Extra' })
    const updated = sync(doc, [{ id: 's0', source: 'src' }], { source })
    expect(named(updated, 'Extra')!['number']).toBe('1012')
    expect(named(updated, 'Stack 2')!['number']).toBe('1013')
    expect(sync(updated, [{ id: 's0', source: 'src' }], { source }).changed).toBe(false)
  })

  it('does not pick what a later source in the same update uses', () => {
    const other = station()
    list(other)[2]!['number'] = '1012'
    const doc = sync(
      grid(2),
      [
        {
          id: 's0',
          source: 'src',
          overrides: {
            values: [],
            formulas: [{ key: key(2), type: 'number', formula: 'p0_s/2' }]
          }
        },
        { id: 's1', source: 'other' }
      ],
      {
        sources: Object.fromEntries(
          Object.entries({ src: station(), other }).map(([name, blueprint]) => [
            name,
            { title: name, materialised: materialise({ title: name, blueprint }) }
          ])
        )
      }
    )
    expect(named(doc, 'Stack 2')!['number']).toBe('1013')
  })

  it('compares shared literals as numbers', () => {
    const source = station()
    list(source).splice(2, 2, dependent('01011', 'A', 'p0_s'), dependent('1011', 'B', '2*p0_s'))
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate', source)] }, { source })
    expect(named(doc, 'A 2')).toMatchObject({ formula: '100', number: '1012' })
    expect(named(doc, 'B 2')).toMatchObject({ formula: '2*100', number: '1012' })
    expect(doc.warnings).toEqual([expect.stringContaining('A and B share a value in the source')])
  })

  it('reads a source whose parameters are no list', () => {
    const source = { ...station(), parameters: {} }
    const bar = variantTargets(source).find((p) => p.number === '7')!
    const doc = change(
      grid(1),
      0,
      {
        values: [{ key: keyOf(bar, variantTargets(source)), type: 'number', value: 9 }]
      },
      { source }
    )
    expect(members(doc, 0)[3]!['bar']).toBe(9)
  })

  it('leaves a placeholder numbered past 1000 in a formula as it is', () => {
    const source = station()
    list(source)[3]!['formula'] = 'p0_s+p1000_s'
    const out = workOut(source, { values: [id(0, 'iron-plate', source)] }, db)
    expect(out.formulas.get(3)).toBe('100+p1000_s')
    const doc = change(grid(1), 0, { values: [id(0, 'iron-plate', source)] }, { source })
    expect(named(doc, 'Wagon 2')!['formula']).toBe('100+p1000_s')
  })

  it('does not warn about the literal of a parameter it worked out', () => {
    const bar: ParameterValue = { ...number(4, 1011), key: key(4) }
    const filled = change(grid(1), 0, { values: [id(0, 'iron-plate'), bar] })
    expect(filled.warnings).toEqual([])
    const without = change(grid(1), 0, { values: [bar] }, { data: null })
    expect(without.warnings).toEqual([
      'Station: Amount 7 is now 1011, the same as Stack; the game will change them together.'
    ])
  })

  describe('a number another instance of the update works out', () => {
    const picks: ParameterChanges = {
      values: [],
      formulas: [{ key: key(2), type: 'number', formula: 'p0_s/2' }]
    }
    // Wagon becomes 100 + 912 = 1012, the first free number after Stack's.
    const works: ParameterChanges = {
      values: [id(0, 'iron-plate')],
      formulas: [{ key: key(3), type: 'number', formula: 'stack+912' }]
    }
    const updates: InstanceUpdate[] = [
      { id: 's0', source: 'src', overrides: picks },
      { id: 's1', source: 'src', overrides: works }
    ]

    it.each([
      ['first', updates],
      ['last', [...updates].reverse()]
    ])('is not picked by an instance that comes %s', (_, jobs) => {
      const doc = sync(grid(2), jobs)
      expect([constant(doc, 0, 1), constant(doc, 1, 2)]).toEqual([1013, 1012])
      expect(named(doc, 'Stack 2')!['number']).toBe('1013')
      expect(doc.warnings).toEqual([])
    })

    it('is not kept by an instance that picked it before', () => {
      const before = change(grid(2), 0, picks)
      expect(constant(before, 0, 1)).toBe(1012)
      const doc = sync(before, updates)
      expect([constant(doc, 0, 1), constant(doc, 1, 2)]).toEqual([1013, 1012])
      expect(doc.warnings).toEqual([])
      expect(sync(doc, updates).changed).toBe(false)
    })

    it('warns when the source puts another parameter in the place of the one picked', () => {
      const other = station()
      const extra = { type: 'number', number: '1012', name: 'Extra', variable: 'stack_2' }
      list(other).push(extra)
      const doc = sync(change(grid(2), 0, picks), [{ id: 's0', source: 'other' }, updates[1]!], {
        sources: Object.fromEntries(
          Object.entries({ src: station(), other }).map(([title, blueprint]) => [
            title,
            { title, materialised: materialise({ title, blueprint }) }
          ])
        )
      })
      expect(named(doc, 'Extra')).toEqual(extra)
      expect(doc.warnings).toEqual([
        'src: Wagon is 1012, the same as Extra; the game will change them together.'
      ])
    })

    it('does not pick what another instance keeps when the parent has lost the entries', () => {
      const both = change(change(grid(2), 0, picks), 1, picks)
      expect([constant(both, 0, 1), constant(both, 1, 1)]).toEqual([1012, 1013])
      const lost: Doc = {
        ...both,
        envelope: { blueprint: { ...blueprintOf(both), parameters: [] } } as BlueprintEnvelope
      }
      const source = station()
      list(source).push({ type: 'number', number: '1013', name: 'Extra', variable: 'stack_3' })
      const doc = sync(
        lost,
        ['s0', 's1'].map((i) => ({ id: i, source: 'src' })),
        { source }
      )
      expect([constant(doc, 0, 1), constant(doc, 1, 1)]).toEqual([1012, 1014])
      expect(named(doc, 'Stack 2')!['variable']).toBe('stack_2')
      expect(named(doc, 'Stack 3')!['variable']).toBe('stack_4')
    })
  })

  it('cuts a picked variable to what the record holds', () => {
    const source = station()
    const long = 's'.repeat(199)
    list(source)[2]!['variable'] = long
    list(source)[3]!['formula'] = `${long}*40`
    const picks: ParameterChanges = {
      values: [],
      formulas: [{ key: key(2, source), type: 'number', formula: 'p0_s/2' }]
    }
    const doc = change(grid(1), 0, picks, { source })
    const variable = `${'s'.repeat(198)}_2`
    expect(named(doc, 'Stack 2')!['variable']).toBe(variable)
    expect(named(doc, 'Wagon 2')!['formula']).toBe(`${variable}*40`)
    expect(sync(doc, [{ id: 's0', source: 'src' }], { source }).changed).toBe(false)
  })
})

describe('updates', () => {
  const own: ParameterChanges = {
    values: [number(1, 5)],
    formulas: [{ key: key(2), type: 'number', formula: 'p0_s/2' }]
  }

  it('changes nothing for an unchanged source, also after others picked names', () => {
    let doc = change(grid(3), 1, own)
    doc = change(doc, 2, own)
    expect(named(doc, 'Stack 3')).toMatchObject({ variable: 'stack_3', number: '1013' })
    // The first one's names are free again, and the second keeps its own.
    doc = change(doc, 1, null)
    expect(named(doc, 'Stack 2')).toBeUndefined()
    const again = sync(
      doc,
      ['s0', 's1', 's2'].map((i) => ({ id: i, source: 'src' }))
    )
    expect(again.changed).toBe(false)
  })

  it('keeps its parameters over a changed source, without counting as out of date', () => {
    const doc = change(grid(2), 1, own)
    expect(doc.links.instances![1]!.hash).toBe(doc.links.instances![0]!.hash)
    const source = station()
    ;(source['entities'] as JsonObject[])[3]!['bar'] = 9
    const updated = sync(
      doc,
      ['s0', 's1'].map((i) => ({ id: i, source: 'src' })),
      { source }
    )
    expect(members(updated, 1)[3]!['bar']).toBe(9)
    expect(members(updated, 1)[0]!['manual_trains_limit']).toBe(5)
    expect(named(updated, 'Stack 2')).toMatchObject({ formula: 'p0_s/2', number: '1012' })
  })

  it('keeps a change whose parameter is gone, with a warning', () => {
    const doc = change(grid(1), 0, own)
    const source = station()
    ;(source['parameters'] as JsonObject[]).splice(1, 1)
    const updated = sync(doc, [{ id: 's0', source: 'src' }], { source })
    expect(updated.warnings).toEqual([
      'Station: Max Trains (was 3, set to 5) is no longer in the source.'
    ])
    expect(updated.links.instances![0]!.overrides!.values).toHaveLength(1)
  })

  it('goes back to the source’s parameters, leaving nothing behind', () => {
    const before = grid(2)
    const doc = change(change(before, 1, own), 1, null)
    expect(doc.envelope).toEqual(before.envelope)
    expect(doc.links).toEqual(before.links)
  })

  it('removes its own entries with the instance', () => {
    const doc = change(grid(2), 1, own)
    const result = execute(
      doc.envelope,
      doc.history,
      transformInstances,
      {
        // Four entities each: the second station's.
        indexes: [4, 5, 6, 7],
        lookup,
        transform: { kind: 'delete' }
      },
      { links: doc.links }
    )
    if (!result.ok) throw new Error(result.message)
    expect(entries(result).map((e) => e['name'])).toEqual(['Item', 'Max Trains', 'Stack', 'Wagon'])
  })

  it('is one step with its own label, and survives the links file', () => {
    const doc = change(grid(1), 0, own, { label: 'Set Max Trains' })
    expect(doc.history.undo.at(-1)!.label).toBe('Set Max Trains')
    const { instances } = doc.links
    expect(readLinksFile(JSON.parse(JSON.stringify({ version: 2, instances })))).toEqual({
      version: 2,
      instances
    })
    expect(parametersOf(blueprintOf(doc))).toHaveLength(4)
  })
})

describe('filled in before placing', () => {
  /** Places station `s<n>` at `x` with its own parameters, as one command. */
  function placeOwn(doc: Doc, n: number, overrides: ParameterChanges): Doc {
    const materialised = materialise({ title: 'Station', blueprint: station() })
    const result = execute(
      doc.envelope,
      doc.history,
      placeInstance,
      {
        id: `s${n}`,
        source: 'src',
        title: 'Station',
        materialised,
        placement: at(n * 20),
        lookup,
        db,
        overrides
      },
      { links: doc.links }
    )
    if (!result.ok) throw new Error(result.message)
    return result
  }

  it('gives what placing and then changing gives, in one undo step', () => {
    const own: ParameterChanges = { values: [id(0, 'iron-plate'), number(1, 5)] }
    const doc = placeOwn(grid(1), 1, own)
    const after = change(grid(2), 1, own)
    expect(doc.envelope).toEqual(after.envelope)
    expect(doc.links).toEqual(after.links)
    expect(members(doc, 1)[0]!['station']).toBe('[item=iron-plate] Load')
    expect(doc.history.undo).toHaveLength(2)
    expect(doc.history.undo.at(-1)!.label).toBe('Place Station')
  })

  it('places as the source when nothing is filled in', () => {
    const doc = placeOwn(grid(1), 1, { values: [] })
    expect(doc.envelope).toEqual(grid(2).envelope)
    expect(doc.links.instances![1]!.overrides).toBeUndefined()
  })
})
