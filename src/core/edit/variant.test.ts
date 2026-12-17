import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope } from '../codec'
import type { ParameterValue, VariantDef, VariantEntityKey } from '../variants'
import { emptyHistory, execute, redo, undo, type ExecuteResult } from './history'
import {
  assignOrphan,
  clearVariantEntity,
  clearVariantFormula,
  clearVariantRelation,
  clearVariantName,
  clearVariantValue,
  clearVariantVariable,
  excludeVariantEntities,
  includeVariantEntities,
  setVariantEntities,
  setVariantMeta,
  setVariantName,
  setVariantValue,
  setVariantFormula,
  setVariantRelation,
  setVariantVariable
} from './variant'

const BASE = '0b6c3c2e-1a7b-4c1e-9a55-0d3d5c1b2a10'
const ENVELOPE: BlueprintEnvelope = { blueprint: { item: 'blueprint', version: 1 } }

const limit = (value: number, index = 1): ParameterValue => ({
  key: { name: 'Train Limit', index, count: 2, number: '3' },
  type: 'number',
  value
})
const provide: ParameterValue = {
  key: { id: 'parameter-0', name: 'Provide', index: 0, count: 1 },
  type: 'id',
  value: { name: 'iron-plate' }
}

function variant(values: ParameterValue[] = []): VariantDef {
  return { version: 1, base: BASE, values }
}

function run<A>(
  command: Parameters<typeof execute<A>>[2],
  args: A,
  def: VariantDef = variant(),
  history = emptyHistory()
): Extract<ExecuteResult, { ok: true }> {
  const result = execute(ENVELOPE, history, command, args, { links: { variant: def } })
  if (!result.ok) throw new Error(result.message)
  return result
}

describe('variant commands', () => {
  it('set a new value, replace it, and undo', () => {
    const first = run(setVariantValue, { value: provide, title: 'Provide' })
    expect(first.links.variant?.values).toEqual([provide])
    expect(first.history.undo[0]!.label).toBe('Set Provide')
    expect(first.envelope).toBe(ENVELOPE)

    const copper = { ...provide, value: { name: 'copper-plate' } }
    const second = run(
      setVariantValue,
      { value: copper, at: 0, title: 'Provide' },
      first.links.variant,
      first.history
    )
    expect(second.links.variant?.values).toEqual([copper])

    const undone = undo(second.envelope, second.history, second.links)!
    expect(undone.links.variant?.values).toEqual([provide])
    const redone = redo(undone.envelope, undone.history, undone.links)!
    expect(redone.links.variant?.values).toEqual([copper])
  })

  it('merge typing into a number into one step', () => {
    const a = run(setVariantValue, { value: limit(2), title: 'Train Limit' })
    const b = run(
      setVariantValue,
      { value: limit(25), at: 0, title: 'Train Limit' },
      a.links.variant,
      a.history
    )
    expect(b.history.undo).toHaveLength(1)
    expect(b.links.variant?.values).toEqual([limit(25)])
  })

  it('refuse a value of another type, a missing value, or a document that is no variant', () => {
    const def = variant([provide])
    const wrongType = execute(
      ENVELOPE,
      emptyHistory(),
      setVariantValue,
      { value: limit(2), at: 0, title: 'x' },
      { links: { variant: def } }
    )
    expect(wrongType.ok).toBe(false)
    const missing = execute(
      ENVELOPE,
      emptyHistory(),
      clearVariantValue,
      { at: 3, title: 'x' },
      { links: { variant: def } }
    )
    expect(missing).toMatchObject({ ok: false, message: 'That parameter value no longer exists.' })
    const plain = execute(ENVELOPE, emptyHistory(), clearVariantValue, { at: 0, title: 'x' })
    expect(plain).toMatchObject({ ok: false, message: 'This document is not a variant.' })
  })

  it('inherit (clear) a value, or remove an orphan', () => {
    const cleared = run(
      clearVariantValue,
      { at: 0, title: 'Provide' },
      variant([provide, limit(2)])
    )
    expect(cleared.links.variant?.values).toEqual([limit(2)])
    expect(cleared.history.undo[0]!.label).toBe('Inherit Provide')
    const removed = run(
      clearVariantValue,
      { at: 1, title: 'Train Limit', orphan: true },
      variant([provide, limit(2)])
    )
    expect(removed.history.undo[0]!.label).toBe('Remove Train Limit')
  })

  it('assign an orphan, replacing the value the parameter had', () => {
    const orphan = limit(7, 5)
    const key = { name: 'Priority', index: 2, count: 2, number: '50' }
    const result = run(
      assignOrphan,
      { at: 1, key, replace: 0, title: 'Priority' },
      variant([limit(2), orphan])
    )
    expect(result.links.variant?.values).toEqual([{ ...orphan, key }])
    const kept = run(assignOrphan, { at: 0, key, title: 'Priority' }, variant([orphan]))
    expect(kept.links.variant?.values).toEqual([{ ...orphan, key }])
  })

  it('set label, description and icons in schema order, and inherit them again', () => {
    const icons = run(setVariantMeta, {
      field: 'icons',
      value: [{ index: 1, signal: { name: 'iron-plate' } }]
    })
    const label = run(
      setVariantMeta,
      { field: 'label', value: 'Iron' },
      icons.links.variant,
      icons.history
    )
    expect(Object.keys(label.links.variant!)).toEqual([
      'version',
      'base',
      'label',
      'icons',
      'values'
    ])
    const none = run(setVariantMeta, { field: 'icons', value: null }, label.links.variant)
    expect(none.links.variant?.icons).toBeNull()
    const long = execute(
      ENVELOPE,
      emptyHistory(),
      setVariantMeta,
      { field: 'label', value: 'x'.repeat(10_001) },
      { links: { variant: variant() } }
    )
    expect(long).toMatchObject({ ok: false, message: expect.stringContaining('too long') })
    const inherit = run(setVariantMeta, { field: 'label', value: undefined }, label.links.variant)
    expect('label' in inherit.links.variant!).toBe(false)
    expect(inherit.history.undo[0]!.label).toBe('Inherit label')
  })
})

