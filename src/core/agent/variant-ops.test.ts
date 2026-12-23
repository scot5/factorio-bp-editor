import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { emptyHistory, execute, NOTHING_TO_EXCLUDE, undo, VARIANT_READ_ONLY } from '../edit'
import { fallbackPrototypeLookup } from '../prototypes'
import { emptyVariant, resolveEnvelope, type VariantDef } from '../variants'
import {
  AGENT_OP,
  applyAgentOps,
  describeOp,
  opEntities,
  runOps,
  type AgentOp,
  type OpContext,
  type OpResult
} from './ops'
import { pinVariantOps } from './variant-ops'

/** Agent ops on a variant document (docs/spec/10-variants.md § Agent access). */

const BASE_ID = '00000000-0000-4000-8000-000000000001'

/** A stop, a decider and three chests; base numbers 4, 7, 11, 12, 13. */
const base: BlueprintEnvelope = {
  blueprint: {
    item: 'blueprint',
    label: 'Unloader',
    entities: [
      {
        entity_number: 4,
        name: 'train-stop',
        position: { x: 1, y: 1 },
        station: '[item=parameter-0] Load',
        manual_trains_limit: 3
      },
      {
        entity_number: 7,
        name: 'decider-combinator',
        position: { x: 4.5, y: 1 },
        control_behavior: { circuit_condition: { constant: 2000 } }
      },
      { entity_number: 11, name: 'steel-chest', position: { x: 6.5, y: 0.5 }, bar: 5 },
      { entity_number: 12, name: 'steel-chest', position: { x: 7.5, y: 0.5 }, bar: 6 },
      { entity_number: 13, name: 'steel-chest', position: { x: 8.5, y: 0.5 }, bar: 7 }
    ],
    parameters: [
      { type: 'id', name: 'Item', id: 'parameter-0' },
      { type: 'number', number: '3', name: 'Train limit' },
      { type: 'number', number: '2000', name: 'Wagon', variable: 'w' },
      { type: 'number', number: '4000', name: 'Train', formula: 'w*2', dependent: true },
      { type: 'id', name: 'Part', id: 'parameter-1' }
    ],
    version: 562954250027018
  }
}

const ctx: OpContext = { db: null, lookup: fallbackPrototypeLookup, base }
const ops = (...list: unknown[]): AgentOp[] => AGENT_OP.array().parse(list)
const set = (index: number, change: unknown): unknown => ({ op: 'set_parameter', index, change })
const clear = (index: number, field: string): unknown => ({ op: 'clear_parameter', index, field })
const blueprintIn = (envelope: BlueprintEnvelope): JsonObject =>
  (envelope as unknown as { blueprint: JsonObject }).blueprint
const entitiesIn = (envelope: BlueprintEnvelope): JsonObject[] =>
  blueprintIn(envelope)['entities'] as JsonObject[]
const entriesIn = (envelope: BlueprintEnvelope): JsonObject[] =>
  blueprintIn(envelope)['parameters'] as JsonObject[]

interface Ran {
  envelope: BlueprintEnvelope
  variant: VariantDef
  results: OpResult[]
}

function run(list: AgentOp[], variant: VariantDef = emptyVariant(BASE_ID)): Ran {
  const { envelope } = resolveEnvelope(base, variant)!
  const out = runOps(envelope, list, ctx, { variant })
  return { envelope: out.envelope, variant: out.links.variant!, results: out.results }
}

/** Runs ops that must all apply. */
function ok(list: AgentOp[], variant?: VariantDef): Ran {
  const out = run(list, variant)
  expect(out.results.filter((r) => !r.ok)).toEqual([])
  return out
}

