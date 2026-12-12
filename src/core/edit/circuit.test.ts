import { describe, expect, it } from 'vitest'
import { encode, type BlueprintEnvelope, type JsonObject } from '../codec'
import { fallbackPrototypeLookup as lookup } from '../prototypes'
import {
  comparatorOf,
  deciderParameters,
  emptyHistory,
  execute,
  newDeciderCondition,
  newSection,
  sectionsOf,
  setControlBehavior,
  signalId,
  signalValue,
  undo,
  withArithmetic,
  withCondition,
  withItem,
  withKey,
  withOperand,
  withOutput,
  withSectionActive,
  withSectionFilter,
  withSections,
  type ExecuteResult
} from '.'

function blueprint(entities: JsonObject[]): BlueprintEnvelope {
  return {
    blueprint: {
      item: 'blueprint',
      entities: entities.map((e, i) => ({ entity_number: i + 1, ...e })),
      version: 562954250027018
    }
  }
}

const entitiesOf = (envelope: BlueprintEnvelope): JsonObject[] =>
  (envelope['blueprint'] as JsonObject)['entities'] as JsonObject[]

function setCb(
  doc: BlueprintEnvelope,
  indexes: number[],
  values: Record<string, JsonObject[keyof JsonObject] | undefined>
): Extract<ExecuteResult, { ok: true }> {
  const result = execute(
    doc,
    emptyHistory(),
    setControlBehavior,
    { indexes, lookup, values, label: 'Set' },
    { now: 0 }
  )
  if (!result.ok) throw new Error(result.message)
  expect(encode(undo(result.envelope, result.history)!.envelope)).toBe(encode(doc))
  return result
}

const lamp = (extra: JsonObject = {}): JsonObject => ({
  name: 'small-lamp',
  position: { x: 0.5, y: 0.5 },
  ...extra
})

describe('setControlBehavior', () => {
  it('creates control_behavior on entities without one', () => {
    const doc = blueprint([lamp(), lamp({ position: { x: 2.5, y: 0.5 } })])
    const result = setCb(doc, [0, 1], { circuit_enabled: true })
    for (const e of entitiesOf(result.envelope))
      expect(e['control_behavior']).toEqual({ circuit_enabled: true })
  })

  it('sets keys in place and removes control_behavior once empty', () => {
    const doc = blueprint([
      lamp({ control_behavior: { circuit_enabled: true, use_colors: true }, tags: { a: 1 } })
    ])
    const set = setCb(doc, [0], { circuit_enabled: false })
    expect(Object.keys(entitiesOf(set.envelope)[0]!['control_behavior'] as JsonObject)).toEqual([
      'circuit_enabled',
      'use_colors'
    ])
    const removed = setCb(doc, [0], { circuit_enabled: undefined, use_colors: undefined })
    const entity = entitiesOf(removed.envelope)[0]!
    expect(entity).not.toHaveProperty('control_behavior')
    expect(Object.keys(entity)).toEqual(['entity_number', 'name', 'position', 'tags'])
  })

  it('fills keys only on entities that lack them', () => {
    const own = { type: 'virtual', name: 'signal-A' }
    const red = { type: 'virtual', name: 'signal-red' }
    const doc = blueprint([
      lamp(),
      lamp({ position: { x: 2.5, y: 0.5 }, control_behavior: { red_signal: own } })
    ])
    const result = execute(
      doc,
      emptyHistory(),
      setControlBehavior,
      {
        indexes: [0, 1],
        lookup,
        values: { color_mode: 1 },
        fill: { red_signal: red },
        label: 'Set'
      },
      { now: 0 }
    )
    if (!result.ok) throw new Error(result.message)
    const [first, second] = entitiesOf(result.envelope)
    expect(first!['control_behavior']).toEqual({ color_mode: 1, red_signal: red })
    expect(second!['control_behavior']).toEqual({ red_signal: own, color_mode: 1 })
  })

  it('makes no step when only removing keys that are absent', () => {
    const doc = blueprint([lamp()])
    const result = execute(
      doc,
      emptyHistory(),
      setControlBehavior,
      { indexes: [0], lookup, values: { circuit_enabled: undefined }, label: 'Set' },
      { now: 0 }
    )
    expect(result.ok && result.changed).toBe(false)
  })

  it('merges repeated edits of the same keys', () => {
    const doc = blueprint([lamp()])
    const args = { indexes: [0], lookup, label: 'Set' }
    const opts = { now: 0 }
    const first = execute(
      doc,
      emptyHistory(),
      setControlBehavior,
      { ...args, values: { circuit_condition: { constant: 1 } } },
      opts
    )
    if (!first.ok) throw new Error(first.message)
    const second = execute(
      first.envelope,
      first.history,
      setControlBehavior,
      { ...args, values: { circuit_condition: { constant: 12 } } },
      { now: 10 }
    )
    if (!second.ok) throw new Error(second.message)
    expect(second.history.undo).toHaveLength(1)
  })
})

