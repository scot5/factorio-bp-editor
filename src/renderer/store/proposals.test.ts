import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_OP } from '@core/agent'
import { encode, type JsonObject } from '@core/codec'
import { VARIANT_READ_ONLY } from '@core/edit'
import { fallbackPrototypeLookup } from '@core/prototypes'
import { emptyVariant } from '@core/variants'
import { useDocuments } from './documents'
import { draftOf, proposalHost, useProposals } from './proposals'

// Vitest has no Web Worker; the tool result's warnings are not tested here.
vi.mock('../analysis/analyse', () => ({
  analyseBlueprint: () => Promise.resolve({ validation: { warnings: [] } })
}))

/** Accepting parameter ops (docs/spec/07-agent-acp.md § Write tools). */

const blueprint = (): JsonObject => ({
  item: 'blueprint',
  entities: [
    { entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 }, manual_trains_limit: 3 }
  ],
  parameters: [
    { type: 'number', number: '2000', name: 'Wagon' },
    { type: 'number', number: '3', name: 'Train limit' }
  ],
  version: 562954250027018
})
const store = (): ReturnType<typeof useDocuments.getState> => useDocuments.getState()
const active = (): ReturnType<typeof store>['documents'][number] =>
  store().documents.find((d) => d.id === store().activeId)!

beforeEach(() => {
  for (const d of store().documents) store().closeDocument(d.id)
  useProposals.setState({ proposals: {}, outcomes: {} })
})

describe('accepting parameter ops', () => {
  it('Accept selected changes the entry the op was proposed on, as one undo step', () => {
    store().openEnvelope({ blueprint: blueprint() })
    const before = JSON.stringify(active().envelope)
    const id = active().id
    const proposal = {
      id: 1,
      kind: 'edits' as const,
      ops: AGENT_OP.array().parse([
        { op: 'remove_parameter', index: 0 },
        { op: 'set_parameter', index: 0, change: { number: 8 } }
      ]),
      selected: [false, true],
      summary: 'Raise the limit',
      sources: {},
      problems: {}
    }
    useProposals.setState({ proposals: { [id]: proposal } })
    const draft = draftOf(active(), proposal, null, fallbackPrototypeLookup)
    expect(draft?.results.map((r) => r.parameter)).toEqual(['Wagon', 'Train limit'])

    expect(useProposals.getState().accept(id, true)).toMatchObject({ ok: true })
    expect(active().envelope).toMatchObject({
      blueprint: {
        entities: [{ manual_trains_limit: 8 }],
        parameters: [{ number: '2000' }, { number: '8', name: 'Train limit' }]
      }
    })
    expect(active().history.undo).toHaveLength(1)
    store().undo()
    expect(JSON.stringify(active().envelope)).toBe(before)
  })
})

describe('a proposal on a variant', () => {
  const BASE = '00000000-0000-4000-8000-000000000001'
  const chest = (n: number): JsonObject => ({
    entity_number: n,
    name: 'steel-chest',
    position: { x: n + 0.5, y: 5.5 },
    bar: n
  })
  const open = (): string => {
    const base = { ...blueprint(), entities: [1, 2, 3, 4].map(chest) }
    const string = encode({ blueprint: base })
    store().openVariant('entry', 'Iron', emptyVariant(BASE), { id: BASE, title: 'B', string }, null)
    return active().id
  }
  const bars = (): unknown[] =>
    (
      active().envelope as unknown as { blueprint: { entities: JsonObject[] } }
    ).blueprint.entities.map((e) => e['bar'])
  const setBar = (n: number): unknown => ({
    op: 'set_property',
    entities: [n],
    key: 'bar',
    value: 40
  })

  it('keeps each op on the entity it was proposed on, over calls and a partial Accept', async () => {
    const id = open()
    const host = proposalHost(id)
    await host.edits(AGENT_OP.array().parse([{ op: 'delete', entities: [1] }, setBar(3)]), 'First')
    // The draft now numbers chests 2, 3 and 4 as 1, 2 and 3: a second call uses those.
    await host.edits(AGENT_OP.array().parse([setBar(3)]), 'Second')
    expect(bars()).toEqual([1, 2, 3, 4])

    useProposals.getState().toggle(id, 0)
    expect(useProposals.getState().accept(id, true)).toMatchObject({ ok: true })
    expect(bars()).toEqual([1, 2, 40, 40])
    expect(active().history.undo).toHaveLength(1)
    store().undo()
    expect(bars()).toEqual([1, 2, 3, 4])
    expect(active().links.variant).toEqual(emptyVariant(BASE))
  })

  it('refuses a whole replacement blueprint', async () => {
    const id = open()
    await expect(proposalHost(id).importBlueprint(blueprint(), 'New')).rejects.toThrow(
      VARIANT_READ_ONLY
    )
    expect(useProposals.getState().proposals[id]).toBeUndefined()
  })
})
