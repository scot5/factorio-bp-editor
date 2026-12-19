import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../codec'
import type { PrototypeDb } from '../prototypes'
import {
  idUses,
  keyOf,
  inheritBlocker,
  matchValues,
  newOrphans,
  parametersOf,
  readVariantDef,
  replaceRichText,
  resolveVariant,
  variantBook,
  variantRows,
  variantTargets,
  type ParameterKey,
  type ParameterValue,
  type VariantDef,
  type VariantName,
  type VariantChanges
} from '.'

const BASE_ID = '0b6c3c2e-1a7b-4c1e-9a55-0d3d5c1b2a10'

/** An unloader-like blueprint: one id parameter (Provide) and two number parameters. */
function unloader(): JsonObject {
  return {
    icons: [{ signal: { name: 'parameter-0' }, index: 1 }],
    entities: [
      {
        entity_number: 1,
        name: 'stack-inserter',
        position: { x: 3.5, y: 3.5 },
        direction: 4,
        control_behavior: {
          circuit_enabled: true,
          circuit_condition: {
            first_signal: { name: 'parameter-0' },
            constant: 3,
            comparator: '<'
          },
          circuit_contents_read_mode: 3
        },
        filters: [{ index: 3, name: 'parameter-0', quality: 'normal', comparator: '=' }],
        use_filters: true
      },
      {
        entity_number: 2,
        name: 'assembling-machine-3',
        position: { x: 3.5, y: 7.5 },
        recipe: 'parameter-0',
        recipe_quality: 'normal'
      },
      {
        entity_number: 3,
        name: 'train-stop',
        position: { x: 1, y: 3 },
        control_behavior: { set_trains_limit: true },
        manual_trains_limit: 3,
        priority: 5
      }
    ],
    wires: [[1, 1, 3, 1]],
    item: 'blueprint',
    label: 'Unloader',
    parameters: [
      {
        type: 'id',
        name: 'Provide',
        id: 'parameter-0',
        'quality-condition': { quality: 'normal', comparator: '=' }
      },
      { type: 'number', number: '3', name: 'Train Limit' },
      { type: 'number', number: '24', name: 'Stack', formula: '24*p0_s', dependent: true },
      { type: 'number', number: '5', name: 'Priority' }
    ],
    version: 562954250027018
  }
}

const entities = (b: JsonObject): JsonObject[] => b['entities'] as JsonObject[]
const entries = (b: JsonObject): JsonObject[] => b['parameters'] as JsonObject[]

/** A value set on the base's parameter at `index`, keyed as the editor keys it. */
function value(base: JsonObject, index: number, v: ParameterValue['value']): ParameterValue {
  const all = parametersOf(base)
  const parameter = all.find((p) => p.index === index)!
  return { key: keyOf(parameter, all), type: parameter.type, value: v } as ParameterValue
}

const changes = (
  values: ParameterValue[],
  extra: Partial<VariantChanges> = {}
): VariantChanges => ({
  values,
  ...extra
})

const db = {
  items: { 'iron-plate': { stackSize: 100 }, 'copper-plate': { stackSize: 100 } },
  recipes: {
    'iron-gear-wheel': { categories: ['crafting'], energy: 0.5, ingredients: [], results: [] }
  },
  fluids: ['water'],
  virtualSignals: ['signal-P', 'signal-Q'],
  qualities: { normal: { level: 0 }, uncommon: { level: 1 }, rare: { level: 2 } }
} as unknown as PrototypeDb

describe('parametersOf', () => {
  it('reads id and number entries, with their flags', () => {
    const params = parametersOf(unloader())
    expect(params.map((p) => [p.type, p.name, p.id ?? p.number, p.dependent, p.asked])).toEqual([
      ['id', 'Provide', 'parameter-0', false, true],
      ['number', 'Train Limit', '3', false, true],
      ['number', 'Stack', '24', true, true],
      ['number', 'Priority', '5', false, true]
    ])
  })

  it('skips entries it does not understand, keeping list positions', () => {
    const params = parametersOf({
      parameters: [42, { type: 'other' }, { type: 'number', number: '1' }]
    })
    expect(params).toEqual([
      { index: 2, type: 'number', number: '1', dependent: false, asked: true }
    ])
  })
})

