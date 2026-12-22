import { describe, expect, it } from 'vitest'
import { balancerNetwork, benesNetwork, butterflyNetwork, tuBalancerNetwork } from './families'
import { edgeColours, edgesFrom, edgesTo, type NetworkEnd, type SplitterNetwork } from './network'

/**
 * Free-flow shares of a network: one unit pushed from each input, a
 * splitter splitting what it gets evenly over its outputs, until (almost)
 * everything has reached an output. shares[i][o].
 */
function shares(n: SplitterNetwork): number[][] {
  const out = (from: NetworkEnd): number[] => edgesFrom(n, from)
  return Array.from({ length: n.inputs }, (_, i) => {
    const got = new Array<number>(n.outputs).fill(0)
    const atSplitter = new Array<number>(n.splitters).fill(0)
    const send = (edge: number, amount: number): void => {
      const to = n.edges[edge]!.to
      if ('output' in to) got[to.output]! += amount
      else if ('splitter' in to) atSplitter[to.splitter]! += amount
    }
    out({ input: i }).forEach((e) => send(e, 1))
    for (let round = 0; round < 10_000; round++) {
      const moving = atSplitter.reduce((a, b) => a + b, 0)
      if (moving < 1e-12) break
      atSplitter.forEach((amount, s) => {
        if (amount === 0) return
        atSplitter[s] = 0
        const edges = out({ splitter: s })
        edges.forEach((e) => send(e, amount / edges.length))
      })
    }
    return got
  })
}

/** Max flow from the input set to the output set, one unit per edge. */
function maxFlow(n: SplitterNetwork, from: readonly number[], to: readonly number[]): number {
  // Nodes: 0 source, 1 sink, then inputs, splitters, outputs.
  const id = (end: NetworkEnd): number => {
    if ('input' in end) return 2 + end.input
    if ('splitter' in end) return 2 + n.inputs + end.splitter
    return 2 + n.inputs + n.splitters + end.output
  }
  const size = 2 + n.inputs + n.splitters + n.outputs
  const cap = Array.from({ length: size }, () => new Array<number>(size).fill(0))
  for (const e of n.edges) cap[id(e.from)]![id(e.to)]! += 1
  for (const i of from) cap[0]![id({ input: i })] = 1
  for (const o of to) cap[id({ output: o })]![1] = 1
  let flow = 0
  for (;;) {
    const prev = new Array<number>(size).fill(-1)
    prev[0] = 0
    const queue = [0]
    while (queue.length > 0 && prev[1] === -1) {
      const u = queue.shift()!
      for (let v = 0; v < size; v++) {
        if (prev[v] === -1 && cap[u]![v]! > 0) {
          prev[v] = u
          queue.push(v)
        }
      }
    }
    if (prev[1] === -1) return flow
    for (let v = 1; v !== 0; v = prev[v]!) {
      cap[prev[v]!]![v]! -= 1
      cap[v]![prev[v]!]! += 1
    }
    flow++
  }
}

function subsets(size: number, k: number): number[][] {
  if (k === 0) return [[]]
  if (size < k) return []
  return [...subsets(size - 1, k), ...subsets(size - 1, k - 1).map((s) => [...s, size - 1])]
}

/** Every k inputs reach every k outputs on separate belts. */
function isTu(n: SplitterNetwork): boolean {
  for (let k = 1; k <= Math.min(n.inputs, n.outputs); k++) {
    for (const s of subsets(n.inputs, k)) {
      for (const t of subsets(n.outputs, k)) if (maxFlow(n, s, t) !== k) return false
    }
  }
  return true
}

const isBalanced = (n: SplitterNetwork): boolean =>
  shares(n).every((row) => row.every((share) => Math.abs(share - 1 / n.outputs) < 1e-9))

const SIZES = Array.from({ length: 8 }, (_, i) => i + 1)
  .flatMap((n) => Array.from({ length: 8 }, (_, j) => [n, j + 1] as const))
  .filter(([n, m]) => n + m > 2)