describe('variant name commands', () => {
  const wagons = {
    key: { name: 'Train Limit', index: 1, count: 2, number: '3' },
    type: 'number' as const,
    name: 'Wagons'
  }

  it('set a name after the values, replace it, and inherit again', () => {
    const first = run(setVariantName, {
      name: { ...wagons, name: '  Wagons ' },
      title: 'Train Limit'
    })
    expect(first.links.variant?.names).toEqual([wagons])
    expect(Object.keys(first.links.variant!)).toEqual(['version', 'base', 'values', 'names'])
    expect(first.history.undo[0]!.label).toBe('Rename Train Limit')

    const cars = { ...wagons, name: 'Cars' }
    const second = run(
      setVariantName,
      { name: cars, at: 0, title: 'Wagons' },
      first.links.variant,
      first.history
    )
    expect(second.links.variant?.names).toEqual([cars])

    const cleared = run(clearVariantName, { at: 0, title: 'Cars' }, second.links.variant)
    expect(cleared.links.variant).not.toHaveProperty('names')
    expect(cleared.history.undo[0]!.label).toBe('Inherit the name of Cars')
    expect(
      run(clearVariantName, { at: 0, title: 'x', orphan: true }, second.links.variant).history
        .undo[0]!.label
    ).toBe('Remove x')
  })

  it('refuse an empty or too long name, and a missing one', () => {
    const attempt = (args: Parameters<typeof setVariantName.run>[1]): ExecuteResult =>
      execute(ENVELOPE, emptyHistory(), setVariantName, args, { links: { variant: variant() } })
    expect(attempt({ name: { ...wagons, name: ' ' }, title: 'x' }).ok).toBe(false)
    expect(attempt({ name: { ...wagons, name: 'x'.repeat(501) }, title: 'x' }).ok).toBe(false)
    expect(attempt({ name: wagons, at: 0, title: 'x' }).ok).toBe(false)
    const missing = execute(
      ENVELOPE,
      emptyHistory(),
      clearVariantName,
      { at: 0, title: 'x' },
      {
        links: { variant: variant() }
      }
    )
    expect(missing.ok).toBe(false)
  })
})