describe('parameter ops on a variant', () => {
  it('set each change with the variant’s commands, and resolve the draft', () => {
    const { envelope, variant, results } = ok(
      ops(
        set(0, { value: { name: 'iron-plate' } }),
        set(1, { number: 2 }),
        set(1, { name: 'Limit' }),
        set(2, { variable: 'wagon' }),
        set(3, { formula: 'wagon*3' }),
        set(4, { relation: { kind: 'ingredient-of', of: 'iron-plate' } })
      )
    )
    expect(variant.values.map((v) => v.value)).toEqual([{ name: 'iron-plate' }, 2])
    expect(variant.names).toMatchObject([{ name: 'Limit', key: { index: 1 } }])
    expect(variant.variables).toMatchObject([{ variable: 'wagon' }])
    // Stored in the base's names, so they follow later renames.
    expect(variant.formulas).toMatchObject([{ formula: 'w*3' }])
    expect(variant.relations).toMatchObject([
      { relation: { kind: 'ingredient-of', of: 'parameter-0' } }
    ])
    expect(entitiesIn(envelope)[0]).toMatchObject({
      station: '[item=iron-plate] Load',
      manual_trains_limit: 2
    })
    expect(entriesIn(envelope)[3]).toMatchObject({ formula: 'wagon*3' })
    expect(results[2]).toMatchObject({ parameter: 'Train limit', parameter_index: 1, used_by: [4] })
  })

  it('clear each field again, back to an empty definition', () => {
    const { variant } = ok(
      ops(
        set(1, { number: 2 }),
        set(1, { name: 'Limit' }),
        set(2, { variable: 'wagon' }),
        set(3, { formula: 'w*3' }),
        set(4, { relation: { kind: 'product-of', of: 'parameter-0' } }),
        clear(1, 'value'),
        clear(1, 'name'),
        clear(2, 'variable'),
        clear(3, 'formula'),
        clear(4, 'relation')
      )
    )
    expect(variant).toEqual(emptyVariant(BASE_ID))
  })

  it('go back to following the base when given its own text', () => {
    const { variant } = ok(ops(set(1, { name: 'Limit' }), set(1, { name: 'Train limit' })))
    expect(variant).toEqual(emptyVariant(BASE_ID))
  })

  it('refuse asked, add, remove and move, the wrong kind, an empty text and nothing to clear', () => {
    const { variant, results } = run(
      ops(
        set(1, { asked: false }),
        { op: 'add_parameter', target: 5 },
        { op: 'remove_parameter', index: 0 },
        { op: 'move_parameter', index: 0, to: 1 },
        set(0, { number: 4 }),
        set(1, { value: { name: 'coal' } }),
        set(1, { name: '' }),
        clear(1, 'value'),
        set(9, { number: 1 })
      )
    )
    const errors = results.map((r) => r.error)
    for (const error of errors.slice(0, 4)) expect(error).toMatch(/^A variant cannot add, remove/)
    expect(errors.slice(4)).toEqual([
      expect.stringContaining('Item is an id parameter'),
      expect.stringContaining('Train limit is a number parameter'),
      expect.stringContaining('clear_parameter'),
      'Train limit has the base’s value already.',
      expect.stringContaining('No parameter 9')
    ])
    expect(variant).toEqual(emptyVariant(BASE_ID))
  })

  it('refuse a clear that an orphan would take over', () => {
    const key = { index: 1, count: 3, number: '3' }
    const { results } = run(ops(clear(1, 'value')), {
      ...emptyVariant(BASE_ID),
      values: [
        { type: 'number', key: { ...key, name: 'Train limit' }, value: 2 },
        { type: 'number', key: { ...key, name: 'Old limit' }, value: 9 }
      ]
    })
    expect(results[0]?.error).toContain('“Old limit”')
  })

  it('report the warnings an op brought', () => {
    const { results } = ok(ops(set(3, { formula: 'nothing*2' })))
    expect(results[0]?.warnings?.join()).toContain('nothing')
  })

  it('clear_parameter is refused on an ordinary blueprint', () => {
    const { results } = runOps(base, ops(clear(1, 'value')), { ...ctx, base: undefined } as never)
    expect(results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining('Only a variant')
    })
  })
})

