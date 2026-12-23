import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { emptyHistory, execute, undo, VARIANT_READ_ONLY, type DocumentLinks } from '../edit'
import { fallbackPrototypeLookup } from '../prototypes'
import { materialise } from '../subbp'
import { emptyVariant, type BaseParameter } from '../variants'
import {
  AGENT_OP,
  applyAgentOps,
  describeOp,
  opEntities,
  runOps,
  type AgentOp,
  type OpContext
} from './ops'
import type { ParameterEntryOp } from './parameter-ops'

/** Agent ops on a blueprint's parameters (docs/spec/07-agent-acp.md § Write tools). */

const ctx: OpContext = { db: null, lookup: fallbackPrototypeLookup }

/** A stop asking for an item with a limit of 3, and a combinator that compares with 50. */
function station(): JsonObject {
  return {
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
        control_behavior: {
          circuit_condition: {
            first_signal: { type: 'virtual', name: 'signal-P' },
            constant: 50
          }
        }
      }
    ],
    item: 'blueprint',
    parameters: [
      { type: 'id', name: 'Item', id: 'parameter-0' },
      { type: 'number', number: '3', name: 'Train limit' },
      { type: 'number', number: '2000', name: 'Wagon' }
    ],
    version: 562954250027018
  }
}

const envelope = (): BlueprintEnvelope => ({ blueprint: station() })
const blueprintIn = (env: BlueprintEnvelope): JsonObject =>
  (env as unknown as { blueprint: JsonObject }).blueprint
const entries = (env: BlueprintEnvelope): JsonObject[] =>
  blueprintIn(env)['parameters'] as JsonObject[]
const entity = (env: BlueprintEnvelope, i: number): JsonObject =>
  (blueprintIn(env)['entities'] as JsonObject[])[i]!
const ops = (...list: unknown[]): AgentOp[] => AGENT_OP.array().parse(list)
const set = (index: number, change: unknown): unknown => ({ op: 'set_parameter', index, change })

/** Remembers what each op was proposed on, as the proposal store does. */
function remembering(): OpContext {
  const kept = new Map<ParameterEntryOp, BaseParameter>()
  return {
    ...ctx,
    proposedOn(op, found) {
      if (!kept.has(op) && found) kept.set(op, found)
      return kept.get(op)
    }
  }
}

describe('AGENT_OP parameter ops', () => {
  it('accepts each change and rejects none or two at once', () => {
    for (const change of [
      { value: { name: 'iron-plate' } },
      { value: { name: 'steam', type: 'fluid' } },
      { number: -4 },
      { asked: false },
      { name: '' },
      { variable: 'limit' },
      { formula: '2*limit' },
      { relation: { kind: 'ingredient-of', of: 'parameter-0' } },
      { relation: null }
    ])
      expect(AGENT_OP.safeParse(set(0, change)).success, JSON.stringify(change)).toBe(true)
    for (const change of [{}, { number: 1.5 }, { number: 1, name: 'x' }, { value: 'iron-plate' }])
      expect(AGENT_OP.safeParse(set(0, change)).success, JSON.stringify(change)).toBe(false)
    expect(AGENT_OP.safeParse(set(-1, { number: 1 })).success).toBe(false)
  })
})

