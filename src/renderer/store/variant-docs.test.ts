import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import {
  defineStateCommand,
  deleteEntities,
  emptyHistory,
  replaceEntity,
  setEntityProperty,
  setLabel,
  setVariantValue,
  VARIANT_READ_ONLY
} from '@core/edit'
import { emptyVariant, keyOf, parametersOf } from '@core/variants'
import { useDocuments } from './documents'

/** Variant documents (docs/spec/10-variants.md § Editing a variant). */

const BASE = '00000000-0000-4000-8000-000000000001'
const ENTRY = '00000000-0000-4000-8000-000000000002'
const base = (label: string): BlueprintEnvelope => ({
  blueprint: { item: 'blueprint', label, entities: [], version: 1 }
})
const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()
const variantDoc = (): ReturnType<typeof store>['documents'][number] =>
  store().documents.find((d) => d.libraryId === ENTRY)!

const open = (): void => {
  for (const d of store().documents) store().closeDocument(d.id)
  const result = store().openVariant(
    ENTRY,
    'Iron unloader',
    { ...emptyVariant(BASE), description: 'Iron' },
    { id: BASE, title: 'Unloader', string: encode(base('Unloader')) },
    null
  )
  expect(result).toEqual({ ok: true })
}

describe('variant documents', () => {
  it('open resolved from the base, under the entry’s title', () => {
    open()
    const doc = variantDoc()
    expect(doc.title).toBe('Iron unloader')
    expect(doc.envelope).toEqual({
      blueprint: {
        item: 'blueprint',
        label: 'Unloader',
        entities: [],
        version: 1,
        description: 'Iron'
      }
    })
    expect(doc.base).toMatchObject({ id: BASE, title: 'Unloader' })
    expect(doc.links.variant?.base).toBe(BASE)
  })

  it('refuse entity edits, and resolve again after a state command', () => {
    open()
    expect(store().runCommand(setLabel, { text: 'X' })).toEqual({
      ok: false,
      message: VARIANT_READ_ONLY
    })
    const setVariantLabel = defineStateCommand<string>({
      name: 'test',
      label: () => 'Set label',
      run(draft, label) {
        if (draft.links.variant) (draft.links.variant as { label?: string }).label = label
      }
    })
    expect(store().runCommand(setVariantLabel, 'Iron')).toMatchObject({ ok: true })
    expect(variantDoc().envelope).toMatchObject({ blueprint: { label: 'Iron' } })
    expect(variantDoc().title).toBe('Iron unloader')
    // The history holds only the links change, never resolved entities.
    expect(variantDoc().history.undo[0]!.patches.every((p) => p.path[0] === 'links')).toBe(true)
    store().undo()
    expect(variantDoc().envelope).toMatchObject({ blueprint: { label: 'Unloader' } })
  })

  it('refuse a state command that changes the envelope (Replace from string, book commands)', () => {
    open()
    const relabel = defineStateCommand<string>({
      name: 'test',
      label: () => 'Relabel',
      run(draft, label) {
        ;(draft.envelope as { blueprint: { label?: string } }).blueprint.label = label
      }
    })
    expect(store().runCommand(relabel, 'X')).toEqual({ ok: false, message: VARIANT_READ_ONLY })
    expect(variantDoc().history.undo).toHaveLength(0)
  })

  it('follow their base when it is saved', () => {
    open()
    store().rebaseVariants(BASE, 'Station', base('Station'))
    expect(variantDoc().envelope).toMatchObject({ blueprint: { label: 'Station' } })
    expect(variantDoc().base?.title).toBe('Station')
  })

  it('become ordinary documents when their entry is deleted', () => {
    open()
    const doc = variantDoc()
    store().setLibraryId(doc.id, undefined)
    const after = store().documents.find((d) => d.id === doc.id)!
    expect(after.base).toBeUndefined()
    expect(after.links).toEqual({})
    expect(after.history).toEqual(emptyHistory())
    expect(store().runCommand(setLabel, { text: 'X' })).toMatchObject({ ok: true })
  })

  it('refuse a base that is not a blueprint', () => {
    const book = encode({ blueprint_book: { item: 'blueprint-book', blueprints: [], version: 1 } })
    expect(
      store().openVariant(ENTRY, 'V', emptyVariant(BASE), { id: BASE, title: 'Book', string: book })
    ).toEqual({ ok: false, message: '“Book” is no longer a blueprint.' })
  })

  it('resolve a number value set with the variant commands, and undo it', () => {
    for (const d of store().documents) store().closeDocument(d.id)
    const parametrised: BlueprintEnvelope = {
      blueprint: {
        item: 'blueprint',
        entities: [
          { entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 }, manual_trains_limit: 3 }
        ],
        parameters: [{ type: 'number', number: '3', name: 'Train Limit' }],
        version: 1
      }
    }
    store().openVariant(ENTRY, 'Iron', emptyVariant(BASE), {
      id: BASE,
      title: 'Unloader',
      string: encode(parametrised)
    })
    const all = parametersOf(parametrised.blueprint)
    const result = store().runCommand(setVariantValue, {
      value: { key: keyOf(all[0]!, all), type: 'number', value: 2 },
      title: 'Train Limit'
    })
    expect(result).toEqual({ ok: true, warnings: [] })
    expect(variantDoc().envelope).toMatchObject({
      blueprint: { entities: [{ manual_trains_limit: 2 }], parameters: [{ number: '2' }] }
    })
    store().undo()
    expect(variantDoc().envelope).toEqual(parametrised)
  })
})

