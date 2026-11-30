import { describe, expect, it } from 'vitest'
import { layoutBlueprint } from '../../model'
import { compile } from '../graph'
import { initialState, run } from '../session'
import { testLookup } from '../test-circuits'
import { benchBlueprint, UNIT_SIZE } from './fixtures'

describe('benchBlueprint', () => {
  it('builds about the asked number of simulated entities, the same for the same seed', () => {
    const bp = benchBlueprint(2000, 7)
    expect(bp).toEqual(benchBlueprint(2000, 7))
    expect(bp).not.toEqual(benchBlueprint(2000, 8))
    const graph = compile(layoutBlueprint(bp, testLookup), testLookup)
    expect(graph.models).toHaveLength(Math.round(2000 / UNIT_SIZE) * UNIT_SIZE)
    expect(graph.notSimulated).toEqual([])
  })

  it('keeps most networks busy', () => {
    const graph = compile(layoutBlueprint(benchBlueprint(90), testLookup), testLookup)
    const s = run(initialState(graph), graph, 50)
    expect(s.changed.length).toBeGreaterThan(graph.networks.length / 3)
  })
})

describe('benchBlueprint quiet units', () => {
  it('settles units whose clock does not run', () => {
    const graph = compile(layoutBlueprint(benchBlueprint(90, 1, 0), testLookup), testLookup)
    const s = run(initialState(graph), graph, 20)
    expect(s.changed).toEqual([])
  })
})