describe('resolveVariant', () => {
  it('gives the base back exactly when nothing is set, without changing the base', () => {
    const base = Object.freeze(unloader()) as JsonObject
    const before = JSON.stringify(base)
    const result = resolveVariant(base, changes([]))
    expect(JSON.stringify(result.blueprint)).toBe(before)
    expect(JSON.stringify(base)).toBe(before)
    expect(result.warnings).toEqual([])
  })

  it('fills an id parameter in everywhere and keeps it listed, unticked', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(base, changes([value(base, 0, { name: 'iron-plate' })]))
    const [inserter, assembler] = entities(blueprint)
    expect(inserter!['control_behavior']).toMatchObject({
      circuit_condition: { first_signal: { name: 'iron-plate' } }
    })
    expect(inserter!['filters']).toEqual([
      { index: 3, name: 'iron-plate', quality: 'normal', comparator: '=' }
    ])
    expect(assembler!['recipe']).toBe('iron-plate')
    expect(blueprint['icons']).toEqual([{ signal: { name: 'iron-plate' }, index: 1 }])
    expect(entries(blueprint)[0]).toEqual({
      type: 'id',
      name: 'Provide',
      id: 'iron-plate',
      parameter: false,
      'quality-condition': { quality: 'normal', comparator: '=' }
    })
    expect(Object.keys(entries(blueprint)[0]!)).toEqual([
      'type',
      'name',
      'id',
      'parameter',
      'quality-condition'
    ])
    expect(JSON.stringify(blueprint)).not.toContain('parameter-0')
  })

  it('fills the parameter in rich text, such as a station name', () => {
    const base = unloader()
    entities(base)[2]!['station'] = 'Unload [item=parameter-0]'
    const { blueprint } = resolveVariant(base, changes([value(base, 0, { name: 'iron-plate' })]))
    expect(entities(blueprint)[2]!['station']).toBe('Unload [item=iron-plate]')
  })

  it('writes the type of a non-item signal before its name, and its quality over any other', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(
      base,
      changes([value(base, 0, { type: 'fluid', name: 'water', quality: 'rare' })])
    )
    const signal = (entities(blueprint)[0]!['control_behavior'] as JsonObject)['circuit_condition']
    expect((signal as JsonObject)['first_signal']).toEqual({
      type: 'fluid',
      name: 'water',
      quality: 'rare'
    })
    expect(Object.keys((signal as JsonObject)['first_signal'] as JsonObject)).toEqual([
      'type',
      'name',
      'quality'
    ])
    // The filter had a quality: the value's replaces it, in its place.
    const filter = (entities(blueprint)[0]!['filters'] as JsonObject[])[0]!
    expect(filter).toEqual({
      index: 3,
      type: 'fluid',
      name: 'water',
      quality: 'rare',
      comparator: '='
    })
    // The filled entry's condition agrees.
    expect(entries(blueprint)[0]!['quality-condition']).toEqual({
      quality: 'rare',
      comparator: '='
    })
  })

  it('leaves the references their quality when the value has none', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(base, changes([value(base, 0, { name: 'iron-plate' })]))
    expect((entities(blueprint)[0]!['filters'] as JsonObject[])[0]!['quality']).toBe('normal')
  })

  it('replaces every use of a number parameter, but no index, mode or position', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(base, changes([value(base, 1, 2)]))
    const [inserter, , stop] = entities(blueprint)
    const behaviour = inserter!['control_behavior'] as JsonObject
    expect((behaviour['circuit_condition'] as JsonObject)['constant']).toBe(2)
    expect(behaviour['circuit_contents_read_mode']).toBe(3)
    expect((inserter!['filters'] as JsonObject[])[0]!['index']).toBe(3)
    expect(stop!['manual_trains_limit']).toBe(2)
    expect(stop!['position']).toEqual({ x: 1, y: 3 })
    expect(blueprint['wires']).toEqual([[1, 1, 3, 1]])
    expect(entries(blueprint)[1]).toEqual({ type: 'number', number: '2', name: 'Train Limit' })
  })

  it('swaps two number values in one pass', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(base, changes([value(base, 1, 5), value(base, 3, 3)]))
    const stop = entities(blueprint)[2]!
    expect(stop['manual_trains_limit']).toBe(5)
    expect(stop['priority']).toBe(3)
  })

  it('sets a dependent parameter: its slots take the value and it keeps its formula', () => {
    const base = unloader()
    entities(base)[0]!['override_stack_size'] = 24
    const result = resolveVariant(base, changes([value(base, 2, 100)]))
    expect(result.orphans).toEqual([])
    expect(entities(result.blueprint)[0]!['override_stack_size']).toBe(100)
    expect(entries(result.blueprint)[2]).toEqual({
      type: 'number',
      number: '100',
      name: 'Stack',
      formula: '24*p0_s',
      dependent: true
    })
  })

  it('sets its own label and description, and its own icons or none', () => {
    const base = unloader()
    const own = resolveVariant(
      base,
      changes([], {
        label: 'Iron unloader',
        description: 'Iron',
        icons: [{ index: 1, signal: { name: 'iron-plate' } }]
      })
    ).blueprint
    expect(own['label']).toBe('Iron unloader')
    expect(own['icons']).toEqual([{ signal: { name: 'iron-plate' }, index: 1 }])
    // A new description goes where the game writes it: before icons.
    expect(Object.keys(own).slice(0, 2)).toEqual(['description', 'icons'])
    expect(resolveVariant(base, changes([], { icons: null })).blueprint['icons']).toBeUndefined()
    expect(resolveVariant(base, changes([], { label: '' })).blueprint['label']).toBeUndefined()
  })

  it('substitutes the variant icons too, so an icon of the parameter shows the value', () => {
    const base = unloader()
    const { blueprint } = resolveVariant(
      base,
      changes([value(base, 0, { name: 'copper-plate' })], {
        icons: [{ index: 2, signal: { name: 'parameter-0' } }]
      })
    )
    expect(blueprint['icons']).toEqual([{ signal: { name: 'copper-plate' }, index: 2 }])
  })

  it('points other entries at a filled parameter, and warns that they are its ingredients', () => {
    const base = unloader()
    entries(base).push({ type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' })
    const result = resolveVariant(base, changes([value(base, 0, { name: 'iron-gear-wheel' })]))
    expect(entries(result.blueprint)[4]!['ingredient-of']).toBe('iron-gear-wheel')
    expect(result.warnings.map((w) => w.kind)).toContain('ingredient-of')
  })

  it('changes an entry that names a real signal, and its references', () => {
    const base = unloader()
    entries(base).push({ type: 'id', name: 'Base Priority', id: 'signal-P', parameter: false })
    ;(entities(base)[0]!['control_behavior'] as JsonObject)['circuit_condition'] = {
      first_signal: { type: 'virtual', name: 'signal-P' },
      constant: 0,
      comparator: '>'
    }
    const { blueprint } = resolveVariant(
      base,
      changes([value(base, 4, { type: 'virtual', name: 'signal-Q' })])
    )
    const behaviour = entities(blueprint)[0]!['control_behavior'] as JsonObject
    expect((behaviour['circuit_condition'] as JsonObject)['first_signal']).toEqual({
      type: 'virtual',
      name: 'signal-Q'
    })
    expect(entries(blueprint)[4]).toMatchObject({ id: 'signal-Q', parameter: false })
  })

  it('round-trips numbers: setting the base values again gives the base back', () => {
    const base = unloader()
    const first = resolveVariant(base, changes([value(base, 1, 7), value(base, 3, 9)])).blueprint
    const back = resolveVariant(first, changes([value(first, 1, 3), value(first, 3, 5)])).blueprint
    expect(JSON.stringify(back)).toBe(JSON.stringify(base))
  })
})