describe('signals', () => {
  it('writes items without a type and normal quality without a key', () => {
    expect(signalId({ type: 'item', name: 'iron-plate', quality: 'normal' })).toEqual({
      name: 'iron-plate'
    })
    expect(signalId({ type: 'virtual', name: 'signal-A', quality: 'rare' })).toEqual({
      type: 'virtual',
      name: 'signal-A',
      quality: 'rare'
    })
  })

  it('reads signals, ignoring nameless and null ones', () => {
    expect(signalValue({ type: 'fluid', name: 'water' })).toEqual({ type: 'fluid', name: 'water' })
    expect(signalValue(null)).toBeUndefined()
    expect(signalValue({ type: 'virtual' })).toBeUndefined()
  })
})

describe('withKey', () => {
  const order = ['a', 'b', 'c']
  it('keeps an existing key in place', () => {
    expect(Object.keys(withKey({ c: 1, a: 2 }, 'c', 3, order))).toEqual(['c', 'a'])
  })
  it('puts a new key before the first later key in the order', () => {
    expect(Object.keys(withKey({ a: 1, c: 2, x: 0 }, 'b', 3, order))).toEqual(['a', 'b', 'c', 'x'])
  })
  it('appends keys outside the order, and removes for undefined', () => {
    expect(Object.keys(withKey({ a: 1 }, 'z', 3, order))).toEqual(['a', 'z'])
    expect(withKey({ a: 1, b: 2 }, 'a', undefined, order)).toEqual({ b: 2 })
  })
})

describe('withCondition', () => {
  const s = { type: 'virtual', name: 'signal-A' }

  it('writes the keys in the order the game does', () => {
    const c = withCondition({ comparator: '>' }, { first: s, constant: 5 })
    expect(Object.keys(c)).toEqual(['first_signal', 'constant', 'comparator'])
    expect(c).toEqual({ first_signal: s, constant: 5, comparator: '>' })
  })

  it('swaps the constant for a second signal and back', () => {
    const withSecond = withCondition(
      { first_signal: s, constant: 5, comparator: '<' },
      { second: { name: 'iron-plate' } }
    )
    expect(withSecond).toEqual({
      first_signal: s,
      second_signal: { name: 'iron-plate' },
      comparator: '<'
    })
    expect(Object.keys(withCondition(withSecond, { second: null }))).toEqual([
      'first_signal',
      'constant',
      'comparator'
    ])
  })

  it('clears the first signal and the constant', () => {
    expect(
      withCondition({ first_signal: s, constant: 3 }, { first: null, constant: undefined })
    ).toEqual({})
  })

  it('keeps unknown keys and decider networks', () => {
    const c = withCondition(
      { first_signal: s, first_signal_networks: { red: false }, extra: 1 },
      { comparator: '≠', compareType: 'and' }
    )
    expect(c).toEqual({
      first_signal: s,
      first_signal_networks: { red: false },
      extra: 1,
      comparator: '≠',
      compare_type: 'and'
    })
  })

  it('reads ASCII comparators as the Unicode ones, `<` by default', () => {
    expect(comparatorOf({ comparator: '!=' })).toBe('≠')
    expect(comparatorOf({ comparator: '>=' })).toBe('≥')
    expect(comparatorOf({})).toBe('<')
    expect(comparatorOf(undefined)).toBe('<')
  })
})

