import { describe, expect, it } from 'vitest'
import { decode, type JsonObject } from '@core/codec'
import {
  emptyVariant,
  formulaInBaseNames,
  keyOf,
  readVariantDef,
  rekeyVariant,
  resolveVariant,
  variantRows,
  variantTargets,
  type VariantChanges,
  type VariantFormula,
  type VariantVariable
} from '@core/variants'
import { loadCorpus } from './corpus'

/**
 * Formulas of a variant's own (docs/spec/10-variants.md § Formulas), on the
 * corpus station whose formulas read each other's variables: Stack
 * (stack = p0_s), Wagon (wagon = stack*40), Train (wagon*4), Priority
 * Increase (stack*16).
 */

const BASE_ID = '0b6c3c2e-1a7b-4c1e-9a55-0d3d5c1b2a10'
const STACK = 2
const WAGON = 3

function station(): JsonObject {
  const file = loadCorpus().find((f) => f.name === 'updated_provider_station.txt')!
  return (decode(file.text) as { blueprint: JsonObject }).blueprint
}
const entries = (b: JsonObject): JsonObject[] => b['parameters'] as JsonObject[]
const formulasOf = (b: JsonObject): unknown[] =>
  entries(b)
    .map((e) => e['formula'])
    .filter(Boolean)

function keyAt(base: JsonObject, index: number): VariantFormula['key'] {
  const all = variantTargets(base)
  return keyOf(
    all.find((p) => p.index === index)!,
    all
  )
}
const formulaOf = (base: JsonObject, index: number, formula: string): VariantFormula => ({
  key: keyAt(base, index),
  type: 'number',
  formula
})
const variableOf = (base: JsonObject, index: number, variable: string): VariantVariable => ({
  key: keyAt(base, index),
  type: 'number',
  variable
})

describe('formulas (10 § Formulas)', () => {
  it("replaces one entry's formula and nothing else", () => {
    const base = station()
    const formulas = [formulaOf(base, WAGON, 'stack*80')]
    const result = resolveVariant(base, { values: [], formulas })
    expect(entries(result.blueprint)[WAGON]).toEqual({
      ...entries(base)[WAGON],
      formula: 'stack*80'
    })
    expect(formulasOf(result.blueprint)).toEqual(['p0_s', 'stack*80', 'wagon*4', 'stack*16'])
    expect(result.formulas).toEqual(formulas)
    expect(result.warnings).toEqual([])
    expect(JSON.stringify({ ...result.blueprint, parameters: null })).toBe(
      JSON.stringify({ ...base, parameters: null })
    )
    const { rows } = variantRows(base, { values: [], formulas })
    expect(rows[WAGON]).toMatchObject({ formulaAt: 0, formula: 'stack*80' })
    expect(rows[STACK]).not.toHaveProperty('formulaAt')
  })

  it('follows renamed variables and placeholders', () => {
    const base = station()
    const id = entries(base).findIndex((e) => e['id'] === 'parameter-0')
    const changes: VariantChanges = {
      values: [{ key: keyAt(base, id), type: 'id', value: { name: 'parameter-1' } }],
      variables: [variableOf(base, STACK, 'iron_stack')],
      formulas: [formulaOf(base, WAGON, 'stack*80+p0_s')]
    }
    const result = resolveVariant(base, changes)
    expect(entries(result.blueprint)[WAGON]!['formula']).toBe('iron_stack*80+p1_s')
  })

  it('stores what is typed in the names shown in the names of the base', () => {
    const base = station()
    const id = entries(base).findIndex((e) => e['id'] === 'parameter-0')
    const swapped: VariantChanges = {
      values: [{ key: keyAt(base, id), type: 'id', value: { name: 'parameter-1' } }],
      variables: [variableOf(base, STACK, 'wagon'), variableOf(base, WAGON, 'stack')]
    }
    const stored = formulaInBaseNames(base, swapped, 'wagon*80+p1_s+other')
    expect(stored).toBe('stack*80+p0_s+other')
    const result = resolveVariant(base, {
      ...swapped,
      formulas: [formulaOf(base, WAGON, stored)]
    })
    expect(entries(result.blueprint)[WAGON]!['formula']).toBe('wagon*80+p1_s+other')
    expect(formulaInBaseNames(base, { values: [] }, 'stack*80')).toBe('stack*80')
  })

  it('leaves function names alone when a variable has the same name', () => {
    const base = station()
    entries(base)[STACK]!['variable'] = 'min'
    const variables = [variableOf(base, STACK, 'ore')]
    const stored = formulaInBaseNames(base, { values: [], variables }, 'min(ore,100)')
    expect(stored).toBe('min(min,100)')
    const formulas = [formulaOf(base, WAGON, stored)]
    const result = resolveVariant(base, { values: [], variables, formulas })
    expect(entries(result.blueprint)[WAGON]!['formula']).toBe('min(ore,100)')
  })

  it('warns about an unknown variable and a formula it cannot read, its own only', () => {
    const base = station()
    const warningsFor = (formula: string): unknown[] =>
      resolveVariant(base, { values: [], formulas: [formulaOf(base, WAGON, formula)] }).warnings
    expect(warningsFor('stak*40+p0_s')).toEqual([
      {
        kind: 'formula',
        message: "The formula of Wagon reads stak, which is no parameter's variable."
      }
    ])
    expect(warningsFor('min(stack,100)')).toEqual([
      {
        kind: 'formula',
        message:
          'The editor cannot read the formula of Wagon (min(stack,100)). Check in game that it works.'
      }
    ])
    entries(base)[WAGON]!['formula'] = 'min(stack,100)'
    expect(resolveVariant(base, { values: [] }).warnings).toEqual([])
  })

  it('is kept when the base changes its formula, and goes before `dependent` when it has none', () => {
    const before = station()
    const formulas = [formulaOf(before, WAGON, 'stack*80')]
    const base = station()
    entries(base)[WAGON]!['formula'] = 'stack*50'
    const variant = { ...emptyVariant(BASE_ID), formulas }
    expect(entries(resolveVariant(base, variant).blueprint)[WAGON]!['formula']).toBe('stack*80')
    const rekeyed = rekeyVariant({ blueprint: base }, variant)
    expect(rekeyed.formulas).toEqual([formulaOf(base, WAGON, 'stack*80')])

    delete entries(base)[WAGON]!['formula']
    const added = entries(resolveVariant(base, variant).blueprint)[WAGON]!
    expect(Object.keys(added).slice(-2)).toEqual(['formula', 'dependent'])
  })

  it('is an orphan when its entry is gone', () => {
    const base = station()
    const formulas = [formulaOf(base, WAGON, 'stack*80')]
    entries(base).splice(WAGON, 1)
    const result = resolveVariant(base, { values: [], formulas })
    expect(result.formulaOrphans).toEqual(formulas)
    expect(result.warnings).toContainEqual({
      kind: 'orphan',
      message: 'No longer in the base: Wagon (formula stack*80).'
    })
    expect(variantRows(base, { values: [], formulas }).formulaOrphans).toEqual([
      { at: 0, title: 'Wagon', detail: 'formula stack*80' }
    ])
  })

  it('is read from a definition, not empty or too long', () => {
    const def = (formula: string): unknown => ({
      ...emptyVariant(BASE_ID),
      formulas: [{ key: { index: WAGON }, type: 'number', formula }]
    })
    expect(readVariantDef(def('stack*80'))).toEqual(def('stack*80'))
    expect(readVariantDef(def(''))).toBeNull()
    expect(readVariantDef(def('1'.repeat(1001)))).toBeNull()
  })
})
