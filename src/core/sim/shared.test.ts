import { describe, expect, it } from 'vitest'
import { parseScenario, type Scenario } from './scenario'
import {
  bindShared,
  matchSlots,
  referencedEntities,
  sanitizeSharedIndex,
  searchShared,
  toShared,
  type SlotEntity
} from './shared'

function scenario(extra: Record<string, unknown>): Scenario {
  const parsed = parseScenario({ version: 1, id: 'run', name: 'Run', seed: 0, ...extra })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}

const IRON = { type: 'item', name: 'iron-plate' }
const constant = { kind: 'constant', signals: [{ signal: IRON, count: 5 }] }

/** A chest (3) with a source, a stop (7) named by an arrival, and a network on the chest. */
const run = (): Scenario =>
  scenario({
    sources: [{ target: { entity: 3 }, reading: 'contents', track: constant }],
    injections: [{ network: { entity: { entity: 3 }, connector: 1 }, track: constant }],
    trains: [{ id: 1, cargo: [] }],
    arrivals: [{ train: 1, station: 'Iron', stop: { entity: 7 }, tick: 0, leave: [] }]
  })

const entities: SlotEntity[] = [
  { entity: 3, name: 'iron-chest', type: 'container' },
  { entity: 7, name: 'train-stop', type: 'train-stop', station: '[item=iron-plate] Iron' }
]

describe('saving to the scenario library', () => {
  it('turns every entity reference into a slot', () => {
    expect(referencedEntities(run())).toEqual([3, 7])
    const shared = toShared(run(), entities)
    expect(shared.slots).toEqual([
      { id: 's3', label: 'iron-chest', match: { name: 'iron-chest', type: 'container' } },
      { id: 's7', label: 'Iron stop', match: { station: '[item=iron-plate] Iron' } }
    ])
    expect(shared.sources[0]!.target).toEqual({ slot: 's3' })
    expect(shared.injections[0]!.network.entity).toEqual({ slot: 's3' })
    expect(shared.arrivals[0]!.stop).toEqual({ slot: 's7' })
    expect(referencedEntities(shared)).toEqual([])
  })

  it('numbers repeated labels, and labels entities it does not know by number', () => {
    const s = scenario({
      sources: [
        { target: { entity: 3 }, reading: 'contents', track: constant },
        { target: { entity: 4 }, reading: 'contents', track: constant },
        { target: { entity: 9 }, reading: 'contents', track: constant }
      ]
    })
    const shared = toShared(s, [...entities, { entity: 4, name: 'iron-chest' }])
    expect(shared.slots!.map((x) => x.label)).toEqual(['iron-chest', 'iron-chest 2', 'entity #9'])
    expect(shared.slots![2]!.match).toEqual({})
  })

  it('cuts long station names so labels, " stop" and numbers fit in 100 characters', () => {
    const long = 'x'.repeat(100)
    const s = scenario({
      sources: [
        { target: { entity: 1 }, reading: 'contents', track: constant },
        { target: { entity: 2 }, reading: 'contents', track: constant }
      ]
    })
    const shared = toShared(s, [
      { entity: 1, name: 'train-stop', station: long },
      { entity: 2, name: 'train-stop', station: `${long}y` }
    ])
    expect(shared.slots!.map((x) => x.label)).toEqual([
      `${'x'.repeat(95)} stop`,
      `${'x'.repeat(93)} stop 2`
    ])
    expect(parseScenario(JSON.parse(JSON.stringify(shared))).ok).toBe(true)
  })

  it('never gives a new slot the id of an unbound slot reference', () => {
    // Applied with s3 bound to entity 7 and s7 left unbound: sharing again
    // must not merge entity 7 with the unbound reference.
    const applied = bindShared(toShared(run(), entities), new Map([['s3', 7]]), 'shared-id', 'run')
    expect(applied.arrivals[0]!.stop).toEqual({ slot: 's7' })
    const again = toShared(applied, entities)
    expect(again.slots!.map((x) => x.id)).toEqual(['s7-2'])
    expect(again.sources[0]!.target).toEqual({ slot: 's7-2' })
    expect(again.arrivals[0]!.stop).toEqual({ slot: 's7' })
  })
})