describe('network families', () => {
  it('builds the Beneš network: 2 log2(n) − 1 layers', () => {
    expect(benesNetwork(4)).toMatchObject({ inputs: 4, outputs: 4, splitters: 6 })
    expect(benesNetwork(8)).toMatchObject({ splitters: 20 })
    expect(() => benesNetwork(3)).toThrow(/power of 2/)
  })

  it('colours the Beneš network per sub-network', () => {
    const n = benesNetwork(4)
    const colours = edgeColours(n)
    // Inputs, the two halves' inputs and outputs, and the outputs.
    expect(new Set(colours).size).toBe(6)
    // A first-layer splitter sends one belt into each half.
    const [up, down] = edgesFrom(n, { splitter: 0 }).map((e) => colours[e])
    expect(up).not.toBe(down)
    // A last-layer splitter takes one belt from each half.
    const last = n.splitters - 1
    const ins = edgesTo(n, { splitter: last }).map((e) => colours[e])
    expect(new Set(ins).size).toBe(2)
  })

  it('refuses 1 → 1 and sizes below 1', () => {
    expect(() => balancerNetwork(1, 1)).toThrow(/belt/)
    expect(() => tuBalancerNetwork(0, 2)).toThrow(/at least 1/)
  })

  it('builds the small networks of the hand templates', () => {
    expect(balancerNetwork(2, 2)).toMatchObject({ splitters: 1 })
    expect(balancerNetwork(1, 3)).toMatchObject({ splitters: 3 })
    expect(balancerNetwork(4, 1)).toMatchObject({ splitters: 3 })
    expect(balancerNetwork(4, 2)).toMatchObject({ splitters: 3 })
    expect(balancerNetwork(4, 4)).toMatchObject({ splitters: 4 })
    expect(balancerNetwork(3, 3)).toMatchObject({ splitters: 4 })
    expect(tuBalancerNetwork(4, 4)).toMatchObject({ splitters: 6 })
  })

  it('loops spare outputs back into free slots, in their own colour', () => {
    const n = balancerNetwork(1, 3)
    const input = edgesFrom(n, { input: 0 })[0]!
    // The splitter the input feeds also takes the loop, from a later splitter.
    const ins = edgesTo(n, n.edges[input]!.to)
    const loop = ins.find((e) => e !== input)
    expect(n.edges[loop!]!.from).toEqual({ splitter: n.splitters - 1 })
    const colours = edgeColours(n)
    expect(colours[loop!]).not.toBe(colours[input])
  })

  it('merges inputs down with one-output splitters when there are more inputs', () => {
    const n = balancerNetwork(3, 2)
    const mergers = Array.from({ length: n.splitters }, (_, s) => s).filter(
      (s) => edgesFrom(n, { splitter: s }).length === 1
    )
    expect(mergers).toHaveLength(1)
  })

  for (const [n, m] of SIZES) {
    it(`${n} → ${m}: the small network and the TU network are balanced`, () => {
      expect(isBalanced(balancerNetwork(n, m))).toBe(true)
      expect(isBalanced(tuBalancerNetwork(n, m))).toBe(true)
    })
  }

  // Every size up to 5, and the larger cases of each TU construction.
  const tuCases = [
    ...SIZES.filter(([n, m]) => n <= 5 && m <= 5),
    [8, 8],
    [3, 7],
    [8, 2],
    [6, 3],
    [6, 5],
    [8, 7]
  ] as const
  for (const [n, m] of tuCases) {
    it(`${n} → ${m}: the TU network is throughput-unlimited`, () => {
      expect(isTu(tuBalancerNetwork(n, m))).toBe(true)
    })
  }

  it('reads the butterfly as not TU, so the TU check can fail', () => {
    expect(isTu(butterflyNetwork(4))).toBe(false)
    expect(isBalanced(butterflyNetwork(8))).toBe(true)
  })
})
