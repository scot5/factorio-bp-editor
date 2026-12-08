import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import { defineStateCommand, emptyHistory, setLabel, setVariantValue } from '@core/edit'
import { emptyVariant, keyOf, parametersOf } from '@core/variants'
import { useDocuments, VARIANT_READ_ONLY } from './documents'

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
    expect(store().runCommand(setLabel, { path: [], text: 'X' })).toEqual({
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
    expect(store().runCommand(setLabel, { path: [], text: 'X' })).toMatchObject({ ok: true })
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
