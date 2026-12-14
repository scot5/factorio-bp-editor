import { describe, expect, it } from 'vitest'
import type { PrototypeDb } from '../prototypes'
import {
  listText,
  RELATION_KINDS,
  relatedSignal,
  relationOf,
  relationText,
  sameRelation
} from './relations'

const db = {
  recipes: {
    'plastic-bar': {
      ingredients: [
        { type: 'fluid', name: 'petroleum-gas', amount: 20 },
        { type: 'item', name: 'coal', amount: 1 }
      ],
      results: [{ type: 'item', name: 'plastic-bar', amount: 2 }]
    }
  }
} as unknown as PrototypeDb

describe('relationOf', () => {
  it.each(RELATION_KINDS)('reads %s', (kind) => {
    expect(relationOf({ type: 'id', [kind]: 'parameter-0' })).toEqual({ kind, of: 'parameter-0' })
  })

  it('reads nothing from an independent or a malformed entry', () => {
    expect(relationOf({ type: 'id', id: 'parameter-1' })).toBeUndefined()
    expect(relationOf({ 'ingredient-of': '' })).toBeUndefined()
    expect(relationOf({ 'ingredient-of': 3 })).toBeUndefined()
  })
})

describe('relatedSignal', () => {
  it('counts all parts, or only the items or fluids', () => {
    const at = (kind: (typeof RELATION_KINDS)[number], nth: number): unknown =>
      relatedSignal(db, kind, 'plastic-bar', nth)
    expect(at('ingredient-of', 0)).toEqual({ type: 'fluid', name: 'petroleum-gas' })
    expect(at('ingredient-of', 1)).toEqual({ name: 'coal' })
    expect(at('item-ingredient-of', 0)).toEqual({ name: 'coal' })
    expect(at('fluid-ingredient-of', 0)).toEqual({ type: 'fluid', name: 'petroleum-gas' })
    expect(at('product-of', 0)).toEqual({ name: 'plastic-bar' })
    expect(at('item-product-of', 0)).toEqual({ name: 'plastic-bar' })
  })

  it('gives nothing for an unknown recipe or a place it does not have', () => {
    expect(relatedSignal(db, 'ingredient-of', 'no-recipe', 0)).toBeUndefined()
    expect(relatedSignal(db, 'ingredient-of', 'plastic-bar', 2)).toBeUndefined()
    expect(relatedSignal(db, 'fluid-product-of', 'plastic-bar', 0)).toBeUndefined()
  })
})

describe('texts and comparing', () => {
  it('names a dependency, and none', () => {
    const relation = { kind: 'item-ingredient-of', of: 'parameter-0' } as const
    expect(relationText(relation)).toBe('item ingredient of parameter-0')
    expect(relationText(null)).toBe('independent')
    expect(relationText(undefined)).toBe('independent')
    expect(listText([])).toBe('')
    expect(listText(['a'])).toBe('a')
    expect(listText(['a', 'b', 'c'])).toBe('a, b and c')
  })

  it('takes null and undefined as the same: independent', () => {
    const relation = { kind: 'product-of', of: 'parameter-0' } as const
    expect(sameRelation(null, undefined)).toBe(true)
    expect(sameRelation(relation, { ...relation })).toBe(true)
    expect(sameRelation(relation, null)).toBe(false)
    expect(sameRelation(relation, { ...relation, of: 'parameter-1' })).toBe(false)
    expect(sameRelation(relation, { ...relation, kind: 'ingredient-of' })).toBe(false)
  })
})
