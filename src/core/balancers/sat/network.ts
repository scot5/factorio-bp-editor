import { beltGraph, checkBalancer, type BalancerReport, type BeltGraph } from '../../analysis'
import { layoutBlueprint, type Blueprint } from '../../model'
import { fallbackPrototypeLookup } from '../../prototypes'
import { parseGrid } from '../grid'

/**
 * A splitter network: the topology of a balancer without a layout
 * (docs/spec/06-analysis.md § 9 Balancer generation, SAT layout). Each edge is
 * one belt from an input or a splitter to a splitter or an output. A splitter
 * has one or two edges in and one or two out; which half each one uses is up
 * to the layout, since a splitter mixes both inputs onto both outputs.
 */

export type NetworkEnd = { input: number } | { splitter: number } | { output: number }

export interface NetworkEdge {
  from: NetworkEnd
  to: NetworkEnd
}

export interface SplitterNetwork {
  inputs: number
  outputs: number
  splitters: number
  edges: NetworkEdge[]
  /**
   * A colour per edge. Edges of the same colour are interchangeable: a layout
   * may connect any of them where the network has one, so splitters with the
   * same colours in and out are one splitter type, and inputs and outputs of
   * one colour may come in any order. Without it, each edge has its own colour.
   */
  colours?: number[]
}

/** Each edge's colour: the network's `colours`, or the edge's own index. */
export const edgeColours = (n: SplitterNetwork): number[] => n.colours ?? n.edges.map((_, i) => i)

const sameEnd = (a: NetworkEnd, b: NetworkEnd): boolean =>
  ('input' in a && 'input' in b && a.input === b.input) ||
  ('splitter' in a && 'splitter' in b && a.splitter === b.splitter) ||
  ('output' in a && 'output' in b && a.output === b.output)

export const edgesFrom = (n: SplitterNetwork, end: NetworkEnd): number[] =>
  n.edges.flatMap((e, i) => (sameEnd(e.from, end) ? [i] : []))

export const edgesTo = (n: SplitterNetwork, end: NetworkEnd): number[] =>
  n.edges.flatMap((e, i) => (sameEnd(e.to, end) ? [i] : []))

const inRange = (k: unknown, size: number): boolean =>
  typeof k === 'number' && Number.isInteger(k) && k >= 0 && k < size

/** Where an edge may start: a declared input or splitter. */
const validSource = (n: SplitterNetwork, e: NetworkEnd): boolean =>
  ('input' in e && inRange(e.input, n.inputs)) ||
  ('splitter' in e && inRange(e.splitter, n.splitters))

/** Where an edge may end: a declared splitter or output. */
const validTarget = (n: SplitterNetwork, e: NetworkEnd): boolean =>
  ('splitter' in e && inRange(e.splitter, n.splitters)) ||
  ('output' in e && inRange(e.output, n.outputs))

/** Throws when the network is not one a layout can carry. */
export function validateNetwork(n: SplitterNetwork): void {
  n.edges.forEach((e, i) => {
    if (!validSource(n, e.from))
      throw new Error(`Edge ${i} starts at ${JSON.stringify(e.from)}, not an input or splitter.`)
    if (!validTarget(n, e.to))
      throw new Error(`Edge ${i} ends at ${JSON.stringify(e.to)}, not a splitter or output.`)
  })
  if (n.colours && (n.colours.length !== n.edges.length || !n.colours.every(Number.isInteger)))
    throw new Error('colours needs one integer per edge.')
  const count = (what: string, k: number, lo: number, hi: number): void => {
    if (k < lo || k > hi) throw new Error(`${what} has ${k} edges; it needs ${lo} to ${hi}.`)
  }
  for (let i = 0; i < n.inputs; i++) count(`Input ${i}`, edgesFrom(n, { input: i }).length, 1, 1)
  for (let o = 0; o < n.outputs; o++) count(`Output ${o}`, edgesTo(n, { output: o }).length, 1, 1)
  for (let s = 0; s < n.splitters; s++) {
    count(`Splitter ${s} (in)`, edgesTo(n, { splitter: s }).length, 1, 2)
    count(`Splitter ${s} (out)`, edgesFrom(n, { splitter: s }).length, 1, 2)
  }
}

/**
 * The 2^k → 2^k butterfly: k layers of 2^(k−1) splitters, where layer j
 * pairs the belts whose numbers differ in bit j. Balanced; TU only for 2 → 2
 * (one splitter).
 *
 * Coloured as a recursive balancer: a layer of splitters feeds one output of
 * each into one half-size balancer and the other into a second. So all inputs
 * share a colour, all outputs share one, and an edge out of layer j < k − 1
 * at belt p is coloured by (j, p mod 2^(j+1)): its sub-balancer. Any layout
 * that keeps those colours is balanced (2^k colours in all, against
 * k · 2^k + 2^k edges one each).
 */