describe('variant variable commands', () => {
  const stack = {
    key: { name: 'Stack', index: 2, count: 6, number: '10011', formula: 'p0_s' },
    type: 'number' as const,
    variable: 'iron_stack'
  }

  it('set a variable after the names, replace it, and inherit again', () => {
    const named = run(setVariantName, {
      name: { key: stack.key, type: 'number', name: 'Iron stack' },
      title: 'Stack'
    })
    const first = run(
      setVariantVariable,
      { variable: { ...stack, variable: ' iron_stack ' }, title: 'Stack' },
      named.links.variant,
      named.history
    )
    expect(first.links.variant?.variables).toEqual([stack])
    expect(Object.keys(first.links.variant!)).toEqual([
      'version',
      'base',
      'values',
      'names',
      'variables'
    ])
    expect(first.history.undo.at(-1)!.label).toBe('Rename the variable of Stack')

    const copper = { ...stack, variable: 'copper_stack' }
    const second = run(
      setVariantVariable,
      { variable: copper, at: 0, title: 'Stack' },
      first.links.variant
    )
    expect(second.links.variant?.variables).toEqual([copper])
    const undone = undo(first.envelope, first.history, first.links)!
    expect(undone.links.variant).not.toHaveProperty('variables')

    const cleared = run(clearVariantVariable, { at: 0, title: 'Stack' }, second.links.variant)
    expect(cleared.links.variant).not.toHaveProperty('variables')
    expect(cleared.history.undo[0]!.label).toBe('Inherit the variable of Stack')
  })

  it('refuse a name formulas cannot read, a game variable, and a missing one', () => {
    const attempt = (args: Parameters<typeof setVariantVariable.run>[1]): ExecuteResult =>
      execute(ENVELOPE, emptyHistory(), setVariantVariable, args, {
        links: { variant: variant() }
      })
    for (const bad of ['', 'two words', '1st', 'p0_s', 'p3_i2', 'x'.repeat(101)])
      expect(attempt({ variable: { ...stack, variable: bad }, title: 'x' }).ok).toBe(false)
    expect(attempt({ variable: stack, at: 0, title: 'x' }).ok).toBe(false)
    const missing = execute(
      ENVELOPE,
      emptyHistory(),
      clearVariantVariable,
      { at: 0, title: 'x' },
      { links: { variant: variant() } }
    )
    expect(missing).toMatchObject({ ok: false, message: 'That variable no longer exists.' })
  })
})

describe('variant formula commands', () => {
  const wagon = {
    key: { name: 'Wagon', index: 3, count: 6, number: '100140', formula: 'stack*40' },
    type: 'number' as const,
    formula: 'stack*80'
  }

  it('set a formula, replace it, undo, and inherit again', () => {
    const first = run(setVariantFormula, {
      formula: { ...wagon, formula: ' stack*80 ' },
      title: 'Wagon'
    })
    expect(first.links.variant?.formulas).toEqual([wagon])
    expect(first.history.undo.at(-1)!.label).toBe('Set the formula of Wagon')
    const undone = undo(first.envelope, first.history, first.links)!
    expect(undone.links.variant).not.toHaveProperty('formulas')

    const other = { ...wagon, formula: 'stack*50' }
    const second = run(
      setVariantFormula,
      { formula: other, at: 0, title: 'Wagon' },
      first.links.variant
    )
    expect(second.links.variant?.formulas).toEqual([other])

    const cleared = run(clearVariantFormula, { at: 0, title: 'Wagon' }, second.links.variant)
    expect(cleared.links.variant).not.toHaveProperty('formulas')
    expect(cleared.history.undo[0]!.label).toBe('Inherit the formula of Wagon')
  })

  it('refuse an empty or too long formula, and a missing one', () => {
    const links = { variant: variant() }
    for (const args of [
      { formula: { ...wagon, formula: '  ' }, title: 'x' },
      { formula: { ...wagon, formula: '1'.repeat(1001) }, title: 'x' },
      { formula: wagon, at: 0, title: 'x' }
    ])
      expect(execute(ENVELOPE, emptyHistory(), setVariantFormula, args, { links }).ok).toBe(false)
    expect(
      execute(ENVELOPE, emptyHistory(), clearVariantFormula, { at: 0, title: 'x' }, { links })
    ).toMatchObject({ ok: false, message: 'That formula no longer exists.' })
  })
})

describe('variant dependency commands', () => {
  const second = {
    key: { id: 'parameter-1', index: 1, count: 2 },
    type: 'id' as const,
    relation: { kind: 'item-ingredient-of' as const, of: 'parameter-0' }
  }

  it('set a dependency, make it independent, undo, and inherit again', () => {
    const first = run(setVariantRelation, { relation: second, title: 'Plate' })
    expect(first.links.variant?.relations).toEqual([second])
    expect(first.history.undo.at(-1)!.label).toBe('Set what Plate depends on')
    const undone = undo(first.envelope, first.history, first.links)!
    expect(undone.links.variant).not.toHaveProperty('relations')

    const none = { ...second, relation: null }
    const changed = run(
      setVariantRelation,
      { relation: none, at: 0, title: 'Plate' },
      first.links.variant
    )
    expect(changed.links.variant?.relations).toEqual([none])
    const cleared = run(clearVariantRelation, { at: 0, title: 'Plate' }, changed.links.variant)
    expect(cleared.links.variant).not.toHaveProperty('relations')
    expect(cleared.history.undo[0]!.label).toBe('Inherit what Plate depends on')
  })

  it('refuse a parameter that depends on itself, and a missing one', () => {
    const itself = { ...second, relation: { kind: 'product-of' as const, of: 'parameter-1' } }
    expect(() => run(setVariantRelation, { relation: itself, title: 'x' })).toThrow('on itself')
    expect(() => run(clearVariantRelation, { at: 0, title: 'x' })).toThrow('no longer exists')
  })
})