describe('own entity settings of a variant document', () => {
  const stations: BlueprintEnvelope = {
    blueprint: {
      item: 'blueprint',
      entities: [
        { entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 }, station: 'North' },
        { entity_number: 2, name: 'train-stop', position: { x: 3, y: 1 }, station: 'South' }
      ],
      version: 1
    }
  }
  const lookup = (): undefined => undefined
  const openStations = (): void => {
    for (const d of store().documents) store().closeDocument(d.id)
    store().openVariant(ENTRY, 'Iron', emptyVariant(BASE), {
      id: BASE,
      title: 'Station',
      string: encode(stations)
    })
  }
  const station = (index: number): unknown =>
    (variantDoc().envelope as { blueprint: { entities: { station?: string }[] } }).blueprint
      .entities[index]!.station
  const rename = (value: string): ReturnType<ReturnType<typeof store>['runCommand']> =>
    store().runCommand(setEntityProperty, {
      indexes: [1],
      lookup,
      key: 'station',
      value,
      label: 'Set station name'
    })

  it('take an entity edit, undo it, and drop it when set back', () => {
    openStations()
    expect(rename('Iron South')).toEqual({ ok: true, warnings: [] })
    expect(station(1)).toBe('Iron South')
    expect(variantDoc().links.variant?.entities).toHaveLength(1)
    const [step] = variantDoc().history.undo
    expect(step!.label).toBe('Set station name')
    expect(step!.patches.every((p) => p.path[0] === 'links')).toBe(true)
    store().undo()
    expect(station(1)).toBe('South')
    store().redo()
    expect(station(1)).toBe('Iron South')
    rename('South')
    expect(variantDoc().links.variant?.entities).toBeUndefined()
  })

  it('add no step for an edit that changes nothing', () => {
    openStations()
    expect(rename('South')).toMatchObject({ ok: true })
    expect(variantDoc().history.undo).toHaveLength(0)
  })

  it('follow the base for everything else', () => {
    openStations()
    rename('Iron South')
    const next = structuredClone(stations) as { blueprint: { entities: object[] } }
    Object.assign(next.blueprint.entities[1]!, { priority: 70 })
    store().rebaseVariants(BASE, 'Station', next as BlueprintEnvelope)
    expect(station(1)).toBe('Iron South')
    expect(variantDoc().envelope).toMatchObject({
      blueprint: { entities: [{}, { priority: 70 }] }
    })
  })

  it('take Raw JSON, but not a move or a rejected edit', () => {
    openStations()
    const entity = {
      entity_number: 2,
      name: 'train-stop',
      position: { x: 3, y: 1 },
      station: 'Raw'
    }
    const raw = (change: object): unknown =>
      store().runCommand(replaceEntity, { index: 1, entity: { ...entity, ...change } })
    expect(raw({})).toMatchObject({ ok: true })
    expect(station(1)).toBe('Raw')
    expect(raw({ position: { x: 5, y: 1 } })).toEqual({ ok: false, message: VARIANT_READ_ONLY })
    expect(raw({ entity_number: 9 })).toMatchObject({
      ok: false,
      message: expect.stringContaining('entity number')
    })
    expect(variantDoc().history.undo).toHaveLength(1)
  })

  describe('excluded entities (10 § Excluded entities)', () => {
    const stationNames = (): unknown =>
      (
        variantDoc().envelope as { blueprint: { entities: { station?: string }[] } }
      ).blueprint.entities.map((e) => e.station)

    it('exclude on Delete, keep the base indexes, and undo', () => {
      openStations()
      store().select([0])
      expect(store().runCommand(deleteEntities, { indexes: [0], lookup })).toEqual({
        ok: true,
        warnings: []
      })
      expect(stationNames()).toEqual(['South'])
      expect(variantDoc().baseIndexes).toEqual([1])
      expect(variantDoc().excludedEntities?.map((e) => [e.index, e.entity['station']])).toEqual([
        [0, 'North']
      ])
      expect(store().selection).toEqual([])
      const [step] = variantDoc().history.undo
      expect(step!.label).toBe('Exclude 1 entity')
      expect(step!.patches.every((p) => p.path[0] === 'links')).toBe(true)
      // Resolved index 0 is now base entity 1.
      store().runCommand(deleteEntities, { indexes: [0], lookup })
      expect(stationNames()).toEqual([])
      store().undo()
      store().undo()
      expect(stationNames()).toEqual(['North', 'South'])
      expect(variantDoc().excludedEntities).toEqual([])
    })

    it('set own settings on the entity a resolved index names', () => {
      openStations()
      store().runCommand(deleteEntities, { indexes: [0], lookup })
      expect(
        store().runCommand(setEntityProperty, {
          indexes: [0],
          lookup,
          key: 'station',
          value: 'Iron South',
          label: 'Set station name'
        })
      ).toMatchObject({ ok: true })
      expect(stationNames()).toEqual(['Iron South'])
      expect(variantDoc().links.variant?.entities?.[0]!.key.position).toEqual({ x: 3, y: 1 })
    })

    it('pick excluded entities apart from the selection', () => {
      openStations()
      store().runCommand(deleteEntities, { indexes: [0], lookup })
      store().select([0])
      store().pickExcluded([0])
      expect(store().excludedPick).toEqual([0])
      expect(store().selection).toEqual([])
      store().pickExcluded([0], 'toggle')
      expect(store().excludedPick).toEqual([])
      store().pickExcluded([0])
      store().select([0])
      expect(store().excludedPick).toEqual([])
    })
  })
})
