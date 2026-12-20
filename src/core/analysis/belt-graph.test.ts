import { describe, expect, it } from 'vitest'
import { layoutBlueprint } from '../model'
import { fallbackPrototypeLookup } from '../prototypes'
import { checkBalancer } from './balancer'
import { beltGraph, type BeltGraph, type BeltNode } from './belt-graph'
import { traceBelt } from './belt-trace'
import { blueprintOf } from './test-db'

/** Belt flow, traces and balancer checks (docs/spec/06-analysis.md § 8 Belt checks). */

type Spec = [string, number, number, Record<string, unknown>?][]
const typeOf = (name: string): string | undefined => fallbackPrototypeLookup(name)?.type
const graphOf = (entities: Spec): BeltGraph =>
  beltGraph(layoutBlueprint(blueprintOf(entities as never), fallbackPrototypeLookup), typeOf)
/** entity_number → layout index is number − 1 with blueprintOf. */
const node = (g: BeltGraph, n: number): BeltNode => g.nodes.get(n - 1)!
const N = { direction: 0 }
const E = { direction: 4 }

describe('beltGraph', () => {
  it('links belts in a line, and not head-on', () => {
    const g = graphOf([
      ['transport-belt', 0.5, 2.5, N],
      ['transport-belt', 0.5, 1.5, N],
      ['transport-belt', 0.5, 0.5, { direction: 8 }]
    ])
    expect(node(g, 1).next).toEqual([1])
    expect(node(g, 2).next).toEqual([])
    expect(node(g, 2).blocked).toBe(true)
    expect(node(g, 3).blocked).toBe(true)
  })

  it('tells side-loading from a corner, with the near lane', () => {
    const corner = graphOf([
      ['transport-belt', 0.5, 0.5, E],
      ['transport-belt', 1.5, 0.5, N]
    ])
    expect(node(corner, 1).next).toEqual([1])
    expect(node(corner, 2).sideLoads).toEqual([])
    const sideLoad = graphOf([
      ['transport-belt', 0.5, 0.5, E],
      ['transport-belt', 1.5, 0.5, N],
      ['transport-belt', 1.5, 1.5, N],
      ['transport-belt', 2.5, 1.5, { direction: 12 }]
    ])
    // Facing north, west is the left lane.
    expect(node(sideLoad, 2).sideLoads).toEqual([{ from: 0, lane: 'left' }])
    // Belt 3 is fed only from its east side: a corner, no side-load.
    expect(node(sideLoad, 3).sideLoads).toEqual([])
    const both = graphOf([
      ['transport-belt', 0.5, 0.5, E],
      ['transport-belt', 1.5, 0.5, N],
      ['transport-belt', 2.5, 0.5, { direction: 12 }]
    ])
    expect(node(both, 2).sideLoads).toEqual([
      { from: 0, lane: 'left' },
      { from: 2, lane: 'right' }
    ])
  })

  it('records a feed into the side of an underground exit as a side-load', () => {
    const g = graphOf([
      ['underground-belt', 1.5, 3.5, { direction: 0, type: 'input' }],
      ['underground-belt', 1.5, 0.5, { direction: 0, type: 'output' }],
      ['transport-belt', 0.5, 0.5, E]
    ])
    expect(node(g, 3).next).toEqual([1])
    expect(node(g, 2).sideLoads).toEqual([{ from: 2, lane: 'left' }])
  })

  it('pairs underground belts and splits at splitters', () => {
    const g = graphOf([
      ['underground-belt', 0.5, 5.5, { direction: 0, type: 'input' }],
      ['underground-belt', 0.5, 2.5, { direction: 0, type: 'output' }],
      ['splitter', 1, 1.5, N],
      ['transport-belt', 0.5, 0.5, N],
      ['wooden-chest', 1.5, 0.5]
    ])
    expect(node(g, 1).next).toEqual([1])
    expect(node(g, 2).next).toEqual([2])
    expect(node(g, 3).halves).toEqual([
      { front: { x: 0.5, y: 0.5 }, target: 3, blocked: false },
      { front: { x: 1.5, y: 0.5 }, target: null, blocked: false }
    ])
  })
})

describe('traceBelt', () => {
  const g = graphOf([
    ['transport-belt', 0.5, 6.5, N],
    ['underground-belt', 0.5, 5.5, { direction: 0, type: 'input' }],
    ['underground-belt', 0.5, 2.5, { direction: 0, type: 'output' }],
    ['splitter', 1, 1.5, N],
    ['transport-belt', 0.5, 0.5, N]
  ])

  it('follows a line through undergrounds to a splitter', () => {
    const trace = traceBelt(g, 0)
    expect(trace.steps.map((s) => s.kind)).toEqual([
      'belt',
      'underground-input',
      'underground-output',
      'splitter'
    ])
    expect(trace.end).toEqual({ reason: 'splitter', branches: [4, null] })
  })

  it('goes upstream to the start', () => {
    const trace = traceBelt(g, 4, true)
    expect(trace.steps.map((s) => s.index)).toEqual([4, 3, 2, 1, 0])
    expect(trace.end).toEqual({ reason: 'start' })
  })

  it('stops at a loop', () => {
    const loop = graphOf([
      ['transport-belt', 0.5, 0.5, E],
      ['transport-belt', 1.5, 0.5, { direction: 8 }],
      ['transport-belt', 1.5, 1.5, { direction: 12 }],
      ['transport-belt', 0.5, 1.5, N]
    ])
    expect(traceBelt(loop, 0).end).toEqual({ reason: 'loop', to: 0 })
  })
})