describe('parameter ops in runOps', () => {
  it('set a value and a number wherever they are used', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      ops(set(0, { value: { name: 'iron-plate' } }), set(1, { number: 8 })),
      ctx
    )
    expect(entity(after, 0)).toMatchObject({
      station: '[item=iron-plate] Load',
      manual_trains_limit: 8
    })
    expect(entries(after).slice(0, 2)).toEqual([
      { type: 'id', name: 'Item', id: 'iron-plate', parameter: false },
      { type: 'number', number: '8', name: 'Train limit' }
    ])
    expect(results).toEqual([
      { ok: true, parameter: 'Item', parameter_index: 0, used_by: [4] },
      { ok: true, parameter: 'Train limit', parameter_index: 1, used_by: [4] }
    ])
  })

  it('set the name, variable, formula and Ask in game', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      ops(
        set(1, { variable: 'limit' }),
        set(2, { formula: 'limit*40' }),
        set(1, { name: 'Trains' }),
        set(1, { asked: false })
      ),
      ctx
    )
    expect(results.every((r) => r.ok && !r.warnings)).toBe(true)
    expect(entries(after)[1]).toEqual({
      type: 'number',
      number: '3',
      name: 'Trains',
      variable: 'limit',
      'not-parametrised': true
    })
    expect(entries(after)[2]).toMatchObject({ formula: 'limit*40', dependent: true })
  })

  it('add a signal or an amount by what it is, for later ops to change', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      ops(
        { op: 'add_parameter', target: 'signal-P' },
        { op: 'add_parameter', target: 50 },
        set(4, { name: 'Threshold' }),
        set(3, { relation: { kind: 'ingredient-of', of: 'parameter-0' } })
      ),
      ctx
    )
    expect(results.map((r) => [r.parameter, r.parameter_index, r.used_by])).toEqual([
      ['signal-P', 3, [7]],
      ['Amount 50', 4, [7]],
      ['Parameter 5', 4, [7]],
      ['parameter-1', 3, [7]]
    ])
    expect(entries(after).slice(3)).toEqual([
      { type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' },
      { type: 'number', number: '50', name: 'Threshold' }
    ])
  })

  it('remove and move entries', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      ops({ op: 'move_parameter', index: 2, to: 0 }, { op: 'remove_parameter', index: 2 }),
      ctx
    )
    expect(entries(after).map((e) => e['name'])).toEqual(['Wagon', 'Item'])
    expect(results).toEqual([
      { ok: true, parameter: 'Wagon', parameter_index: 0, used_by: [] },
      { ok: true, parameter: 'Train limit', used_by: [4] }
    ])
  })

  it('refuse what is not there or does not fit, and keep the rest', () => {
    const { envelope: after, results } = runOps(
      envelope(),
      ops(
        set(9, { number: 1 }),
        { op: 'add_parameter', target: 'signal-Q' },
        { op: 'add_parameter', target: 3 },
        set(0, { number: 1 }),
        set(0, { asked: false }),
        set(1, { number: 5 })
      ),
      ctx
    )
    expect(results.map((r) => r.error)).toEqual([
      'No parameter 9, or the list has changed. Call get_parameters.',
      'signal-Q is not in the settings, or is a parameter already. Call get_parameters.',
      '3 is not in the settings, or is a parameter already. Call get_parameters.',
      'That parameter is of another type.',
      expect.stringContaining('Pick an item'),
      undefined
    ])
    expect(results[3]!.parameter).toBe('Item')
    expect(entries(after)[1]!['number']).toBe('5')
  })

  it('warn about the list only while the draft leaves it wrong', () => {
    const formula = set(2, { formula: 'limit*40' })
    const alone = runOps(envelope(), ops(formula), ctx)
    expect(alone.results[0]!.warnings).toEqual([
      "The formula of Wagon reads limit, which is no parameter's variable."
    ])
    const fixed = runOps(envelope(), ops(formula, set(1, { variable: 'limit' })), ctx)
    expect(fixed.results.map((r) => r.warnings)).toEqual([undefined, undefined])
    const removed = runOps(envelope(), ops({ op: 'remove_parameter', index: 0 }), ctx)
    expect(removed.results[0]!.warnings).toEqual([
      'parameter-0 is still in the settings, but is no parameter, so the game may not ask for it.'
    ])
  })

  it('are refused on a variant', () => {
    const links: DocumentLinks = { variant: emptyVariant('00000000-0000-4000-8000-000000000001') }
    const before = envelope()
    const { envelope: after, results } = runOps(
      before,
      ops(
        set(1, { number: 5 }),
        { op: 'add_parameter', target: 50 },
        { op: 'remove_parameter', index: 0 },
        { op: 'move_parameter', index: 0, to: 1 }
      ),
      ctx,
      links
    )
    expect(results.map((r) => r.error)).toEqual(Array(4).fill(VARIANT_READ_ONLY))
    expect(after).toBe(before)
  })

  it('are refused on an entry a sub-blueprint instance holds', () => {
    const source = '00000000-0000-4000-8000-000000000002'
    const index = {
      version: 2 as const,
      folders: [],
      entries: [
        {
          id: source,
          title: 'Station',
          kind: 'blueprint' as const,
          folder: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        }
      ]
    }
    const materialised = materialise({ title: 'Station', blueprint: station() })
    const library = { index, sources: { [source]: { title: 'Station', materialised } } }
    const parent: BlueprintEnvelope = {
      blueprint: { item: 'blueprint', entities: [], version: 562954250027018 }
    }
    const { envelope: after, results } = runOps(
      parent,
      ops(
        { op: 'place_instance', entry: source, x: 0, y: 0 },
        set(1, { name: 'Mine' }),
        { op: 'remove_parameter', index: 1 },
        set(0, { value: { name: 'coal' } })
      ),
      { ...ctx, library }
    )
    expect(results.map((r) => r.ok)).toEqual([true, false, false, false])
    for (const r of results.slice(1, 3))
      expect(r.error).toBe(
        "Train limit comes from sub-blueprint Station. Change it in that sub-blueprint's own parameters, or in its source."
      )
    expect(entries(after)).toEqual(station()['parameters'])
  })
})

