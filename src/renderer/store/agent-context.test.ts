import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope } from '@core/codec'
import type { Instance } from '@core/subbp'
import { emptyVariant } from '@core/variants'
import { promptContext } from './agent'
import { useDocuments } from './documents'

/** The editor facts of the context block (docs/spec/07-agent-acp.md § Context sent with each prompt). */

const BASE = '00000000-0000-4000-8000-000000000001'
const ENTRY = '00000000-0000-4000-8000-000000000002'
const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()

const closeAll = (): void => {
  for (const d of store().documents) store().closeDocument(d.id)
}

const envelope = (extra: Record<string, unknown> = {}): BlueprintEnvelope => ({
  blueprint: { item: 'blueprint', label: 'Unloader', entities: [], version: 1, ...extra }
})

const instance = (id: string, title: string): Instance => ({
  id,
  source: BASE,
  title,
  placement: { turns: 0, mirror: false, offset: { x: 0, y: 0 } },
  members: [],
  tiles: [],
  parameters: [],
  hash: 'h'
})

describe('promptContext editor facts', () => {
  it('names a variant’s base', () => {
    closeAll()
    store().openVariant(
      ENTRY,
      'Iron unloader',
      emptyVariant(BASE),
      { id: BASE, title: 'Unloader', string: encode(envelope()) },
      null
    )
    const ctx = promptContext(store().documents[0]!.id)
    expect(ctx?.variantOf).toBe('Unloader')
    expect(ctx?.instances).toBeUndefined()
  })

  it('lists instances by title and counts parameters by kind', () => {
    closeAll()
    const text = encode(
      envelope({
        parameters: [
          { type: 'id', id: 'parameter-0', name: 'Item' },
          { type: 'id', id: 'parameter-1' },
          { type: 'number', number: '3', name: 'Train Limit' }
        ]
      })
    )
    const result = store().openLibraryEntry(ENTRY, text, null, [
      instance('a', 'Iron unloader'),
      instance('b', 'Coal loader')
    ])
    expect(result).toEqual({ ok: true })
    const ctx = promptContext(store().documents[0]!.id)
    expect(ctx).toMatchObject({
      instances: ['Iron unloader', 'Coal loader'],
      parameters: { id: 2, number: 1 }
    })
    expect(ctx?.variantOf).toBeUndefined()
  })

  it('adds nothing for a plain blueprint', () => {
    closeAll()
    store().openLibraryEntry(ENTRY, encode(envelope()), null, null)
    const ctx = promptContext(store().documents[0]!.id)
    expect(ctx).not.toHaveProperty('variantOf')
    expect(ctx).not.toHaveProperty('instances')
    expect(ctx).not.toHaveProperty('parameters')
  })
})