describe('checkBalancer', () => {
  /** Two belts into one splitter, two belts out. */
  const twoTwo = (splitter: Record<string, unknown> = {}): Spec => [
    ['transport-belt', 0.5, 2.5, N],
    ['transport-belt', 1.5, 2.5, N],
    ['splitter', 1, 1.5, { ...N, ...splitter }],
    ['transport-belt', 0.5, 0.5, N],
    ['transport-belt', 1.5, 0.5, N]
  ]

  it('finds a balanced, throughput-unlimited 2 → 2', () => {
    const r = checkBalancer(graphOf(twoTwo()))
    expect(r.inputs.map((p) => p.node)).toEqual([0, 1])
    expect(r.outputs.map((p) => p.node)).toEqual([3, 4])
    expect(r.shares).toEqual([
      [0.5, 0.5],
      [0.5, 0.5]
    ])
    expect(r).toMatchObject({ all_reach_all: true, balanced: true })
    expect(r.throughput_unlimited).toEqual({ ok: true, checked: 'all', failures: [] })
  })

  it('sends everything to an output priority', () => {
    const r = checkBalancer(graphOf(twoTwo({ output_priority: 'right' })))
    expect(r.shares).toEqual([
      [0, 1],
      [0, 1]
    ])
    expect(r.balanced).toBe(false)
    expect(r.notes.join(' ')).not.toContain('ignored')
  })

  it('does not count an open half next to a used one as an output: it backs up', () => {
    const r = checkBalancer(
      graphOf([
        ['transport-belt', 0.5, 2.5, N],
        ['splitter', 1, 1.5, N],
        ['transport-belt', 0.5, 0.5, N]
      ])
    )
    expect(r.outputs).toHaveLength(1)
    expect(r.shares).toEqual([[1]])
  })

  it('counts both halves of a last splitter as outputs', () => {
    const r = checkBalancer(
      graphOf([
        ['transport-belt', 0.5, 2.5, N],
        ['splitter', 1, 1.5, N]
      ])
    )
    expect(r.outputs.map((o) => o.tile)).toEqual([
      { x: 0.5, y: 0.5 },
      { x: 1.5, y: 0.5 }
    ])
    expect(r.shares).toEqual([[0.5, 0.5]])
  })

  it('reports a 1 → 2 that is not throughput-unlimited for two belts', () => {
    // Two inputs merge onto one belt before the splitter: at most one belt gets through.
    const r = checkBalancer(
      graphOf([
        ['transport-belt', 0.5, 3.5, N],
        ['transport-belt', 1.5, 2.5, { direction: 12 }],
        ['transport-belt', 0.5, 2.5, N],
        ['splitter', 1, 1.5, N],
        ['transport-belt', 0.5, 0.5, N],
        ['transport-belt', 1.5, 0.5, N]
      ])
    )
    expect(r.inputs).toHaveLength(2)
    expect(r.balanced).toBe(true)
    expect(r.throughput_unlimited).toMatchObject({
      ok: false,
      failures: [{ inputs: ['I1', 'I2'], outputs: ['O1', 'O2'], max_flow: 1 }]
    })
  })

  it('judges reach before rounding: a tiny share still arrives', () => {
    // 16 splitters in a column, each sending half its items out to the east; the
    // last one's open half backs up, so its east belt gets 1/32768.
    const spec: Spec = [['transport-belt', 0.5, 33.5, N]]
    for (let i = 0; i < 16; i++) {
      const y = 32.5 - 2 * i
      spec.push(['splitter', 1, y, N], ['transport-belt', 1.5, y - 1, E])
      if (i < 15) spec.push(['transport-belt', 0.5, y - 1, N])
    }
    const r = checkBalancer(graphOf(spec))
    expect(r.outputs).toHaveLength(16)
    expect(r.shares[0]!.some((s) => s === 0)).toBe(true)
    expect(r.all_reach_all).toBe(true)
  })

  it('stops the throughput check at the time budget', () => {
    let t = 0
    const r = checkBalancer(graphOf(twoTwo()), { budgetMs: 1, now: () => (t += 1) })
    expect(r.throughput_unlimited).toMatchObject({ checked: 'partial', stopped: true })
    expect(r.notes.join(' ')).toContain('ran out of time')
    expect(r.shares).toEqual([
      [0.5, 0.5],
      [0.5, 0.5]
    ])
  })

  it('settles a loop that feeds a splitter output back to its input', () => {
    const S = { direction: 8 }
    const W = { direction: 12 }
    const r = checkBalancer(
      graphOf([
        ['transport-belt', 0.5, 3.5, N],
        ['splitter', 1, 2.5, N],
        ['transport-belt', 0.5, 1.5, N],
        ['transport-belt', 0.5, 0.5, N],
        ['transport-belt', 1.5, 1.5, E],
        ['transport-belt', 2.5, 1.5, S],
        ['transport-belt', 2.5, 2.5, S],
        ['transport-belt', 2.5, 3.5, W],
        ['transport-belt', 1.5, 3.5, N]
      ])
    )
    expect(r.inputs.map((i) => i.node)).toEqual([0])
    expect(r.outputs.map((o) => o.node)).toEqual([3])
    expect(r.shares).toEqual([[1]])
    expect(r.lost).toEqual([0])
  })

  it('loses every input of many dead-end entrances without per-input vectors', () => {
    const entrances: Spec = Array.from({ length: 3000 }, (_, i) => [
      'underground-belt',
      i * 2 + 0.5,
      0.5,
      { direction: 0, type: 'input' }
    ])
    const r = checkBalancer(graphOf(entrances))
    expect(r.inputs).toHaveLength(3000)
    expect(r.outputs).toHaveLength(0)
    expect(r.lost.every((l) => l === 1)).toBe(true)
  })
})
