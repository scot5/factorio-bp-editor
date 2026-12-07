import { describe, expect, it } from 'vitest'
import { encode } from '../codec'
import { MAX_VARIANT_FILE_BYTES, emptyVariant, readVariantFile, variantFile } from './file'
import { resolveEnvelope } from './resolve'

const BASE = '00000000-0000-4000-8000-000000000001'

describe('variant files', () => {
  it('writes a definition and reads it back', () => {
    const variant = {
      ...emptyVariant(BASE),
      label: 'Iron',
      values: [
        { key: { id: 'parameter-0', index: 0 }, type: 'id' as const, value: { name: 'iron-plate' } }
      ]
    }
    const text = variantFile(variant)
    expect(text).not.toBeNull()
    expect(readVariantFile(text!)).toEqual(variant)
  })

  it('refuses files that are too large, not JSON or malformed', () => {
    expect(readVariantFile('x'.repeat(MAX_VARIANT_FILE_BYTES + 1))).toBeNull()
    expect(readVariantFile('{ nope')).toBeNull()
    expect(readVariantFile('{"version":2,"base":"x","values":[]}')).toBeNull()
    expect(readVariantFile('')).toBeNull()
    expect(variantFile({ ...emptyVariant(BASE), description: 'x'.repeat(70_000) })).toBeNull()
  })
})

describe('resolveEnvelope', () => {
  it('resolves a blueprint envelope, and nothing else', () => {
    const base = { blueprint: { item: 'blueprint', label: 'Base', version: 1 } }
    const resolved = resolveEnvelope(base, { ...emptyVariant(BASE), label: 'Iron' })
    expect(resolved?.envelope).toEqual({
      blueprint: { item: 'blueprint', label: 'Iron', version: 1 }
    })
    expect(base.blueprint.label).toBe('Base')
    expect(encode(resolveEnvelope(base, emptyVariant(BASE))!.envelope)).toBe(encode(base))
    const book = { blueprint_book: { item: 'blueprint-book', blueprints: [], version: 1 } }
    expect(resolveEnvelope(book, emptyVariant(BASE))).toBeNull()
  })
})