describe('parameter ops proposed on an entry', () => {
  it('find it again when an earlier op is left out', () => {
    const context = remembering()
    const [remove, change] = ops({ op: 'remove_parameter', index: 0 }, set(0, { number: 9 })) as [
      AgentOp,
      AgentOp
    ]
    const all = runOps(envelope(), [remove, change], context)
    expect(all.results[1]!.parameter).toBe('Train limit')
    const partial = runOps(envelope(), [change], context)
    expect(partial.results[0]).toMatchObject({ parameter: 'Train limit', parameter_index: 1 })
    expect(entries(partial.envelope)[1]!['number']).toBe('9')
    expect(entries(partial.envelope)[0]).toEqual(entries(envelope())[0])
  })

  it('still fit when a rename or value before them is left out', () => {
    const context = remembering()
    const list = ops(set(1, { name: 'Trains' }), set(1, { number: 9 }), set(1, { asked: false }))
    runOps(envelope(), list, context)
    const { envelope: after, results } = runOps(envelope(), [list[2]!], context)
    expect(results[0]).toMatchObject({ ok: false })
    const renamed = runOps(envelope(), [list[1]!], context)
    expect(renamed.results[0]).toMatchObject({ ok: true, parameter: 'Train limit' })
    expect(entries(after)).toEqual(station()['parameters'])
  })

  it('are refused when their entry is gone, never applied to another', () => {
    const context = remembering()
    const list = ops({ op: 'add_parameter', target: 50 }, set(3, { name: 'Threshold' }))
    expect(runOps(envelope(), list, context).results[1]!.ok).toBe(true)
    expect(runOps(envelope(), [list[1]!], context).results[0]).toEqual({
      ok: false,
      error: 'No parameter 3, or the list has changed. Call get_parameters.'
    })
    // The user removed the first entry meanwhile.
    const change = ops(set(0, { name: 'Ore' }))
    runOps(envelope(), change, context)
    const edited = envelope()
    entries(edited).shift()
    expect(runOps(edited, change, context).results[0]!.ok).toBe(false)
  })
})

describe('applyAgentOps with parameter ops', () => {
  it('is one undo step, mixed with other ops', () => {
    const before = envelope()
    const result = execute(before, emptyHistory(), applyAgentOps, {
      ...ctx,
      label: 'Agent: 3 edits',
      ops: ops(
        set(1, { number: 8 }),
        { op: 'add_parameter', target: 'signal-P' },
        { op: 'move', entities: [7], dx: 2, dy: 0 }
      )
    })
    if (!result.ok) throw new Error(result.message)
    expect(result.history.undo.map((s) => s.label)).toEqual(['Agent: 3 edits'])
    expect(entries(result.envelope)).toHaveLength(4)
    expect(JSON.stringify(undo(result.envelope, result.history)?.envelope)).toBe(
      JSON.stringify(before)
    )
  })
})

describe('describeOp and opEntities for parameter ops', () => {
  it('give the command’s label with the entry’s title', () => {
    const label = (op: unknown, parameter?: string): string =>
      describeOp(ops(op)[0]!, undefined, parameter === undefined ? undefined : { parameter })
    expect(label(set(1, { name: 'x' }), 'Stack')).toBe('Rename Stack')
    expect(label(set(1, { number: 2 }), 'Train limit')).toBe('Set Train limit')
    expect(label(set(1, { formula: '' }), 'Stack')).toBe('Set the formula of Stack')
    expect(label({ op: 'add_parameter', target: 50 }, 'Amount 50')).toBe('Add parameter Amount 50')
    expect(label({ op: 'add_parameter', target: 'signal-P' })).toBe('Add parameter signal-P')
    expect(label({ op: 'remove_parameter', index: 1 }, 'Stack')).toBe('Remove parameter Stack')
    expect(label({ op: 'move_parameter', index: 1, to: 0 })).toBe('Move parameter #1')
  })

  it('highlight the entities that use the entry', () => {
    const list = ops(set(1, { number: 8 }), { op: 'remove_parameter', index: 9 })
    const { results } = runOps(envelope(), list, ctx)
    expect(opEntities(list[0]!, results[0])).toEqual([4])
    expect(opEntities(list[1]!, results[1])).toEqual([])
  })
})
