import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import { buildPrototypeDb, fallbackPrototypeLookup as lookup } from '../prototypes'
import {
  defaultImportFrom,
  defaultRequestCount,
  emptyHistory,
  execute,
  newSection,
  nonEmpty,
  planetChoices,
  requestForm,
  sectionsOf,
  setEntityProperty,
  undo,
  withRequestFlag,
  withSectionFilter,
  withSectionKey,
  withSections
} from '.'

const db = buildPrototypeDb(
  {
    planet: {
      vulcanus: { name: 'vulcanus', order: 'b[vulcanus]' },
      nauvis: { name: 'nauvis', order: 'a[nauvis]' },
      gleba: { name: 'gleba', order: 'c[gleba]' }
    },
    item: {
      'iron-plate': { name: 'iron-plate', stack_size: 100 },
      'space-platform-foundation': { name: 'space-platform-foundation', stack_size: 50 }
    }
  } as never,
  { gameVersion: '2.1.25', mods: [] }
)

// The hub of space_science_platform.txt.
const hubRequests: JsonObject = {
  sections: [
    { index: 1 },
    {
      index: 2,
      filters: [
        {
          index: 1,
          name: 'space-platform-foundation',
          quality: 'normal',
          comparator: '=',
          count: 200,
          import_from: 'nauvis'
        }
      ],
      active: false
    }
  ],
  request_from_buffers: true
}

describe('requestForm', () => {
  it('knows which logistic chests request', () => {
    expect(requestForm('logistic-container', { logisticMode: 'requester' })).toEqual({
      importFrom: false,
      requestFromBuffers: true,
      trashNotRequested: true
    })
    expect(requestForm('logistic-container', { logisticMode: 'buffer' })?.requestFromBuffers).toBe(
      false
    )
    expect(requestForm('logistic-container', { logisticMode: 'storage' })).toBeUndefined()
    expect(requestForm('logistic-container', { logisticMode: 'constructor' })).toBeUndefined()
    expect(requestForm('logistic-container', undefined)).toBeUndefined()
  })

  it('gives hubs an import-from planet, and nothing to plain types', () => {
    expect(requestForm('space-platform-hub', undefined)?.importFrom).toBe(true)
    expect(requestForm('roboport', undefined)).toEqual({
      importFrom: false,
      requestFromBuffers: false,
      trashNotRequested: false
    })
    expect(requestForm('container', undefined)).toBeUndefined()
    expect(requestForm('toString', undefined)).toBeUndefined()
    expect(requestForm(undefined, undefined)).toBeUndefined()
  })
})

describe('request filters', () => {
  const section = sectionsOf(hubRequests)[1]!

  it('adds requests as the game writes them: stack size, nauvis', () => {
    const empty = sectionsOf(hubRequests)[0]!
    const next = withSectionFilter(
      empty,
      0,
      { signal: { name: 'iron-plate' } },
      { count: defaultRequestCount(db, 'iron-plate'), importFrom: defaultImportFrom(db) }
    )
    // As the requester chests of 2.4GW_nuclear.txt.
    expect(next).toEqual({
      index: 1,
      filters: [
        {
          index: 1,
          name: 'iron-plate',
          quality: 'normal',
          comparator: '=',
          count: 100,
          import_from: 'nauvis'
        }
      ]
    })
  })

  it('sets and removes a maximum after the count, and changes the planet', () => {
    const max = withSectionFilter(section, 0, { maxCount: 400 })
    const filter = (max['filters'] as JsonObject[])[0]!
    expect(Object.keys(filter)).toEqual([
      'index',
      'name',
      'quality',
      'comparator',
      'count',
      'max_count',
      'import_from'
    ])
    expect(filter['max_count']).toBe(400)
    const none = withSectionFilter(max, 0, { maxCount: undefined })
    expect(none).toEqual(section)
    const planet = withSectionFilter(section, 0, { importFrom: 'vulcanus' })
    expect((planet['filters'] as JsonObject[])[0]!['import_from']).toBe('vulcanus')
  })

  it('sets group and multiplier, removing their defaults', () => {
    const named = withSectionKey(section, 'group', 'Platform')
    expect(Object.keys(named)).toEqual(['index', 'filters', 'group', 'active'])
    expect(withSectionKey(named, 'group', '')).toEqual(section)
    const doubled = withSectionKey(section, 'multiplier', 2.5)
    expect(doubled['multiplier']).toBe(2.5)
    expect(withSectionKey(doubled, 'multiplier', 1)).toEqual(section)
  })

  it('switches trash and buffer requests, omitting what is left empty', () => {
    expect(withRequestFlag(hubRequests, 'trash_not_requested', true)).toEqual({
      ...hubRequests,
      trash_not_requested: true
    })
    const rest = { sections: hubRequests['sections'] }
    expect(withRequestFlag(hubRequests, 'request_from_buffers', false)).toEqual(rest)
    expect(withRequestFlag(undefined, 'trash_not_requested', true)).toEqual({
      trash_not_requested: true
    })
    expect(
      withRequestFlag({ trash_not_requested: true }, 'trash_not_requested', false)
    ).toBeUndefined()
    expect(nonEmpty(withSections(undefined, []))).toBeUndefined()
    expect(withSections(undefined, [newSection([])])).toEqual({ sections: [{ index: 1 }] })
  })

  it('round-trips a request edit through the command and undo', () => {
    const doc: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        entities: [
          {
            entity_number: 1,
            name: 'requester-chest',
            position: { x: 0.5, y: 0.5 },
            request_filters: { sections: [{ index: 1 }] }
          }
        ],
        version: 562954250027018
      }
    }
    const value = withSections({ sections: [{ index: 1 }] }, [
      withSectionFilter({ index: 1 }, 0, { signal: { name: 'iron-plate' } }, { count: 100 })
    ])
    const result = execute(
      doc,
      emptyHistory(),
      setEntityProperty,
      { path: [], indexes: [0], lookup, key: 'request_filters', value, label: 'Set request' },
      { activePath: [], now: 0 }
    )
    if (!result.ok) throw new Error(result.message)
    const entity = ((result.envelope['blueprint'] as JsonObject)['entities'] as JsonObject[])[0]!
    expect(entity['request_filters']).toEqual({
      sections: [
        {
          index: 1,
          filters: [
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }
          ]
        }
      ]
    })
    expect(encode(undo(result.envelope, result.history)!.envelope)).toBe(encode(doc))
  })
})

describe('request defaults', () => {
  it('lists planets in menu order', () => {
    expect(planetChoices(db)).toEqual(['nauvis', 'vulcanus', 'gleba'])
  })

  it('imports from nauvis only when the game data has it', () => {
    expect(defaultImportFrom(db)).toBe('nauvis')
    expect(defaultImportFrom(null)).toBeUndefined()
    expect(
      defaultImportFrom(buildPrototypeDb({} as never, { gameVersion: '2.1.25', mods: [] }))
    ).toBeUndefined()
  })

  it('requests a stack, else 1', () => {
    expect(defaultRequestCount(db, 'space-platform-foundation')).toBe(50)
    expect(defaultRequestCount(db, 'unknown')).toBe(1)
    expect(defaultRequestCount(null, 'iron-plate')).toBe(1)
  })
})
