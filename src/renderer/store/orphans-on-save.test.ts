import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encode, type JsonObject } from '@core/codec'
import { setVariantValue } from '@core/edit'
import type { LibraryEntry } from '@core/library'
import { emptyVariant, keyOf, parametersOf, type VariantDef } from '@core/variants'
import { useDocuments } from './documents'
import { orphansOnSave, useLibrary } from './library'

/** The check before a base is saved (docs/spec/10-variants.md § Updating the base). */

const BASE = '00000000-0000-4000-8000-000000000001'
const IRON = '00000000-0000-4000-8000-000000000002'
const COPPER = '00000000-0000-4000-8000-000000000003'

const readVariant = vi.fn()
vi.stubGlobal('window', { api: { library: { readVariant } } })

function base(withLimit: boolean): { blueprint: JsonObject } {
  return {
    blueprint: {
      item: 'blueprint',
      entities: [],
      parameters: withLimit
        ? [
            { type: 'number', number: '3', name: 'Train Limit' },
            { type: 'number', number: '5', name: 'Priority' }
          ]
        : [{ type: 'number', number: '5', name: 'Priority' }],
      version: 1
    }
  }
}

const all = parametersOf(base(true).blueprint)
const limit = { key: keyOf(all[0]!, all), type: 'number' as const, value: 2 }
const entry = (id: string, title: string): LibraryEntry =>
  ({
    id,
    title,
    kind: 'variant',
    base: BASE,
    folder: null,
    createdAt: '',
    updatedAt: ''
  }) as LibraryEntry

const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()

/** Opens the base as a library document, replaced by a version without Train Limit. */
function openChangedBase(): string {
  for (const d of store().documents) store().closeDocument(d.id)
  store().openLibraryEntry(BASE, encode(base(false)))
  return store().activeId!
}

beforeEach(() => {
  readVariant.mockReset()
  useLibrary.setState({
    index: {
      version: 1,
      folders: [],
      entries: [
        { ...entry(BASE, 'Unloader'), kind: 'blueprint', base: undefined } as LibraryEntry,
        entry(IRON, 'Iron'),
        entry(COPPER, 'Copper')
      ]
    }
  })
})

const saved = (variant: VariantDef): unknown => ({
  ok: true,
  value: {
    variant,
    history: null,
    base: { id: BASE, title: 'Unloader', string: encode(base(true)) }
  }
})

describe('orphansOnSave', () => {
  it('names the values the save would orphan, and the variants it could not read', async () => {
    const docId = openChangedBase()
    readVariant.mockImplementation(async (id: string) =>
      id === IRON
        ? saved({ ...emptyVariant(BASE), values: [limit] })
        : { ok: false, message: 'The variant file of “Copper” could not be read.' }
    )
    const check = await orphansOnSave(docId)
    expect(check.lines).toEqual(['Iron › Train Limit'])
    expect(check.unchecked).toEqual(['Copper: The variant file of “Copper” could not be read.'])
    expect(check.envelope).toBe(store().documents.find((d) => d.id === docId)!.envelope)
  })

  it('checks an open variant with its unsaved values', async () => {
    for (const d of store().documents) store().closeDocument(d.id)
    store().openVariant(IRON, 'Iron', emptyVariant(BASE), {
      id: BASE,
      title: 'Unloader',
      string: encode(base(true))
    })
    store().runCommand(setVariantValue, { value: limit, title: 'Train Limit' })
    store().openLibraryEntry(BASE, encode(base(false)))
    readVariant.mockResolvedValue(saved(emptyVariant(BASE)))
    const check = await orphansOnSave(store().activeId!)
    expect(check.lines).toEqual(['Iron › Train Limit'])
    expect(readVariant).toHaveBeenCalledTimes(1)
    expect(readVariant).toHaveBeenCalledWith(COPPER)
  })
})
