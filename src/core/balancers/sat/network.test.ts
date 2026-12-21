import { describe, expect, it } from 'vitest'
import { BALANCER_TEMPLATES } from '../templates'
import {
  butterflyNetwork,
  checkGrid,
  edgesFrom,
  edgesTo,
  networkOfGrid,
  validateNetwork,
  type SplitterNetwork
} from './network'

const grid = (id: string): readonly string[] => BALANCER_TEMPLATES.find((t) => t.id === id)!.grid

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

  it('checks a grid with check_balancer', () => {
    expect(checkGrid(grid('2-2'))).toMatchObject({ balanced: true })
  })
})
