import { describe, expect, it } from 'vitest'
import { butterflyNetwork } from './families'
import {
  checkGrid,
  edgeColours,
  edgesFrom,
  edgesTo,
  networkOfGrid,
  validateNetwork,
  type SplitterNetwork
} from './network'

/** Hand-drawn grids of the first templates, kept as fixtures for networkOfGrid. */
const GRIDS: Record<string, readonly string[]> = {
  '2-1': ['b^ ..', 's^ s^', 'b^ b^'],
  '2-2': ['b^ b^', 's^ s^', 'b^ b^'],
  // A 1 → 4 whose fourth output loops back into the first splitter.
  '1-3': ['b^ b^ b^ b> bv', 's^ s^ s^ s^ bv', '.. s^ s^ .. bv', '.. b^ b^ b< b<', '.. b^ .. .. ..'],
  '4-4-tu': [
    'b^ b^ b^ b^',
    's^ s^ s^ s^',
    'b^ s^ s^ b^',
    'b^ o^ o^ b^',
    'b^ b< b> b^',
    '.. s^ s^ ..',
    'b> b^ b^ b<',
    'b^ i^ i^ b^',
    's^ s^ s^ s^',
    'b^ b^ b^ b^'
  ]
}
const grid = (id: string): readonly string[] => GRIDS[id]!

describe('splitter networks', () => {
  it('builds the 4 → 4 butterfly: 2 layers of 2 splitters', () => {
    const n = butterflyNetwork(4)
    expect(n).toMatchObject({ inputs: 4, outputs: 4, splitters: 4 })
    expect(n.edges).toHaveLength(12)
    // Layer 2 pairs belts 0 and 2: splitter 2 takes one output of splitter 0 and one of 1.
    expect(edgesTo(n, { splitter: 2 }).map((e) => n.edges[e]!.from)).toEqual([
      { splitter: 0 },
      { splitter: 1 }
    ])
    expect(() => validateNetwork(n)).not.toThrow()
  })

  it('builds the 8 → 8 butterfly with 12 splitters', () => {
    expect(butterflyNetwork(8)).toMatchObject({ splitters: 12 })
    expect(() => butterflyNetwork(6)).toThrow(/power of 2/)
  })

  it('colours the butterfly by sub-balancer: one input and one output colour', () => {
    const n = butterflyNetwork(8)
    const colours = edgeColours(n)
    expect(new Set(colours).size).toBe(8)
    const inColours = new Set(colours.filter((_, e) => 'input' in n.edges[e]!.from))
    const outColours = new Set(colours.filter((_, e) => 'output' in n.edges[e]!.to))
    expect([...inColours, ...outColours]).toEqual([0, 7])
    // Layer 1 sends one belt into each half-size balancer: colours 1 and 2.
    expect(edgesFrom(n, { splitter: 0 }).map((e) => colours[e])).toEqual([1, 2])
    // Layer 2 takes two belts of one colour, from different layer-1 splitters.
    const ins = edgesTo(n, { splitter: 4 })
    expect(ins.map((e) => colours[e])).toEqual([1, 1])
    expect(new Set(ins.map((e) => JSON.stringify(n.edges[e]!.from))).size).toBe(2)
    expect(edgeColours(butterflyNetwork(2))).toEqual([0, 0, 1, 1])
  })

  it('gives each edge its own colour without colours, and checks colours', () => {
    const n = butterflyNetwork(4)
    const plain = { ...n, colours: undefined }
    expect(edgeColours(plain)).toEqual(n.edges.map((_, i) => i))
    expect(() => validateNetwork({ ...n, colours: [0] })).toThrow(/colours/)
    expect(() => validateNetwork({ ...n, colours: n.edges.map(() => 0.5) })).toThrow(/colours/)
  })

  it('reads the network of a template', () => {
    const n = networkOfGrid(grid('4-4-tu'))
    expect(n).toMatchObject({ inputs: 4, outputs: 4, splitters: 6 })
    for (let s = 0; s < n.splitters; s++) {
      expect(edgesTo(n, { splitter: s })).toHaveLength(2)
      expect(edgesFrom(n, { splitter: s })).toHaveLength(2)
    }
  })

  it('reads a looped template and a splitter with one output', () => {
    expect(networkOfGrid(grid('1-3'))).toMatchObject({ inputs: 1, outputs: 3, splitters: 3 })
    const n = networkOfGrid(grid('2-1'))
    expect(n).toMatchObject({ inputs: 2, outputs: 1, splitters: 1 })
    expect(edgesFrom(n, { splitter: 0 })).toHaveLength(1)
  })

  it('refuses a side-load', () => {
    expect(() => networkOfGrid(['b^ ..', 'b^ b<', 'b^ b^'])).toThrow(/Side-load/)
  })

  it('refuses a network a layout cannot carry', () => {
    const bad: SplitterNetwork = { inputs: 1, outputs: 1, splitters: 0, edges: [] }
    expect(() => validateNetwork(bad)).toThrow(/Input 0/)
  })

  it('refuses an edge that starts at an output or ends at an input', () => {
    const backwards: SplitterNetwork = {
      inputs: 1,
      outputs: 1,
      splitters: 0,
      edges: [
        { from: { input: 0 }, to: { output: 0 } },
        { from: { output: 0 }, to: { input: 0 } }
      ]
    }
    expect(() => validateNetwork(backwards)).toThrow(/Edge 1 starts/)
    const intoInput: SplitterNetwork = {
      ...backwards,
      edges: [{ from: { input: 0 }, to: { input: 0 } }]
    }
    expect(() => validateNetwork(intoInput)).toThrow(/Edge 0 ends/)
  })

  it('refuses an edge to an undeclared or fractional index', () => {
    const base = { inputs: 1, outputs: 1, splitters: 1 }
    const at = (to: SplitterNetwork['edges'][number]['to']): SplitterNetwork => ({
      ...base,
      edges: [{ from: { input: 0 }, to }]
    })
    expect(() => validateNetwork(at({ splitter: 1 }))).toThrow(/Edge 0 ends/)
    expect(() => validateNetwork(at({ output: 0.5 }))).toThrow(/Edge 0 ends/)
  })

  it('keeps two parallel edges between splitters', () => {
    const n: SplitterNetwork = {
      inputs: 2,
      outputs: 2,
      splitters: 2,
      edges: [
        { from: { input: 0 }, to: { splitter: 0 } },
        { from: { input: 1 }, to: { splitter: 0 } },
        { from: { splitter: 0 }, to: { splitter: 1 } },
        { from: { splitter: 0 }, to: { splitter: 1 } },
        { from: { splitter: 1 }, to: { output: 0 } },
        { from: { splitter: 1 }, to: { output: 1 } }
      ]
    }
    expect(() => validateNetwork(n)).not.toThrow()
  })

  it('checks a grid with check_balancer', () => {
    expect(checkGrid(grid('2-2'))).toMatchObject({ balanced: true })
  })
})