describe('replaceRichText', () => {
  const map = new Map([
    ['parameter-0', { name: 'iron-plate' }],
    ['parameter-1', { type: 'fluid', name: 'water', quality: 'rare' }]
  ])

  it('fills signal tags in, with the kind of the new signal', () => {
    expect(replaceRichText('R[item=parameter-0] / [item=parameter-1]', map)).toBe(
      'R[item=iron-plate] / [fluid=water,quality=rare]'
    )
  })

  it("replaces a tag's quality with the signal's, and leaves other tags and text alone", () => {
    expect(replaceRichText('[item=parameter-1,quality=epic] [color=red]x[/color]', map)).toBe(
      '[fluid=water,quality=rare] [color=red]x[/color]'
    )
    expect(replaceRichText('[item=parameter-0,quality=epic]', map)).toBe(
      '[item=iron-plate,quality=epic]'
    )
    expect(replaceRichText('[item=parameter-5] [virtual-signal=signal-P]', map)).toBe(
      '[item=parameter-5] [virtual-signal=signal-P]'
    )
  })
})

describe('matching after the base changes', () => {
  it('finds id parameters by id after a rename and a reorder', () => {
    const base = unloader()
    const values = [value(base, 0, { name: 'iron-plate' })]
    const changed = unloader()
    const list = entries(changed)
    list.reverse()
    list.find((e) => e['id'] === 'parameter-0')!['name'] = 'Item'
    const { matches, orphans } = matchValues(parametersOf(changed), values)
    expect(orphans).toEqual([])
    expect(matches[0]!.parameter.index).toBe(3)
  })

  it('finds a renumbered number parameter by its unique name, and refreshes the key', () => {
    const base = unloader()
    const values = [value(base, 1, 2)]
    const changed = unloader()
    entries(changed)[1]!['number'] = '4'
    const result = resolveVariant(changed, changes(values))
    expect(result.orphans).toEqual([])
    expect(entities(result.blueprint)[2]!['manual_trains_limit']).toBe(3) // 3 is no longer the parameter
    expect(result.values[0]!.key).toMatchObject({ name: 'Train Limit', number: '4' })
  })

  it('finds a renamed number parameter by its value', () => {
    const base = unloader()
    const values = [value(base, 1, 2)]
    const changed = unloader()
    entries(changed)[1]!['name'] = 'Limit'
    expect(matchValues(parametersOf(changed), values).matches[0]!.parameter.name).toBe('Limit')
  })

  it('falls back to the position only when the count of that type is unchanged', () => {
    const base = unloader()
    const values = [value(base, 3, 8)]
    const renamed = unloader()
    Object.assign(entries(renamed)[3]!, { name: 'Prio', number: '6' })
    expect(matchValues(parametersOf(renamed), values).orphans).toEqual([])

    const grown = unloader()
    Object.assign(entries(grown)[3]!, { name: 'Prio', number: '6' })
    entries(grown).push({ type: 'number', number: '11' })
    expect(matchValues(parametersOf(grown), values).orphans).toEqual([0])
  })

  it('keeps values that match nothing as orphans, with a readable warning', () => {
    const base = unloader()
    const values = [value(base, 1, 2)]
    const gone = unloader()
    entries(gone).splice(1, 1)
    const result = resolveVariant(gone, changes(values))
    expect(result.orphans).toEqual(values)
    expect(result.warnings).toEqual([
      { kind: 'orphan', message: 'No longer in the base: Train Limit (was 3, set to 2).' }
    ])
  })
})

describe('warnings', () => {
  it('warns when two number parameters end up with the same value', () => {
    const base = unloader()
    const result = resolveVariant(base, changes([value(base, 1, 5)]))
    expect(result.warnings).toContainEqual({
      kind: 'shared-value',
      message: 'Train Limit and Priority are both 5; the game will change them together.'
    })
  })

  it('warns when a number parameter takes the value of another setting', () => {
    const base = unloader()
    entities(base)[2]!['control_behavior'] = { set_trains_limit: true, priority_constant: 40 }
    const result = resolveVariant(base, changes([value(base, 1, 40)]))
    expect(result.warnings.map((w) => w.message)).toContain(
      'Train Limit is now 40, the same as another setting; the game will change them together.'
    )
  })

  it('warns about a non-item in an item filter, an unknown recipe, and quality', () => {
    const base = unloader()
    const fluid = resolveVariant(
      base,
      changes([value(base, 0, { type: 'fluid', name: 'water' })]),
      db
    )
    expect(fluid.warnings.map((w) => w.message)).toEqual([
      'Provide is used as an item filter, but water is a fluid.',
      'Provide is used as a recipe, but there is no recipe named water.'
    ])
    // A value with a quality sets the condition; one without is checked against it.
    entries(base)[0]!['quality-condition'] = { quality: 'normal', comparator: '>' }
    const plain = resolveVariant(base, changes([value(base, 0, { name: 'iron-gear-wheel' })]), db)
    expect(plain.warnings.map((w) => w.kind)).toEqual(['wrong-kind', 'quality'])
    const rare = resolveVariant(
      base,
      changes([value(base, 0, { name: 'iron-gear-wheel', quality: 'rare' })]),
      db
    )
    expect(rare.warnings.map((w) => w.kind)).toEqual(['wrong-kind'])
  })
})

