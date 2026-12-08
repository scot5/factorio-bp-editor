import { describe, expect, it } from 'vitest'
import { decode, type JsonObject } from '@core/codec'
import {
  keyOf,
  readVariantDef,
  resolveVariant,
  variantRows,
  variantTargets,
  type VariantChanges,
  type VariantVariable
} from '@core/variants'
import { loadCorpus } from './corpus'

/**
 * Formula variables a variant renames (docs/spec/10-variants.md § Renaming),
 * on the corpus station whose formulas read each other's variables.
 */

const BASE_ID = '0b6c3c2e-1a7b-4c1e-9a55-0d3d5c1b2a10'
const entries = (b: JsonObject): JsonObject[] => b['parameters'] as JsonObject[]
const changes = (values: [], extra: Partial<VariantChanges>): VariantChanges => ({
  values,
  ...extra
})

describe('variables (10 § Renaming)', () => {
  const variableOf = (base: JsonObject, index: number, variable: string): VariantVariable => {
    const all = variantTargets(base)
    const target = all.find((p) => p.index === index)!
    return { key: keyOf(target, all), type: 'number', variable }
  }

  /** The updated provider station: Stack (stack = p0_s), Wagon (wagon = stack*40), Train (wagon*4). */
  function station(): JsonObject {
    const file = loadCorpus().find((f) => f.name === 'updated_provider_station.txt')!
    return (decode(file.text) as { blueprint: JsonObject }).blueprint
  }

  it('renames a variable, and every formula that reads it follows', () => {
    const base = station()
    const list = entries(base)
    const stack = list.findIndex((e) => e['variable'] === 'stack')
    const variables = [variableOf(base, stack, 'iron_stack')]
    const result = resolveVariant(base, changes([], { variables }))
    const after = entries(result.blueprint)
    expect(after[stack]).toMatchObject({ variable: 'iron_stack', formula: 'p0_s' })
    expect(after.map((e) => e['formula']).filter(Boolean)).toEqual([
      'p0_s',
      'iron_stack*40',
      'wagon*4',
      'iron_stack*16'
    ])
    expect(result.variables).toEqual(variables)
    expect(result.warnings).toEqual([])
    // Only the list changes.
    expect(JSON.stringify({ ...result.blueprint, parameters: null })).toBe(
      JSON.stringify({ ...base, parameters: null })
    )
    const { rows } = variantRows(base, { values: [], variables })
    expect(rows[stack]).toMatchObject({ variableAt: 0, variable: 'iron_stack' })
    expect(rows[stack]!.parameter.variable).toBe('stack')
  })

  it('swaps two variables in one pass, and adds one where the entry had none', () => {
    const base = station()
    const list = entries(base)
    const stack = list.findIndex((e) => e['variable'] === 'stack')
    const wagon = list.findIndex((e) => e['variable'] === 'wagon')
    const limit = list.findIndex((e) => e['name'] === 'Max Trains')
    const result = resolveVariant(
      base,
      changes([], {
        variables: [
          variableOf(base, stack, 'wagon'),
          variableOf(base, wagon, 'stack'),
          variableOf(base, limit, 'trains')
        ]
      })
    )
    const after = entries(result.blueprint)
    expect(after[wagon]).toMatchObject({ variable: 'stack', formula: 'wagon*40' })
    expect(after[limit]).toEqual({
      type: 'number',
      number: '3',
      name: 'Max Trains',
      variable: 'trains'
    })
  })

  it('keeps variables that match nothing as orphans, and warns about a shared variable', () => {
    const base = station()
    const list = entries(base)
    const stack = list.findIndex((e) => e['variable'] === 'stack')
    const wagon = list.findIndex((e) => e['variable'] === 'wagon')
    const shared = resolveVariant(
      base,
      changes([], { variables: [variableOf(base, stack, 'wagon')] })
    )
    expect(shared.warnings).toContainEqual({
      kind: 'same-variable',
      message: 'Stack and Wagon both have the variable wagon; formulas cannot tell them apart.'
    })
    const gone = station()
    entries(gone).splice(wagon, 1)
    const variables = [variableOf(base, wagon, 'iron_wagon')]
    const result = resolveVariant(gone, changes([], { variables }))
    expect(result.variableOrphans).toEqual(variables)
    expect(result.warnings).toContainEqual({
      kind: 'orphan',
      message: 'No longer in the base: Wagon (variable iron_wagon).'
    })
    expect(variantRows(gone, { values: [], variables }).variableOrphans).toEqual([
      { at: 0, title: 'Wagon', detail: 'variable iron_wagon' }
    ])
  })

  it('accepts only formula names that are no game variable in a definition', () => {
    const def = (variable: string): unknown => ({
      version: 1,
      base: BASE_ID,
      values: [],
      variables: [{ key: { index: 2 }, type: 'number', variable }]
    })
    expect(readVariantDef(def('iron_stack'))).not.toBeNull()
    expect(readVariantDef(def('p0_s'))).toBeNull()
    expect(readVariantDef(def('2x'))).toBeNull()
    expect(readVariantDef(def('a-b'))).toBeNull()
  })
})
