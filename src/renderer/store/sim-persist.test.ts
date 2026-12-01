import { describe, expect, it } from 'vitest'
import { parseScenario, type Breakpoint, type Scenario } from '@core/sim'
import { changedDocs, configsOf, importedInto } from './sim-persist'

const scenario = (id: string): Scenario => {
  const parsed = parseScenario({ version: 1, id, name: id, seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}
const bp: Breakpoint = {
  id: 'b',
  enabled: true,
  when: { kind: 'train', event: 'arrives' }
}

describe('debug config persistence', () => {
  it('gathers a document’s configs by book path, and no other document’s', () => {
    const state = {
      scenarios: {
        'doc-1:': { list: [scenario('a')], active: 'a' },
        'doc-1:0/2': { list: [scenario('b')], active: null },
        'doc-2:': { list: [scenario('c')], active: 'c' }
      },
      breakpoints: { 'doc-1:0/2': [bp] },
      watches: {}
    }
    expect(configsOf(state, 'doc-1')).toEqual({
      '': { scenarios: [scenario('a')], active: 'a', breakpoints: [], watches: [] },
      '0/2': { scenarios: [scenario('b')], active: null, breakpoints: [bp], watches: [] }
    })
  })

  it('finds the documents whose configs changed', () => {
    const before = { scenarios: {}, breakpoints: { 'doc-1:': [bp] }, watches: {} }
    expect(changedDocs(before, before)).toEqual(new Set())
    const now = { ...before, scenarios: { 'doc-2:1': { list: [], active: null } } }
    expect(changedDocs(now, before)).toEqual(new Set(['doc-2']))
    expect(changedDocs({ ...before, breakpoints: {} }, before)).toEqual(new Set(['doc-1']))
  })

  it('gives an imported scenario a new id when its id is taken', () => {
    const a = scenario('a')
    expect(importedInto([], a)).toBe(a)
    const copy = importedInto([a], a)
    expect(copy.id).not.toBe('a')
    expect({ ...copy, id: 'a' }).toEqual(a)
  })
})