describe('review cases', () => {
  const messages = (r: { warnings: { message: string }[] }): string[] =>
    r.warnings.map((w) => w.message)

  it('a dependent parameter that shares the base value changes too, with a warning', () => {
    const base = unloader()
    entries(base)[2]!['number'] = '3'
    const result = resolveVariant(base, changes([value(base, 1, 2)]))
    expect(entities(result.blueprint)[2]!['manual_trains_limit']).toBe(2)
    expect(entries(result.blueprint)[2]!['number']).toBe('2')
    expect(messages(result)).toContain(
      'Train Limit and Stack both hold 3 in the base; the game cannot tell their settings apart, so Stack changes to 2 too.'
    )
  })

  it('two set parameters with the same base value cannot differ: the first in the list wins', () => {
    const base = unloader()
    entries(base)[3]!['number'] = '3'
    const result = resolveVariant(base, changes([value(base, 3, 6), value(base, 1, 5)]))
    expect(entities(result.blueprint)[2]!['manual_trains_limit']).toBe(5)
    expect(entries(result.blueprint)[1]!['number']).toBe('5')
    expect(entries(result.blueprint)[3]!['number']).toBe('5')
    expect(messages(result)).toContain(
      'Train Limit and Priority both hold 3 in the base, so they cannot differ: Priority gets 5, not 6.'
    )
  })

  it('never rewrites circuit_mode_of_operation', () => {
    const base = unloader()
    entities(base).push({
      entity_number: 4,
      name: 'storage-tank',
      position: { x: 9.5, y: 9.5 },
      control_behavior: { circuit_mode_of_operation: 0, circuit_condition: { constant: 0 } }
    })
    entries(base).push({ type: 'number', number: '0', name: 'Zero' })
    const { blueprint } = resolveVariant(base, changes([value(base, 4, 2)]))
    expect(entities(blueprint)[3]!['control_behavior']).toEqual({
      circuit_mode_of_operation: 0,
      circuit_condition: { constant: 2 }
    })
  })

  it('a name is unique only when no other parameter of the type has it, dependent ones included', () => {
    const base: JsonObject = {
      parameters: [
        { type: 'number', number: '3', name: 'Limit' },
        { type: 'number', number: '1', name: 'Other' }
      ]
    }
    const values = [value(base, 0, 7)]
    const changed: JsonObject = {
      parameters: [
        { type: 'number', number: '9', name: 'Limit', formula: '9*p0_s', dependent: true },
        { type: 'number', number: '8', name: 'Limit' },
        { type: 'number', number: '1', name: 'Other' }
      ]
    }
    expect(matchValues(parametersOf(changed), values).orphans).toEqual([0])
  })

  it('applies an id value with the same name, for its quality, and fills the entry in', () => {
    const base = unloader()
    entries(base)[0]!['id'] = 'iron-plate'
    const json = JSON.stringify(base).replaceAll('parameter-0', 'iron-plate')
    const named = JSON.parse(json) as JsonObject
    const { blueprint } = resolveVariant(
      named,
      changes([value(named, 0, { name: 'iron-plate', quality: 'legendary' })])
    )
    const condition = (entities(blueprint)[0]!['control_behavior'] as JsonObject)[
      'circuit_condition'
    ] as JsonObject
    expect(condition['first_signal']).toEqual({ name: 'iron-plate', quality: 'legendary' })
    expect(entries(blueprint)[0]!['parameter']).toBe(false)
  })

  it('treats a blank base number as no number, so zeros stay', () => {
    const base = unloader()
    entries(base)[3]!['number'] = ' '
    ;(entities(base)[0]!['control_behavior'] as JsonObject)['circuit_condition'] = { constant: 0 }
    const result = resolveVariant(base, changes([value(base, 3, 4)]))
    expect(result.warnings.map((w) => w.kind)).toEqual(['bad-number'])
    expect(JSON.stringify(result.blueprint)).toBe(JSON.stringify(base))
  })

  it("keeps an entry's display name, even one that reads like a placeholder", () => {
    const base = unloader()
    entries(base)[0]!['name'] = 'parameter-0'
    const { blueprint } = resolveVariant(base, changes([value(base, 0, { name: 'iron-plate' })]))
    expect(entries(blueprint)[0]).toMatchObject({ name: 'parameter-0', id: 'iron-plate' })
  })

  it('counts an unticked number entry as a plain setting for the shared-value warning', () => {
    const base = unloader()
    entries(base)[1]!['parameter'] = false
    const result = resolveVariant(base, changes([value(base, 3, 3)]))
    expect(messages(result)).toContain(
      'Priority is now 3, the same as another setting; the game will change them together.'
    )
  })

  it('does not warn about an ingredient the variant fills in as well', () => {
    const base = unloader()
    entries(base).push({ type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' })
    const both = resolveVariant(
      base,
      changes([value(base, 0, { name: 'iron-gear-wheel' }), value(base, 4, { name: 'iron-plate' })])
    )
    expect(both.warnings.map((w) => w.kind)).not.toContain('ingredient-of')
  })
})

describe('variantRows', () => {
  it('lists every base parameter in order, with the values set on them', () => {
    const base = unloader()
    const limit = value(base, 1, 2)
    const { rows, orphans } = variantRows(base, { values: [limit] })
    expect(rows.map((r) => [r.title, r.at])).toEqual([
      ['Provide', undefined],
      ['Train Limit', 0],
      ['Stack', undefined],
      ['Priority', undefined]
    ])
    expect(rows[1]!.value).toBe(limit)
    expect(rows[3]!.key).toEqual(value(base, 3, 0).key)
    expect(orphans).toEqual([])
  })

  it('lists values that match nothing as orphans, with what they were', () => {
    const base = unloader()
    const gone: ParameterValue = {
      key: { name: 'Wagons', index: 9, count: 9, number: '4' },
      type: 'number',
      value: 2
    }
    const signal: ParameterValue = {
      key: { id: 'parameter-5', index: 7, count: 9 },
      type: 'id',
      value: { name: 'iron-plate', quality: 'rare' }
    }
    const { orphans } = variantRows(base, { values: [value(base, 1, 2), gone, signal] })
    expect(orphans).toEqual([
      { at: 1, value: gone, title: 'Wagons', detail: 'was 4, set to 2' },
      { at: 2, value: signal, title: 'parameter-5', detail: 'set to iron-plate (rare)' }
    ])
  })
})

describe('inheritBlocker', () => {
  it('finds an orphan that would take over a parameter when its value is cleared', () => {
    const base = unloader()
    entries(base)[3] = { type: 'number', number: '3', name: 'Wagons' }
    const limit = value(base, 1, 5)
    const wagons = value(base, 3, 7)
    // The base loses Wagons: its value is an orphan with base number 3, like Train Limit.
    const next = unloader()
    entries(next).splice(3, 1)
    expect(variantRows(next, { values: [limit, wagons] }).orphans.map((o) => o.at)).toEqual([1])
    expect(inheritBlocker(next, [limit, wagons], 0)).toBe(wagons)
    expect(inheritBlocker(next, [limit], 0)).toBeUndefined()
    expect(inheritBlocker(next, [limit, wagons], 1)).toBeUndefined()
  })
})

describe('newOrphans', () => {
  it('lists only values the new base loses, not ones already orphaned', () => {
    const base = unloader()
    const limit = value(base, 1, 2)
    const old: ParameterValue = {
      key: { name: 'Gone', index: 9, number: '8' },
      type: 'number',
      value: 1
    }
    const next = unloader()
    entries(next).splice(1, 1)
    const variant = { values: [limit, old, value(base, 0, { name: 'iron-plate' })] }
    expect(newOrphans({ blueprint: base }, { blueprint: next }, variant)).toEqual([limit])
    expect(newOrphans({ blueprint: base }, { blueprint: base }, variant)).toEqual([])
  })
})

describe('readVariantDef', () => {
  it('accepts a valid definition and refuses a malformed one', () => {
    const def = {
      version: 1,
      base: BASE_ID,
      values: [{ key: { index: 1, count: 3 }, type: 'number', value: 2 }]
    }
    expect(readVariantDef(def)).toEqual(def)
    expect(readVariantDef({ ...def, version: 2 })).toBeNull()
    expect(readVariantDef({ ...def, base: '../../etc' })).toBeNull()
    expect(
      readVariantDef({ ...def, values: [{ key: { index: 0 }, type: 'number', value: 2 ** 31 }] })
    ).toBeNull()
  })
})

describe('variantBook', () => {
  const def = (values: ParameterValue[], label?: string): VariantDef => ({
    version: 1,
    base: BASE_ID,
    values,
    ...(label === undefined ? {} : { label })
  })

  it('holds the base in slot 0 and the variants resolved after it, in title order', () => {
    const base = unloader()
    const book = variantBook({ blueprint: base }, 'Unloader entry', [
      { title: 'Iron', variant: def([value(base, 0, { name: 'iron-plate' })], 'Iron unloader') },
      { title: 'Copper', variant: def([value(base, 1, 2)]) }
    ])!
    const root = book.envelope as { blueprint_book: JsonObject }
    expect(Object.keys(root.blueprint_book)).toEqual([
      'blueprints',
      'item',
      'label',
      'active_index',
      'version'
    ])
    expect(root.blueprint_book).toMatchObject({
      item: 'blueprint-book',
      label: 'Unloader',
      active_index: 0,
      version: base['version']
    })
    const slots = root.blueprint_book['blueprints'] as JsonObject[]
    expect(slots.map((s) => s['index'])).toEqual([0, 1, 2])
    expect(slots[0]!['blueprint']).toEqual(base)
    const copper = slots[1]!['blueprint'] as JsonObject
    const iron = slots[2]!['blueprint'] as JsonObject
    expect(copper['label']).toBe('Unloader')
    expect(entities(copper)[2]!['manual_trains_limit']).toBe(2)
    expect(iron['label']).toBe('Iron unloader')
    expect(entities(iron)[1]!['recipe']).toBe('iron-plate')
    expect(book.warnings).toEqual([])
  })

  it('does not share objects with the base, and names each warning by its variant', () => {
    const base = unloader()
    const before = JSON.stringify(base)
    const book = variantBook({ blueprint: base }, 'Unloader', [
      {
        title: 'Broken',
        variant: def([{ key: { index: 9, name: 'Gone', count: 1 }, type: 'number', value: 1 }])
      }
    ])!
    const slots = (book.envelope as { blueprint_book: JsonObject }).blueprint_book[
      'blueprints'
    ] as JsonObject[]
    expect(slots[0]!['blueprint']).not.toBe(base)
    expect(JSON.stringify(base)).toBe(before)
    expect(book.warnings.map((w) => [w.title, w.warning.kind])).toEqual([['Broken', 'orphan']])
  })

  it('takes the entry title when the base has no label, and refuses a book base', () => {
    const base = unloader()
    delete base['label']
    const book = variantBook({ blueprint: base }, 'Unloader entry', [])!
    expect(book.label).toBe('Unloader entry')
    expect((book.envelope as { blueprint_book: JsonObject }).blueprint_book['label']).toBe(
      'Unloader entry'
    )
    expect(variantBook({ blueprint_book: { blueprints: [] } }, 'Book', [])).toBeNull()
  })
})

/** The unloader with a second id parameter (Fuel, parameter-1) and a station name with rich text. */
function twoIds(): JsonObject {
  const base = unloader()
  const stop = entities(base)[2]!
  stop['station'] = '[item=parameter-0] Unload [item=parameter-1]'
  entities(base)[1]!['recipe'] = 'parameter-1'
  entries(base).push({ type: 'id', name: 'Fuel', id: 'parameter-1' })
  return base
}

describe('placeholder values (10 § Resolving step 2)', () => {
  it('renames the references, keeping their kind and quality, and keeps the entry asked', () => {
    const base = unloader()
    entities(base)[2]!['station'] = '[item=parameter-0] Unload'
    const result = resolveVariant(base, changes([value(base, 0, { name: 'parameter-1' })]))
    const [inserter, , stop] = entities(result.blueprint)
    expect(inserter!['filters']).toEqual([
      { index: 3, name: 'parameter-1', quality: 'normal', comparator: '=' }
    ])
    expect(entities(result.blueprint)[1]!['recipe']).toBe('parameter-1')
    expect(stop!['station']).toBe('[item=parameter-1] Unload')
    expect(result.blueprint['icons']).toEqual([{ signal: { name: 'parameter-1' }, index: 1 }])
    expect(entries(result.blueprint)[0]).toEqual({
      type: 'id',
      name: 'Provide',
      id: 'parameter-1',
      'quality-condition': { quality: 'normal', comparator: '=' }
    })
    expect(result.warnings).toEqual([])
  })

  it('swaps placeholders in one pass, and does not chain a rename into a fill', () => {
    const base = twoIds()
    const swapped = resolveVariant(
      base,
      changes([value(base, 0, { name: 'parameter-1' }), value(base, 4, { name: 'parameter-0' })])
    )
    expect(entities(swapped.blueprint)[2]!['station']).toBe(
      '[item=parameter-1] Unload [item=parameter-0]'
    )
    expect(entities(swapped.blueprint)[1]!['recipe']).toBe('parameter-0')

    const filled = resolveVariant(
      base,
      changes([value(base, 0, { name: 'parameter-1' }), value(base, 4, { name: 'iron-plate' })])
    )
    expect(entities(filled.blueprint)[2]!['station']).toBe(
      '[item=parameter-1] Unload [item=iron-plate]'
    )
    expect(entries(filled.blueprint)[4]).toMatchObject({ id: 'iron-plate', parameter: false })
    expect(filled.warnings.map((w) => w.kind)).not.toContain('same-placeholder')
  })

  it('warns when a rename puts two asked parameters on one placeholder', () => {
    const base = twoIds()
    const result = resolveVariant(base, changes([value(base, 0, { name: 'parameter-1' })]))
    expect(result.warnings).toContainEqual({
      kind: 'same-placeholder',
      message: 'Provide and Fuel both use parameter-1; the game will ask for it once.'
    })
  })

  it('renames the formula variables of a renamed placeholder, in one pass', () => {
    const base = twoIds()
    entries(base)[2]!['formula'] = '24*p0_s+p1_i2-ts+xp0_s'
    const swapped = resolveVariant(
      base,
      changes([value(base, 0, { name: 'parameter-1' }), value(base, 4, { name: 'parameter-0' })])
    )
    expect(entries(swapped.blueprint)[2]!['formula']).toBe('24*p1_s+p0_i2-ts+xp0_s')
    // A fill leaves the formula as it is.
    const filled = resolveVariant(base, changes([value(base, 4, { name: 'iron-plate' })]))
    expect(entries(filled.blueprint)[2]!['formula']).toBe('24*p0_s+p1_i2-ts+xp0_s')
  })

  it('makes ingredient-of follow a renamed parameter', () => {
    const base = twoIds()
    entries(base)[4]!['ingredient-of'] = 'parameter-0'
    const result = resolveVariant(base, changes([value(base, 0, { name: 'parameter-2' })]))
    expect(entries(result.blueprint)[4]!['ingredient-of']).toBe('parameter-2')
  })
})

/** The unloader with a constant combinator holding iron ore = 50, neither a parameter. */
function withConstant(): JsonObject {
  const base = unloader()
  entities(base).push({
    entity_number: 4,
    name: 'constant-combinator',
    position: { x: 6.5, y: 0.5 },
    control_behavior: {
      sections: {
        sections: [
          {
            index: 1,
            filters: [{ index: 1, name: 'iron-ore', quality: 'normal', comparator: '=', count: 50 }]
          }
        ]
      }
    }
  })
  return base
}

/** A value set on the target (entry or settings value) at `index`. */
function targetValue(base: JsonObject, index: number, v: ParameterValue['value']): ParameterValue {
  const all = variantTargets(base)
  const target = all.find((p) => p.index === index)!
  return { key: keyOf(target, all), type: target.type, value: v } as ParameterValue
}

describe('settings values (10 § Settings values)', () => {
  it('lists the ids and amounts no entry covers, after the entries', () => {
    const base = withConstant()
    entities(base)[2]!['control_behavior'] = {
      set_trains_limit: true,
      // A schedule interrupt's name is no signal, nor are tags in it; neither is a placeholder.
      circuit_condition: { first_signal: { type: 'virtual', name: 'signal-A' }, constant: 50 }
    }
    base['schedules'] = [
      { schedule: { interrupts: [{ name: 'Refuel [item=copper-plate]', conditions: [] }] } }
    ]
    const settings = variantTargets(base).filter((p) => p.setting)
    expect(settings.map((p) => [p.index, p.type, p.id ?? p.number])).toEqual([
      [4, 'id', 'signal-A'],
      [5, 'id', 'iron-ore'],
      [6, 'number', '50']
    ])
  })

  it('sets them in the settings and leaves the parameter list alone', () => {
    const base = withConstant()
    const result = resolveVariant(
      base,
      changes([targetValue(base, 4, { name: 'copper-ore' }), targetValue(base, 5, 20)])
    )
    const filter = (
      (entities(result.blueprint)[3]!['control_behavior'] as JsonObject)['sections'] as JsonObject
    )['sections'] as JsonObject[]
    expect(filter[0]!['filters']).toEqual([
      { index: 1, name: 'copper-ore', quality: 'normal', comparator: '=', count: 20 }
    ])
    expect(result.blueprint['parameters']).toEqual(base['parameters'])
    expect(result.orphans).toEqual([])
  })

  it('keeps a settings key off the entries, and an entry key off the settings', () => {
    const base = withConstant()
    const ore = targetValue(base, 4, { name: 'copper-ore' })
    const gone = withConstant()
    entities(gone).pop()
    expect(resolveVariant(gone, changes([ore])).orphans).toEqual([ore])
    // Train Limit unticked in the base: 3 is now a settings value, but the value is an orphan.
    const limit = value(base, 1, 2)
    const unticked = withConstant()
    entries(unticked).splice(1, 1)
    expect(resolveVariant(unticked, changes([limit])).orphans).toEqual([limit])
  })

  it('hides rows without a name, the settings values among them', () => {
    const base = withConstant()
    entries(base).push({ type: 'id', id: 'parameter-1' })
    const { rows } = variantRows(base, { values: [] })
    expect(rows.filter((r) => r.hidden).map((r) => r.title)).toEqual([
      'parameter-1',
      'iron-ore',
      'Amount 50'
    ])
  })
})

describe('names (10 § Renaming)', () => {
  const nameOf = (base: JsonObject, index: number, name: string): VariantName => {
    const all = variantTargets(base)
    const target = all.find((p) => p.index === index)!
    return { key: keyOf(target, all), type: target.type, name }
  }

  it('renames entries, adding a name where the entry had none', () => {
    const base = unloader()
    entries(base).push({ type: 'id', id: 'parameter-1' })
    const names = [nameOf(base, 1, 'Wagons'), nameOf(base, 4, 'Fuel')]
    const result = resolveVariant(base, changes([], { names }))
    expect(entries(result.blueprint)[1]).toEqual({ type: 'number', number: '3', name: 'Wagons' })
    expect(entries(result.blueprint)[4]).toEqual({ type: 'id', name: 'Fuel', id: 'parameter-1' })
    expect(result.names).toEqual(names)

    const { rows } = variantRows(base, { values: [], names })
    expect(rows[1]).toMatchObject({ title: 'Wagons', nameAt: 0, name: 'Wagons', hidden: false })
    expect(rows[4]).toMatchObject({ title: 'Fuel', hidden: false })
  })

  it('keeps names that match nothing as orphans, with a warning', () => {
    const base = unloader()
    const names = [nameOf(base, 1, 'Wagons')]
    const gone = unloader()
    entries(gone).splice(1, 1)
    const result = resolveVariant(gone, changes([], { names }))
    expect(result.nameOrphans).toEqual(names)
    expect(result.warnings).toContainEqual({
      kind: 'orphan',
      message: 'No longer in the base: Train Limit (renamed to Wagons).'
    })
    expect(variantRows(gone, { values: [], names }).nameOrphans).toEqual([
      { at: 0, title: 'Train Limit', detail: 'renamed to Wagons' }
    ])
  })
})

describe('review fixes (build step 6)', () => {
  it('fills and renames by the original id, so a rename never takes a fill', () => {
    const base = withConstant()
    const result = resolveVariant(
      base,
      changes([value(base, 0, { name: 'iron-ore' }), targetValue(base, 4, { name: 'parameter-1' })])
    )
    const inserter = entities(result.blueprint)[0]!
    expect(inserter['filters']).toEqual([
      { index: 3, name: 'iron-ore', quality: 'normal', comparator: '=' }
    ])
    // A settings value cannot take a placeholder: no entry would declare it.
    const sections = (entities(result.blueprint)[3]!['control_behavior'] as JsonObject)[
      'sections'
    ] as JsonObject
    expect(JSON.stringify(sections)).toContain('"name":"iron-ore"')
    expect(JSON.stringify(sections)).not.toContain('parameter-1')
  })

  it('does not move a removed parameter name onto an entry with the same number', () => {
    const base = unloader()
    entries(base).push({ type: 'number', number: '3', name: 'Wagons' })
    const all = variantTargets(base)
    const named = all.find((p) => p.index === 1)!
    const names = [{ key: keyOf(named, all), type: 'number' as const, name: 'Cars' }]
    const gone = unloader()
    entries(gone).splice(1, 1)
    entries(gone).push({ type: 'number', number: '3' })
    const result = resolveVariant(gone, changes([], { names }))
    expect(result.nameOrphans).toEqual(names)
  })

  it('leaves interrupt titles alone when a signal of that name is set', () => {
    const base = withConstant()
    base['schedules'] = [{ schedule: { interrupts: [{ name: 'iron-ore', conditions: [] }] } }]
    const result = resolveVariant(base, changes([targetValue(base, 4, { name: 'copper-ore' })]))
    expect(JSON.stringify(result.blueprint['schedules'])).toContain('"name":"iron-ore"')
  })

  it('compares with the settings amounts as resolved: one the variant moves no longer collides', () => {
    const base = withConstant()
    const shared =
      'Train Limit is now 50, the same as another setting; the game will change them together.'
    const alone = resolveVariant(base, changes([targetValue(base, 1, 50)]))
    expect(alone.warnings.map((w) => w.message)).toContain(shared)
    const moved = resolveVariant(base, changes([targetValue(base, 1, 50), targetValue(base, 5, 3)]))
    expect(moved.warnings.map((w) => w.kind)).not.toContain('shared-value')
  })

  it('a conflicting dependent keeps its formula, and an amount taking a parameter value warns', () => {
    const base = unloader()
    entries(base)[2]!['number'] = '3'
    const conflict = resolveVariant(base, changes([value(base, 1, 4), value(base, 2, 9)]))
    expect(entries(conflict.blueprint)[2]).toEqual({
      type: 'number',
      number: '4',
      name: 'Stack',
      formula: '24*p0_s',
      dependent: true
    })

    const plain = withConstant()
    const result = resolveVariant(plain, changes([targetValue(plain, 5, 3)]))
    expect(result.warnings.map((w) => w.message)).toContain(
      'Amount 50 is now 3, the same as Train Limit; the game will change them together.'
    )
  })
})

describe('quality of a placeholder (build step 7)', () => {
  it('sets the quality on every reference and the condition, keeping the parameter asked', () => {
    const base = unloader()
    entities(base)[2]!['station'] = '[item=parameter-0,quality=normal] Unload [item=parameter-0]'
    const result = resolveVariant(
      base,
      changes([value(base, 0, { name: 'parameter-0', quality: 'uncommon' })])
    )
    const [inserter, , stop] = entities(result.blueprint)
    expect(inserter!['filters']).toEqual([
      { index: 3, name: 'parameter-0', quality: 'uncommon', comparator: '=' }
    ])
    // A signal without a quality gets it after its name.
    const condition = (inserter!['control_behavior'] as JsonObject)['circuit_condition']
    expect((condition as JsonObject)['first_signal']).toEqual({
      name: 'parameter-0',
      quality: 'uncommon'
    })
    expect(stop!['station']).toBe(
      '[item=parameter-0,quality=uncommon] Unload [item=parameter-0,quality=uncommon]'
    )
    expect(entries(result.blueprint)[0]).toEqual({
      type: 'id',
      name: 'Provide',
      id: 'parameter-0',
      'quality-condition': { quality: 'uncommon', comparator: '=' }
    })
    expect(result.warnings).toEqual([])
  })

  it('renames and sets the quality together, adding a condition to an entry without one', () => {
    const base = unloader()
    delete entries(base)[0]!['quality-condition']
    const result = resolveVariant(
      base,
      changes([value(base, 0, { name: 'parameter-2', quality: 'rare' })])
    )
    expect((entities(result.blueprint)[0]!['filters'] as JsonObject[])[0]).toMatchObject({
      name: 'parameter-2',
      quality: 'rare'
    })
    expect(entries(result.blueprint)[0]).toEqual({
      type: 'id',
      name: 'Provide',
      id: 'parameter-2',
      'quality-condition': { quality: 'rare', comparator: '=' }
    })
    expect(entries(result.blueprint)[2]!['formula']).toBe('24*p2_s')
  })

  it("changes nothing for the parameter's own placeholder without a quality", () => {
    const base = unloader()
    const result = resolveVariant(base, changes([value(base, 0, { name: 'parameter-0' })]))
    expect(JSON.stringify(result.blueprint)).toBe(JSON.stringify(base))
  })
})

describe('not-parametrised number entries', () => {
  it('reads them as listed, not asked', () => {
    const params = parametersOf({
      parameters: [{ type: 'number', 'not-parametrised': true, number: '100', name: 'Base' }]
    })
    expect(params[0]).toMatchObject({ name: 'Base', asked: false })
  })
})

describe('inheritBlocker for names and variables', () => {
  it('finds an orphan that would take a parameter whose name or variable is cleared', () => {
    // Two entries named Limit: overrides keyed by index; the base then drops the first.
    const base = unloader()
    entries(base).push({ type: 'number', number: '9', name: 'Train Limit', variable: 'b' })
    entries(base)[1]!['variable'] = 'a'
    const all = parametersOf(base)
    const keyAt = (index: number): ParameterKey =>
      keyOf(
        all.find((p) => p.index === index)!,
        all
      )
    const variables = [
      { key: keyAt(1), type: 'number' as const, variable: 'x' },
      { key: keyAt(4), type: 'number' as const, variable: 'y' }
    ]
    const gone = unloader()
    entries(gone).splice(1, 1)
    entries(gone).push({ type: 'number', number: '9', name: 'Train Limit', variable: 'b' })
    // The first override took the remaining Limit by name; the second is an orphan.
    expect(variantRows(gone, { values: [], variables }).variableOrphans.map((o) => o.at)).toEqual([
      1
    ])
    // Clearing the first would let the orphan take its place.
    expect(inheritBlocker(gone, variables, 0, { entries: true })).toEqual(variables[1])
    // Without a competing orphan, clearing is fine.
    expect(inheritBlocker(base, variables, 0, { entries: true })).toBeUndefined()
  })
})

describe('idUses', () => {
  it('finds tags, not text that only looks like one, nor interrupt titles', () => {
    const blueprint: JsonObject = {
      entities: [
        { entity_number: 1, name: 'train-stop', station: 'Load [item=parameter-0,quality=rare]' },
        { entity_number: 2, name: 'train-stop', station: 'ratio =parameter-0, ok' }
      ],
      schedules: [
        {
          schedule: {
            interrupts: [
              {
                name: 'Refuel [item=parameter-0]',
                conditions: [
                  { type: 'item_count', condition: { first_signal: { name: 'parameter-0' } } }
                ]
              }
            ]
          }
        }
      ]
    }
    expect(idUses(blueprint, 'parameter-0')).toEqual({
      entities: [0],
      schedules: true,
      icons: false
    })
    const titleOnly: JsonObject = {
      schedules: [{ schedule: { interrupts: [{ name: 'parameter-0', conditions: [] }] } }]
    }
    expect(idUses(titleOnly, 'parameter-0').schedules).toBe(false)
  })
})