describe('decider combinator', () => {
  it('always has the three lists, keeping other keys', () => {
    expect(deciderParameters({ conditions: [{ constant: 1 }], x: 1 })).toEqual({
      conditions: [{ constant: 1 }],
      x: 1,
      outputs: [],
      else_outputs: []
    })
    expect(deciderParameters(undefined)).toEqual({ conditions: [], outputs: [], else_outputs: [] })
  })

  it('joins later new conditions with and', () => {
    expect(newDeciderCondition(true)).toEqual({ constant: 0, comparator: '<' })
    expect(newDeciderCondition(false)).toEqual({
      constant: 0,
      comparator: '<',
      compare_type: 'and'
    })
  })

  it('switches an output between the input count and a constant', () => {
    const out = withOutput({ signal: { name: 'iron-plate' } }, { copyCount: false, constant: 5 })
    expect(out).toEqual({
      signal: { name: 'iron-plate' },
      copy_count_from_input: false,
      constant: 5
    })
    expect(withOutput(out, { copyCount: true })).toEqual({ signal: { name: 'iron-plate' } })
    expect(withOutput({}, { signal: { type: 'virtual', name: 'signal-each' } })).toEqual({
      signal: { type: 'virtual', name: 'signal-each' }
    })
  })

  it('replaces, appends and removes list items', () => {
    expect(withItem([1, 2, 3], 1, 9)).toEqual([1, 9, 3])
    expect(withItem([1, 2], 2, 9)).toEqual([1, 2, 9])
    expect(withItem([1, 2, 3], 0, null)).toEqual([2, 3])
  })
})

describe('arithmetic combinator', () => {
  // From 2.4GW_nuclear.txt.
  const params = {
    first_signal: { name: 'uranium-fuel-cell' },
    second_constant: -12000,
    operation: '*',
    output_signal: { type: 'virtual', name: 'signal-info' }
  }

  it('swaps an operand between a signal and a constant', () => {
    const second = withOperand(params, 'second', { signal: { type: 'virtual', name: 'signal-A' } })
    expect(Object.keys(second)).toEqual([
      'first_signal',
      'second_signal',
      'operation',
      'output_signal'
    ])
    const first = withOperand(params, 'first', { signal: null })
    expect(Object.keys(first)).toEqual([
      'first_constant',
      'second_constant',
      'operation',
      'output_signal'
    ])
    expect(first['first_constant']).toBe(0)
    expect(withOperand(params, 'second', { constant: 7 })['second_constant']).toBe(7)
  })

  it('sets the operation and output', () => {
    expect(withArithmetic(params, 'operation', '+')['operation']).toBe('+')
    expect(withArithmetic({}, 'output_signal', { name: 'coal' })).toEqual({
      output_signal: { name: 'coal' }
    })
  })
})

describe('logistic sections', () => {
  // From the constant combinator in 2.4GW_nuclear.txt.
  const sections = {
    sections: [
      {
        index: 1,
        filters: [
          {
            index: 1,
            type: 'virtual',
            name: 'signal-info',
            quality: 'normal',
            comparator: '=',
            count: 20
          }
        ]
      }
    ]
  }
  const section = sectionsOf(sections)[0]!

  it('adds filters as the game writes them, with the next index', () => {
    const next = withSectionFilter(section, 1, { signal: { type: 'item', name: 'iron-plate' } })
    expect((next['filters'] as JsonObject[])[1]).toEqual({
      index: 2,
      name: 'iron-plate',
      quality: 'normal',
      comparator: '=',
      count: 1
    })
  })

  it('changes a filter in place, keeping its index and count', () => {
    const next = withSectionFilter(section, 0, {
      signal: { type: 'item', name: 'coal', quality: 'rare' }
    })
    expect((next['filters'] as JsonObject[])[0]).toEqual({
      index: 1,
      name: 'coal',
      quality: 'rare',
      comparator: '=',
      count: 20
    })
    const count = withSectionFilter(section, 0, { count: -5 })
    expect((count['filters'] as JsonObject[])[0]!['count']).toBe(-5)
  })

  it('removes filters, dropping an empty list', () => {
    expect(withSectionFilter(section, 0, null)).toEqual({ index: 1 })
  })

  it('adds, switches and removes sections', () => {
    const list = sectionsOf(sections)
    expect(newSection(list)).toEqual({ index: 2 })
    expect(newSection([])).toEqual({ index: 1 })
    expect(withSectionActive(section, false)['active']).toBe(false)
    expect(withSectionActive({ ...section, active: false }, true)).toEqual(section)
    expect(withSections({ ...sections, trash_not_requested: true }, [])).toEqual({
      trash_not_requested: true
    })
  })
})
