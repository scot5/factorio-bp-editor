import { beforeEach, describe, expect, it } from 'vitest'
import { ROOT_PATH } from '@core/model'
import type { Breakpoint, SignalAt } from '@core/sim'
import { proposeBreakpoints, proposeScenario, useConfigProposals } from './config-proposals'
import { blankScenario, breakpointsOf, scenariosOf, useDebug, watchesOf } from './debug'
import { useProposals } from './proposals'

/** Config proposals (docs/spec/09-circuit-debugger.md § Agent access). */

const doc = 'doc-1'
/** Config proposals are for the document's blueprint, its root. */
const path = ROOT_PATH
const target: SignalAt = {
  signal: { type: 'virtual', name: 'signal-A' },
  at: { entity: { entity: 1 }, side: 'output', wires: 'both' }
}
const bp: Breakpoint = {
  id: 'b',
  enabled: true,
  when: { kind: 'crosses', value: target, direction: 'up', threshold: 3 }
}

beforeEach(() => {
  useConfigProposals.setState({ proposals: {} })
  useProposals.setState({ outcomes: {} })
  useDebug.setState({ scenarios: {}, breakpoints: {}, watches: {} })
})

describe('config proposals', () => {
  it('change nothing until accepted, then add to the config', () => {
    const result = proposeBreakpoints(doc, [bp], [{ id: 'w', target }], 'Watch A')
    expect(result).toEqual(expect.objectContaining({ proposal: { kind: 'breakpoints' } }))
    expect(breakpointsOf(useDebug.getState(), doc, path)).toEqual([])
    expect(useConfigProposals.getState().accept(doc)).toEqual({ ok: true })
    expect(breakpointsOf(useDebug.getState(), doc, path)).toEqual([bp])
    expect(watchesOf(useDebug.getState(), doc, path)).toEqual([{ id: 'w', target, color: 0 }])
    expect(useConfigProposals.getState().proposals[doc]).toBeUndefined()
    expect(useProposals.getState().takeOutcome(doc)).toBe(
      'The user accepted the proposed 1 breakpoints and 1 watches. The proposal is closed.'
    )
  })

  it('add a scenario without changing the active one, and say when one is replaced', () => {
    const own = blankScenario('Own')
    useDebug.getState().setScenarios(doc, path, { list: [own], active: own.id })
    const agent = { ...blankScenario('Agent'), id: 'agent' }
    expect(proposeScenario(doc, agent, 'Try this')).toMatchObject({
      note: 'Adds scenario “Agent” once the user accepts. Nothing changes until then.'
    })
    const again = proposeScenario(doc, { ...agent, name: 'Agent 2' }, 'Better')
    expect(again).toMatchObject({ replaced: 'The earlier config proposal was replaced.' })
    useConfigProposals.getState().accept(doc)
    const config = scenariosOf(useDebug.getState(), doc, path)
    expect(config.list.map((s) => s.name)).toEqual(['Own', 'Agent 2'])
    expect(config.active).toBe(own.id)
  })

  it('note a rejection for the next prompt', () => {
    proposeScenario(doc, blankScenario('X'), 'x')
    useConfigProposals.getState().reject(doc)
    expect(useConfigProposals.getState().proposals[doc]).toBeUndefined()
    expect(useProposals.getState().takeOutcome(doc)).toBe(
      'The user rejected the proposed scenario “X”. Nothing was added.'
    )
  })
})