export function butterflyNetwork(size: number): SplitterNetwork {
  const layers = Math.log2(size)
  if (!Number.isInteger(layers) || layers < 1) throw new Error('size must be a power of 2, ≥ 2')
  const edges: NetworkEdge[] = []
  const colours: number[] = []
  let line: NetworkEnd[] = Array.from({ length: size }, (_, i) => ({ input: i }))
  /** The colour of the edge leaving each belt of the line. */
  let lineColour: number[] = line.map(() => 0)
  const outColour = size - 1
  let splitters = 0
  for (let j = 0; j < layers; j++) {
    const bit = 1 << j
    const nextLine = [...line]
    const nextColour = [...lineColour]
    for (let i = 0; i < size; i++) {
      if (i & bit) continue
      const s = splitters++
      edges.push(
        { from: line[i]!, to: { splitter: s } },
        { from: line[i | bit]!, to: { splitter: s } }
      )
      colours.push(lineColour[i]!, lineColour[i | bit]!)
      nextLine[i] = { splitter: s }
      nextLine[i | bit] = { splitter: s }
      for (const p of [i, i | bit]) {
        // Colours 1 to 2^k − 2 for the sub-balancers: 2^(j+1) − 1 + p mod 2^(j+1).
        nextColour[p] = j === layers - 1 ? outColour : 2 * bit - 1 + (p % (2 * bit))
      }
    }
    line = nextLine
    lineColour = nextColour
  }
  line.forEach((from, o) => {
    edges.push({ from, to: { output: o } })
    colours.push(outColour)
  })
  return { inputs: size, outputs: size, splitters, edges, colours }
}

/** The belt graph of a grid in the template format (grid.ts), built with the base tier. */
export function gridGraph(rows: readonly string[]): BeltGraph {
  const names = { belt: 'transport-belt', underground: 'underground-belt', splitter: 'splitter' }
  const blueprint = {
    item: 'blueprint',
    version: 0,
    entities: parseGrid(rows).entities.map((e, i) => ({
      entity_number: i + 1,
      name: names[e.role],
      position: e.position,
      direction: e.direction,
      ...(e.type ? { type: e.type } : {})
    }))
  } as unknown as Blueprint
  const layout = layoutBlueprint(blueprint, fallbackPrototypeLookup)
  return beltGraph(layout, (name) => fallbackPrototypeLookup(name)?.type)
}

/** check_balancer's core on a grid. */
export const checkGrid = (rows: readonly string[]): BalancerReport => checkBalancer(gridGraph(rows))

/**
 * The splitter network of a grid: each belt path from an input or a splitter
 * half is followed to the splitter or output it ends at. Inputs and outputs
 * are numbered as check_balancer numbers them. A side-load (a merge without
 * a splitter) has no place in a network and throws.
 */
export function networkOfGrid(rows: readonly string[]): SplitterNetwork {
  const graph = gridGraph(rows)
  const report = checkBalancer(graph, { budgetMs: 0 })
  const splitterIds = new Map<number, number>()
  for (const node of [...graph.nodes.values()].sort((a, b) => a.index - b.index)) {
    if (node.kind === 'splitter') splitterIds.set(node.index, splitterIds.size)
    if (node.sideLoads.length > 0) throw new Error(`Side-load at node ${node.index}`)
  }
  const outputAt = new Map<string, number>()
  report.outputs.forEach((p, o) => {
    const half = p.tile ? graph.nodes.get(p.node)!.halves!.findIndex((h) => h.front === p.tile) : 0
    outputAt.set(`${p.node}:${half}`, o)
  })
  const edges: NetworkEdge[] = []
  /** Follows belts from `start` (the node after the edge's start) to the edge's end. */
  const follow = (start: number): NetworkEnd => {
    let at = start
    for (let steps = 0; steps <= graph.nodes.size; steps++) {
      const node = graph.nodes.get(at)!
      const s = splitterIds.get(at)
      if (s !== undefined) return { splitter: s }
      const o = outputAt.get(`${at}:0`)
      if (o !== undefined) return { output: o }
      const next = node.next[0]
      if (next === undefined) throw new Error(`Belt path ends at node ${at} without an output`)
      at = next
    }
    throw new Error('Belt loop without a splitter')
  }
  report.inputs.forEach((p, i) => edges.push({ from: { input: i }, to: follow(p.node) }))
  for (const [index, s] of splitterIds) {
    graph.nodes.get(index)!.halves!.forEach((h, half) => {
      const o = outputAt.get(`${index}:${half}`)
      if (o !== undefined) edges.push({ from: { splitter: s }, to: { output: o } })
      else if (h.target !== null) edges.push({ from: { splitter: s }, to: follow(h.target) })
    })
  }
  const network = {
    inputs: report.inputs.length,
    outputs: report.outputs.length,
    splitters: splitterIds.size,
    edges
  }
  validateNetwork(network)
  return network
}