describe('applying a shared scenario', () => {
  const shared = toShared(run(), entities)

  it('matches stops by station (exact, then loose) and others by a unique name or type', () => {
    const target: SlotEntity[] = [
      { entity: 10, name: 'steel-chest', type: 'container' },
      { entity: 11, name: 'train-stop', type: 'train-stop', station: 'IRON' }
    ]
    expect(matchSlots(shared.slots!, target)).toEqual(
      new Map([
        ['s3', 10],
        ['s7', 11]
      ])
    )
  })

  it('leaves a slot unbound when several entities fit, and never binds one entity twice', () => {
    const target: SlotEntity[] = [
      { entity: 10, name: 'steel-chest', type: 'container' },
      { entity: 12, name: 'wooden-chest', type: 'container' }
    ]
    expect(matchSlots(shared.slots!, target).get('s3')).toBeUndefined()
    const two = toShared(
      scenario({
        sources: [
          { target: { entity: 3 }, reading: 'contents', track: constant },
          { target: { entity: 4 }, reading: 'contents', track: constant }
        ]
      }),
      [...entities, { entity: 4, name: 'iron-chest', type: 'container' }]
    )
    const one: SlotEntity[] = [{ entity: 20, name: 'iron-chest', type: 'container' }]
    expect(matchSlots(two.slots!, one)).toEqual(
      new Map([
        ['s3', 20],
        ['s4', undefined]
      ])
    )
  })

  it('binds the mapped slots, keeps unmapped ones as slots, and notes where it came from', () => {
    const bound = bindShared(shared, new Map([['s3', 10]]), 'shared-id', 'new-id')
    expect(bound.id).toBe('new-id')
    expect(bound.from).toBe('shared-id')
    expect(bound.slots).toBeUndefined()
    expect(bound.sources[0]!.target).toEqual({ entity: 10 })
    expect(bound.arrivals[0]!.stop).toEqual({ slot: 's7' })
    expect(parseScenario(JSON.parse(JSON.stringify(bound))).ok).toBe(true)
  })

  it('gives an arrival the station name of the stop its slot binds to', () => {
    const target: SlotEntity[] = [{ entity: 11, name: 'train-stop', station: 'IRON' }]
    const bound = bindShared(shared, new Map([['s7', 11]]), 'shared-id', 'new-id', target)
    expect(bound.arrivals[0]).toMatchObject({ station: 'IRON', stop: { entity: 11 } })
  })
})

describe('the shared index', () => {
  const entry = (id: string, title: string, updatedAt: string): Record<string, unknown> => ({
    id,
    title,
    slots: ['Iron stop'],
    createdAt: updatedAt,
    updatedAt
  })
  const a = '00000000-0000-4000-8000-00000000000a'
  const b = '00000000-0000-4000-8000-00000000000b'

  it('keeps valid entries, first of each id', () => {
    const index = sanitizeSharedIndex({
      entries: [entry(a, 'Provider', '1'), entry(a, 'Dup', '2'), { id: 'x' }, entry(b, 'Req', '3')]
    })
    expect(index.entries.map((e) => e.title)).toEqual(['Provider', 'Req'])
    expect(sanitizeSharedIndex(null).entries).toEqual([])
  })

  it('searches titles and slot labels, newest first', () => {
    const index = sanitizeSharedIndex({
      entries: [entry(a, 'Provider', '1'), entry(b, 'Req', '3')]
    })
    expect(searchShared(index, '').map((e) => e.title)).toEqual(['Req', 'Provider'])
    expect(searchShared(index, 'prov iron').map((e) => e.title)).toEqual(['Provider'])
    expect(searchShared(index, 'copper')).toEqual([])
  })
})