describe('entity ops on a variant', () => {
  it('store settings of the variant’s own through the existing ops, and clear them', () => {
    const list = ops(
      { op: 'set_property', entities: [4], key: 'station', value: 'North' },
      { op: 'set_quality', entities: [11, 12], quality: 'rare' }
    )
    const { envelope, variant, results } = ok(list)
    expect(variant.entities).toMatchObject([
      { key: { name: 'train-stop' }, settings: [{ path: ['station'], value: 'North' }] },
      { settings: [{ path: ['quality'], value: 'rare' }] },
      { settings: [{ path: ['quality'], value: 'rare' }] }
    ])
    expect(entitiesIn(envelope)[0]).toMatchObject({ station: 'North', manual_trains_limit: 3 })
    expect(opEntities(list[1]!, results[1])).toEqual([11, 12])

    const cleared = ok(ops({ op: 'clear_variant_entity', entities: [4, 11, 12] }), variant)
    expect(cleared.variant).toEqual(emptyVariant(BASE_ID))
    const again = run(ops({ op: 'clear_variant_entity', entities: [4] }))
    expect(again.results[0]?.error).toContain('no settings of its own')
  })

  it('refuse layout ops, and a property that is no setting', () => {
    const { envelope, variant, results } = run(
      ops(
        { op: 'move', entities: [4], dx: 1, dy: 0 },
        { op: 'place', name: 'steel-chest', position: { x: 0.5, y: 9.5 } },
        { op: 'set_tiles', cells: [{ x: 0, y: 0 }], name: 'concrete' },
        { op: 'rotate_instance', id: 'i', turn: 'cw' },
        { op: 'set_property', entities: [4], key: 'direction', value: 4 }
      )
    )
    expect(results.map((r) => r.error)).toEqual(Array(5).fill(VARIANT_READ_ONLY))
    expect(variant).toEqual(emptyVariant(BASE_ID))
    expect(envelope).toEqual(base)
  })

  it('delete excludes, and include brings back by the number in the base', () => {
    const excluded = ok(ops({ op: 'delete', entities: [7, 11] }))
    expect(excluded.results[0]).toMatchObject({ ok: true, excluded: [7, 11] })
    expect(entitiesIn(excluded.envelope).map((e) => e['entity_number'])).toEqual([1, 2, 3])

    const list = ops({ op: 'include_entities', entities: [11] })
    const back = ok(list, excluded.variant)
    expect(back.variant.excluded).toHaveLength(1)
    expect(opEntities(list[0]!, back.results[0])).toEqual([2])

    const refused = run(ops({ op: 'include_entities', entities: [4, 99] }), excluded.variant)
    expect(refused.results[0]?.error).toContain('The base has no entity 99')
    const not = run(ops({ op: 'include_entities', entities: [4] }), excluded.variant)
    expect(not.results[0]?.error).toContain('is not excluded')
  })

  it('take all numbers of one call from before it', () => {
    const list = ops(
      { op: 'delete', entities: [4, 7] },
      { op: 'set_property', entities: [12], key: 'bar', value: 1 },
      { op: 'set_property', entities: [4], key: 'station', value: 'X' },
      { op: 'delete', entities: [4] },
      { op: 'delete', entities: [99] }
    )
    const { envelope, results } = run(list)
    expect(entitiesIn(envelope).map((e) => e['bar'])).toEqual([5, 1, 7])
    // Highlighted where the draft has it now.
    expect(opEntities(list[1]!, results[1])).toEqual([2])
    expect(results.slice(2).map((r) => r.error)).toEqual([
      'Entity 4 is excluded from this variant.',
      NOTHING_TO_EXCLUDE,
      expect.stringContaining('No entity with entity_number 99')
    ])
  })

  it('keep the entities they were pinned to when another exclusion comes first', () => {
    const list = ops({ op: 'set_property', entities: [12], key: 'bar', value: 1 })
    const pins = pinVariantOps(base, emptyVariant(BASE_ID), list)
    const { variant } = ok(ops({ op: 'delete', entities: [4] }))
    const { envelope } = resolveEnvelope(base, variant)!
    const pinned = { ...ctx, pinned: (op: AgentOp) => pins.get(op) }
    const out = runOps(envelope, list, pinned, { variant })
    expect(entitiesIn(out.envelope).map((e) => e['bar'])).toEqual([undefined, 5, 1, 7])
  })
})

