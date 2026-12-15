import { describe, expect, it } from 'vitest'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import { fallbackPrototypeLookup } from '../prototypes'
import { materialise } from '../subbp'
import { parameterWarnings, parametersOf } from '../variants'
import {
  addableParameters,
  addParameter,
  emptyHistory,
  execute,
  moveParameter,
  placeInstance,
  removeParameter,
  setParameter,
  undo,
  type DocumentLinks,
  type ParameterChange,
  type StateCommand
} from '.'

/** Editing a blueprint's own parameters (docs/spec/05-editing.md § Parameters). */

/** A station: an item, its recipe's plate, a limit of 3, and stack → wagon. */
function station(): JsonObject {
  return {
    icons: [{ signal: { name: 'parameter-0' }, index: 1 }],
    entities: [
      {
        entity_number: 1,
        name: 'train-stop',
        position: { x: 1, y: 1 },
        station: '[item=parameter-0] Load',
        manual_trains_limit: 3
      },
      {
        entity_number: 2,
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
      { type: 'id', id: 'parameter-1', 'ingredient-of': 'parameter-0' },
      { type: 'number', number: '3', name: 'Max Trains' },
      { type: 'number', number: '50', name: 'Stack', variable: 'stack' },
      { type: 'number', number: '2000', formula: 'stack*40', dependent: true }
    ],
    version: 562954250027018
  }
}

interface Doc {
  blueprint: JsonObject
  links: DocumentLinks
}

function attempt<A>(
  command: StateCommand<A>,
  args: A,
  { blueprint, links }: Doc = { blueprint: station(), links: {} }
): ReturnType<typeof execute> {
  return execute({ blueprint } as BlueprintEnvelope, emptyHistory(), command, args, { links })
}

function run<A>(
  command: StateCommand<A>,
  args: A,
  doc?: Doc
): Doc & { warnings: string[]; label: string | undefined } {
  const result = attempt(command, args, doc)
  if (!result.ok) throw new Error(result.message)
  const { blueprint } = result.envelope as { blueprint: JsonObject }
  // Every edit undoes to exactly what it was.
  if (result.changed)
    expect(JSON.stringify(undo(result.envelope, result.history, result.links)!.envelope)).toBe(
      JSON.stringify({ blueprint: doc?.blueprint ?? station() })
    )
  const label = result.history.undo.at(-1)?.label
  return { blueprint, links: result.links, warnings: result.warnings, label }
}
const set = (index: number, change: ParameterChange, doc?: Doc): ReturnType<typeof run> =>
  run(setParameter, { index, change, title: 'X' }, doc)
const entries = (doc: Doc): JsonObject[] => doc.blueprint['parameters'] as JsonObject[]
const entity = (doc: Doc, i: number): JsonObject => (doc.blueprint['entities'] as JsonObject[])[i]!
const condition = (doc: Doc): JsonObject =>
  (entity(doc, 1)['control_behavior'] as { circuit_condition: JsonObject }).circuit_condition

describe('setParameter', () => {
  it('fills an item in everywhere, and the game no longer asks for it', () => {
    const doc = set(0, { value: { name: 'iron-plate' } })
    expect(entity(doc, 0)['station']).toBe('[item=iron-plate] Load')
    expect(doc.blueprint['icons']).toEqual([{ signal: { name: 'iron-plate' }, index: 1 }])
    expect(entries(doc)[0]).toEqual({
      type: 'id',
      name: 'Item',
      id: 'iron-plate',
      parameter: false
    })
    expect(entries(doc)[1]!['ingredient-of']).toBe('iron-plate')
    expect(doc.warnings).toEqual([
      'parameter-1 is an ingredient of Item, which is filled in. Check in game that the game still asks for it.'
    ])
    expect(doc.label).toBe('Set X')
    // Asked again: a free placeholder, not one in use.
    const again = set(0, { asked: true }, doc)
    expect(entity(again, 0)['station']).toBe('[item=parameter-0] Load')
    expect(again.blueprint).toEqual(station())
  })

  it('renames a placeholder, and what reads it follows', () => {
    const doc = set(0, { value: { name: 'parameter-5' } })
    expect(entity(doc, 0)['station']).toBe('[item=parameter-5] Load')
    expect(entries(doc)[0]).toEqual({ type: 'id', name: 'Item', id: 'parameter-5' })
    expect(entries(doc)[1]!['ingredient-of']).toBe('parameter-5')
  })

  it('changes a number in every setting that holds it', () => {
    const doc = set(2, { number: 8 })
    expect(entity(doc, 0)['manual_trains_limit']).toBe(8)
    expect(entries(doc)[2]).toEqual({ type: 'number', number: '8', name: 'Max Trains' })
    // The other entity was not touched.
    const before = station()
    const result = attempt(
      setParameter,
      { index: 2, change: { number: 8 }, title: 'X' },
      { blueprint: before, links: {} }
    )
    expect(
      result.ok &&
        entity(
          {
            blueprint: (result.envelope as never as { blueprint: JsonObject }).blueprint,
            links: {}
          },
          1
        )
    ).toBe((before['entities'] as JsonObject[])[1])
  })

  it('sets a number that is no whole number without touching the settings', () => {
    const blueprint = station()
    ;(blueprint['parameters'] as JsonObject[])[2]!['number'] = ''
    const doc = set(2, { number: 8 }, { blueprint, links: {} })
    expect(entries(doc)[2]!['number']).toBe('8')
    expect(entity(doc, 0)['manual_trains_limit']).toBe(3)
  })

  it('says whether the game asks for a number, where the game writes it', () => {
    const doc = set(2, { asked: false })
    expect(JSON.stringify(entries(doc)[2])).toBe(
      '{"type":"number","not-parametrised":true,"number":"3","name":"Max Trains"}'
    )
    expect(set(2, { asked: true }, doc).blueprint).toEqual(station())
    expect(() => set(0, { asked: false })).toThrow('Pick an item')
  })

  it('names, renames and unnames an entry', () => {
    const doc = set(1, { name: ' Plate ' })
    expect(JSON.stringify(entries(doc)[1])).toBe(
      '{"type":"id","name":"Plate","id":"parameter-1","ingredient-of":"parameter-0"}'
    )
    expect(doc.label).toBe('Rename X')
    expect(set(1, { name: '' }, doc).blueprint).toEqual(station())
    expect(() => set(1, { name: 'x'.repeat(501) })).toThrow('too long')
  })

  it('renames a variable with the formulas that read it', () => {
    const doc = set(3, { variable: 'ore' })
    expect(entries(doc)[3]!['variable']).toBe('ore')
    expect(entries(doc)[4]!['formula']).toBe('ore*40')
    expect(() => set(3, { variable: 'p0_s' })).toThrow('not a game variable')
    expect(() => set(0, { variable: 'x' })).toThrow('another type')
    const none = set(3, { variable: '' })
    expect(entries(none)[3]).not.toHaveProperty('variable')
    expect(parameterWarnings(none.blueprint)).toEqual([
      "The formula of Parameter 5 reads stack, which is no parameter's variable."
    ])
  })

  it('makes a plain number dependent with a formula, and plain again without', () => {
    const doc = set(2, { formula: 'stack/10' })
    expect(entries(doc)[2]).toEqual({
      type: 'number',
      number: '3',
      name: 'Max Trains',
      formula: 'stack/10',
      dependent: true
    })
    expect(set(2, { formula: ' ' }, doc).blueprint).toEqual(station())
  })

  it('changes what an id parameter depends on', () => {
    const doc = set(1, { relation: { kind: 'fluid-product-of', of: 'parameter-0' } })
    expect(entries(doc)[1]).toEqual({
      type: 'id',
      id: 'parameter-1',
      'fluid-product-of': 'parameter-0'
    })
    expect(entries(set(1, { relation: null }))[1]).toEqual({ type: 'id', id: 'parameter-1' })
    expect(() => set(1, { relation: { kind: 'product-of', of: 'parameter-1' } })).toThrow('itself')
  })

  it('refuses an entry that is gone, and adds no step when nothing changes', () => {
    expect(() => set(9, { name: 'x' })).toThrow('no longer exists')
    const same = attempt(setParameter, { index: 2, change: { number: 3 }, title: 'X' })
    expect(same).toMatchObject({ ok: true, changed: false })
  })
})

describe('addParameter, removeParameter and moveParameter', () => {
  const addable = (doc: Doc, name: string): number =>
    addableParameters(doc.blueprint).find((p) => (p.id ?? p.number) === name)!.index

  it('makes a signal a placeholder wherever it is used', () => {
    const start = { blueprint: station(), links: {} }
    expect(addableParameters(start.blueprint).map((p) => p.id ?? p.number)).toEqual(['signal-P'])
    const doc = run(addParameter, { index: addable(start, 'signal-P'), title: 'signal-P' }, start)
    expect(entries(doc)[5]).toEqual({ type: 'id', id: 'parameter-2' })
    expect(condition(doc)['first_signal']).toEqual({ type: 'virtual', name: 'parameter-2' })
    expect(doc.label).toBe('Add parameter signal-P')
    expect(attempt(addParameter, { index: 0, title: 'x' })).toMatchObject({ ok: false })
  })

  it('makes an amount a parameter, also as the first one', () => {
    const blueprint = station()
    delete blueprint['parameters']
    const start = { blueprint, links: {} }
    const doc = run(addParameter, { index: addable(start, '50'), title: 'Amount 50' }, start)
    expect(entries(doc)).toEqual([{ type: 'number', number: '50' }])
    expect(Object.keys(doc.blueprint)).toEqual([
      'icons',
      'entities',
      'parameters',
      'item',
      'version'
    ])
    const gone = run(removeParameter, { index: 0, title: 'x' }, doc)
    expect(gone.blueprint).not.toHaveProperty('parameters')
  })

  it('refuses an eleventh placeholder', () => {
    const blueprint = station()
    blueprint['parameters'] = Array.from({ length: 10 }, (_, i) => ({
      type: 'id',
      id: `parameter-${i}`
    }))
    const start = { blueprint, links: {} }
    expect(
      attempt(addParameter, { index: addable(start, 'signal-P'), title: 'x' }, start)
    ).toMatchObject({ ok: false, message: expect.stringContaining('ten placeholders') as string })
  })

  it('removes an entry, and says that its placeholder is still used', () => {
    const doc = run(removeParameter, { index: 0, title: 'Item' })
    expect(parametersOf(doc.blueprint).map((p) => p.name ?? p.id ?? p.number)).toEqual([
      'parameter-1',
      'Max Trains',
      'Stack',
      '2000'
    ])
    expect(parameterWarnings(doc.blueprint)).toEqual([
      'parameter-1 is set to ingredient of parameter-0, which is no parameter above it, so the game cannot work it out.',
      'parameter-0 is still in the settings, but is no parameter, so the game may not ask for it.'
    ])
  })

  it('moves an entry, and says when a formula then reads one below it', () => {
    expect(parameterWarnings(station())).toEqual([])
    const doc = run(moveParameter, { index: 4, to: 3, title: 'Wagon' })
    expect(entries(doc).map((e) => e['number'])).toEqual([undefined, undefined, '3', '2000', '50'])
    expect(parameterWarnings(doc.blueprint)).toEqual([
      'The formula of Parameter 4 reads stack, which is not above it. Move Stack up.'
    ])
    expect(attempt(moveParameter, { index: 4, to: 5, title: 'x' })).toMatchObject({ ok: false })
  })
})

describe('parameters of a blueprint with sub-blueprints', () => {
  /** A parent with a limit of 3 of its own (named Limit) and one station. */
  function parent(): Doc {
    const own = station()
    own['parameters'] = [{ type: 'number', number: '3', name: 'Limit', variable: 'own' }]
    ;(own['entities'] as JsonObject[])[0]!['station'] = 'Own'
    return run(
      placeInstance as StateCommand<never>,
      {
        id: 'i',
        source: 'src',
        title: 'Station',
        materialised: materialise({ title: 'Station', blueprint: station() }),
        placement: { turns: 0, mirror: false, offset: { x: 20, y: 0 } },
        lookup: fallbackPrototypeLookup
      } as never,
      { blueprint: own, links: {} }
    )
  }
  const at = (doc: Doc, name: string): number => entries(doc).findIndex((e) => e['name'] === name)

  it('refuses to change, remove or fill in what the sub-blueprint brought', () => {
    const doc = parent()
    const message = expect.stringContaining('comes from sub-blueprint Station') as string
    for (const [name, change] of [
      ['Stack', { name: 'Mine' }],
      ['Stack', { variable: 'mine' }]
    ] as const)
      expect(
        attempt(setParameter, { index: at(doc, name), change, title: name }, doc)
      ).toMatchObject({ ok: false, message })
    expect(attempt(removeParameter, { index: at(doc, 'Item'), title: 'Item' }, doc)).toMatchObject({
      ok: false,
      message
    })
    expect(
      attempt(
        setParameter,
        { index: at(doc, 'Item'), change: { value: { name: 'coal' } }, title: 'Item' },
        doc
      ).ok
    ).toBe(false)
  })

  it('changes the parent’s own settings and leaves the sub-blueprint’s, saying so', () => {
    const doc = parent()
    const added = run(
      addParameter,
      {
        index: addableParameters(doc.blueprint).find((p) => p.id === 'signal-P')!.index,
        title: 'signal-P'
      },
      doc
    )
    expect(condition(added)['first_signal']).toMatchObject({ name: 'parameter-2' })
    expect(JSON.stringify(entity(added, 3))).toContain('signal-P')
    expect(added.warnings).toEqual([
      'Station also uses the old value; the settings of a sub-blueprint stay as they are.'
    ])
  })
})