describe('own entity setting commands', () => {
  const entity = {
    key: { name: 'train-stop', position: { x: 1, y: 1 }, hash: '0' },
    settings: [
      { path: ['station'], value: 'Iron' },
      { path: ['priority'], value: 60 }
    ]
  }
  const own: VariantDef = { ...variant(), entities: [entity] }

  it('store the settings of an edit under its label, and nothing when none changed', () => {
    const args = { entities: [entity], label: 'Set station name' }
    const first = run(setVariantEntities, args)
    expect(first.links.variant).toEqual(own)
    expect(first.history.undo[0]!.label).toBe('Set station name')
    expect(run(setVariantEntities, args, own).changed).toBe(false)
    expect(run(setVariantEntities, { ...args, entities: [] }, own).links.variant).toEqual(variant())
  })

  it('clear one setting, then the entity with its last one', () => {
    const first = run(clearVariantEntity, { at: 0, setting: 0, title: 'station' }, own)
    expect(first.links.variant?.entities![0]!.settings).toEqual([{ path: ['priority'], value: 60 }])
    expect(first.history.undo[0]!.label).toBe('Inherit station')
    const second = run(
      clearVariantEntity,
      { at: 0, setting: 0, title: 'priority' },
      first.links.variant
    )
    expect(second.links.variant).toEqual(variant())
  })

  it('remove an orphan whole, and refuse one that is gone', () => {
    const result = run(clearVariantEntity, { at: 0, title: 'train-stop', orphan: true }, own)
    expect(result.links.variant).toEqual(variant())
    expect(result.history.undo[0]!.label).toBe('Remove train-stop')
    expect(() => run(clearVariantEntity, { at: 1, title: 'x' }, own)).toThrow('no longer exists')
    expect(() => run(clearVariantEntity, { at: 0, setting: 5, title: 'x' }, own)).toThrow(
      'no longer exists'
    )
  })
})

describe('excluded entities', () => {
  const key = (x: number): VariantEntityKey => ({
    name: 'inserter',
    position: { x, y: 0 },
    hash: `h${x}`
  })

  it('exclude new keys in one step, and nothing again', () => {
    const first = run(excludeVariantEntities, { keys: [key(1), key(2)] })
    expect(first.links.variant?.excluded).toEqual([key(1), key(2)])
    expect(first.history.undo[0]!.label).toBe('Exclude 2 entities')
    expect(run(excludeVariantEntities, { keys: [key(4)] }).history.undo[0]!.label).toBe(
      'Exclude 1 entity'
    )
    const again = run(excludeVariantEntities, { keys: [key(2)] }, first.links.variant)
    expect(again.changed).toBe(false)
    const more = run(excludeVariantEntities, { keys: [key(2), key(3)] }, first.links.variant)
    expect(more.links.variant?.excluded).toEqual([key(1), key(2), key(3)])
  })

  it('refuse more than the limit', () => {
    const keys = Array.from({ length: 1_001 }, (_, i) => key(i))
    expect(() => run(excludeVariantEntities, { keys })).toThrow('at most 1,000')
  })

  it('include again, dropping the list with its last one, and undo', () => {
    const def = { ...variant(), excluded: [key(1), key(2)] }
    const first = run(includeVariantEntities, { at: [0] }, def)
    expect(first.links.variant?.excluded).toEqual([key(2)])
    expect(first.history.undo[0]!.label).toBe('Include 1 entity')
    const all = run(includeVariantEntities, { at: [0, 1] }, def)
    expect(all.links.variant).toEqual(variant())
    const undone = undo(ENVELOPE, all.history, all.links)!
    expect(undone.links.variant).toEqual(def)
  })

  it('remove orphans under their own label, and refuse one that is gone', () => {
    const def = { ...variant(), excluded: [key(1)] }
    const result = run(includeVariantEntities, { at: [0], orphan: true }, def)
    expect(result.history.undo[0]!.label).toBe('Remove 1 exclusion')
    expect(() => run(includeVariantEntities, { at: [3] }, def)).toThrow('no longer excluded')
  })
})
