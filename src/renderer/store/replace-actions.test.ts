import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import { emptyVariant } from '@core/variants'
import { useDocuments, VARIANT_READ_ONLY } from './documents'
import { canReplace, REPLACE_LABEL, replaceFromString } from './replace-actions'

/** Replace from string (docs/spec/10-variants.md § Updating the base). */

const ENTRY = '00000000-0000-4000-8000-000000000001'
const blueprint = (label: string, extra: Record<string, unknown> = {}): BlueprintEnvelope => ({
  blueprint: { item: 'blueprint', label, entities: [], version: 562954250027018, ...extra }
})
const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()
const active = (): ReturnType<typeof store>['documents'][number] =>
  store().documents.find((d) => d.id === store().activeId)!

function openEntry(envelope: BlueprintEnvelope): void {
  for (const d of store().documents) store().closeDocument(d.id)
  expect(store().openLibraryEntry(ENTRY, encode(envelope))).toEqual({ ok: true })
}

describe('replaceFromString', () => {
  it('replaces a library blueprint in one undo step, label and all', () => {
    openEntry(blueprint('Old', { description: 'old' }))
    const next = blueprint('New', { icons: [{ signal: { name: 'iron-plate' }, index: 1 }] })
    expect(replaceFromString(encode(next))).toMatchObject({ ok: true })
    expect(active().envelope).toEqual(next)
    expect(active().history.undo.map((s) => s.label)).toEqual([REPLACE_LABEL])
    store().undo()
    expect(active().envelope).toEqual(blueprint('Old', { description: 'old' }))
  })

  it('refuses books, planners and bad strings, leaving the blueprint as it was', () => {
    openEntry(blueprint('Old'))
    const book = encode({ blueprint_book: { item: 'blueprint-book', blueprints: [], version: 1 } })
    expect(replaceFromString(book)).toEqual({
      ok: false,
      message: 'Paste a single blueprint, not a book or a planner.'
    })
    expect(replaceFromString('not a string')).toMatchObject({ ok: false })
    expect(active().history.undo).toEqual([])
  })

  it('applies only to library blueprints, never to a variant', () => {
    for (const d of store().documents) store().closeDocument(d.id)
    store().openEnvelope(blueprint('Loose'))
    expect(canReplace(active())).toBe(false)
    expect(replaceFromString(encode(blueprint('X')))).toMatchObject({ ok: false })

    store().openVariant(ENTRY, 'Iron', emptyVariant(ENTRY), {
      id: ENTRY,
      title: 'Base',
      string: encode(blueprint('Base'))
    })
    expect(canReplace(active())).toBe(false)
    expect(replaceFromString(encode(blueprint('X')))).toEqual({
      ok: false,
      message: VARIANT_READ_ONLY
    })
  })
})