describe('set_variant_meta', () => {
  const meta = (field: string, value: unknown): unknown => ({
    op: 'set_variant_meta',
    field,
    value
  })
  const icons = [{ index: 1, signal: { name: 'iron-plate' } }]

  it('sets label, description and icons, and null follows the base again', () => {
    const { envelope, variant } = ok(
      ops(meta('label', 'Iron'), meta('description', 'For iron'), meta('icons', icons))
    )
    expect(variant).toMatchObject({ label: 'Iron', description: 'For iron', icons })
    expect(blueprintIn(envelope)).toMatchObject({ label: 'Iron', icons })
    const back = ok(
      ops(meta('label', null), meta('description', null), meta('icons', null)),
      variant
    )
    expect(back.variant).toEqual(emptyVariant(BASE_ID))
    expect(ok(ops(meta('icons', []))).variant.icons).toBeNull()
  })

  it('refuses a value of the wrong kind, a definition too large, and an ordinary blueprint', () => {
    const { results } = run(
      ops(meta('label', icons), meta('icons', 'iron'), meta('icons', [...icons, ...icons]))
    )
    expect(results.every((r) => !r.ok)).toBe(true)
    const large = run(ops(meta('description', 'é'.repeat(40_000))))
    expect(large.results[0]?.error).toContain('64 KB')
    const plain = runOps(base, ops(meta('label', 'X')), { db: null, lookup: ctx.lookup })
    expect(plain.results[0]?.error).toBe('This document is not a variant.')
  })
})

describe('accepting ops on a variant', () => {
  it('changes only the definition, as one undo step', () => {
    const links = { variant: emptyVariant(BASE_ID) }
    const list = ops(
      { op: 'delete', entities: [4] },
      { op: 'set_property', entities: [12], key: 'bar', value: 1 },
      set(2, { number: 1000 })
    )
    const args = { ...ctx, ops: list, label: 'Agent: 3 edits' }
    const result = execute(base, emptyHistory(), applyAgentOps, args, { links })
    if (!result.ok) throw new Error(result.message)
    expect(result.envelope).toBe(base)
    expect(result.links.variant).toEqual(run(list).variant)
    expect(result.history.undo).toHaveLength(1)
    expect(undo(result.envelope, result.history, result.links)?.links).toEqual(links)
  })

  it('is refused without the base', () => {
    const args = { db: null, lookup: ctx.lookup, ops: ops(set(1, { number: 2 })), label: '' }
    const links = { variant: emptyVariant(BASE_ID) }
    expect(execute(base, emptyHistory(), applyAgentOps, args, { links })).toEqual({
      ok: false,
      message: VARIANT_READ_ONLY
    })
  })
})

describe('describeOp on a variant', () => {
  it('names what each op does', () => {
    const texts = ops(
      set(1, { number: 2 }),
      clear(1, 'value'),
      clear(1, 'name'),
      { op: 'delete', entities: [4, 7] },
      { op: 'include_entities', entities: [4] },
      { op: 'clear_variant_entity', entities: [4] },
      { op: 'set_variant_meta', field: 'label', value: 'X' },
      { op: 'set_variant_meta', field: 'icons', value: null }
    ).map((op) => describeOp(op, { variant: true }, { parameter: 'Train limit' }))
    expect(texts).toEqual([
      'Set Train limit',
      'Inherit Train limit',
      'Inherit the name of Train limit',
      'Exclude 2 entities',
      'Include entity 4 of the base',
      'Inherit the settings of entity 4',
      'Set label',
      'Inherit icons'
    ])
  })
})
