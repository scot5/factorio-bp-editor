import type { BeltGraph, BeltNode } from './belt-graph'

/**
 * Checks a belt balancer (docs/spec/06-analysis.md § 8 Belt checks): where
 * each input's items end up when no output backs up, and whether any k inputs
 * can fill any k outputs (throughput-unlimited). Whole belts, no lanes.
 */

export interface BalancerPort {
  id: string
  /** The belt entity at the port (a splitter for an open splitter output). */
  node: number
  /** For an open splitter output: the tile in front of that half. */
  tile?: { x: number; y: number }
}

export interface TuFailure {
  inputs: string[]
  outputs: string[]
  /** Belts that get through, less than inputs.length. */
  max_flow: number
}

export interface BalancerReport {
  inputs: BalancerPort[]
  outputs: BalancerPort[]
  /** shares[i][o]: the part of input i's items that reach output o. */
  shares: number[][]
  /** Items of an input that never reach an output (a loop with no way out). */
  lost: number[]
  all_reach_all: boolean
  /** Every input spreads evenly over every output. */
  balanced: boolean
  throughput_unlimited: {
    ok: boolean
    /** 'all': every k inputs against every k outputs; 'partial': only k = 1 and k = all. */
    checked: 'all' | 'partial'
    failures: TuFailure[]
    /** The time budget ran out before every pair was checked; `ok` covers the checked ones. */
    stopped?: true
  } | null
  notes: string[]
}

/** Above this many (input set, output set) pairs, only k = 1 and k = all are checked. */
export const MAX_TU_CHECKS = 20_000
const MAX_FAILURES = 5
const EPS = 1e-9

const HALVES = { left: 0, right: 1 } as const

const priorityHalf = (node: BeltNode): 0 | 1 | null => {
  const p = node.entity.entity['output_priority']
  if (node.entity.entity['filter'] !== undefined) return null
  if (p === 'left' || p === 'right') return HALVES[p]
  return null
}

/** Where a node's items go: another node, an output port, or nowhere (null: blocked). */
type Out = { node: number } | { port: number } | null

interface Ports {
  inputs: BalancerPort[]
  outputs: BalancerPort[]
  /** Per node: one entry (belts) or one per half (splitters, left then right). */
  outs: Map<number, Out[]>
}

/**
 * Inputs are belt entities nothing feeds, with a free tile behind them (an
 * unfed belt behind which another belt entity stands carries nothing). An
 * unpaired underground entrance is a dead end, not an output. Outputs are belts with an empty
 * tile in front, and the halves of a last splitter whose halves both lead
 * nowhere. A splitter half that leads nowhere next to one that goes on, or
 * whose way leads only to dead ends, fills up and blocks, so the splitter
 * sends everything to its other half, as in game.
 */
function ports(graph: BeltGraph): Ports {
  const sorted = [...graph.nodes.values()].sort((a, b) => a.index - b.index)
  const { inputs, outputs, portOf } = findPorts(sorted)
  const alive = aliveNodes(graph, outputs)
  const outs = new Map<number, Out[]>()
  const toNode = (target: number | null): Out =>
    target !== null && alive.has(target) ? { node: target } : null
  for (const node of sorted) {
    const port = (i: number): Out => {
      const o = portOf.get(`${node.index}:${i}`)
      return o === undefined ? null : { port: o }
    }
    if (node.halves)
      outs.set(
        node.index,
        node.halves.map((h, i) => port(i) ?? toNode(h.target))
      )
    else outs.set(node.index, [port(0) ?? toNode(node.next[0] ?? null)])
  }
  return { inputs, outputs, outs }
}

function findPorts(sorted: readonly BeltNode[]): {
  inputs: BalancerPort[]
  outputs: BalancerPort[]
  portOf: Map<string, number>
} {
  const inputs: BalancerPort[] = []
  const outputs: BalancerPort[] = []
  const portOf = new Map<string, number>()
  const addOutput = (node: BeltNode, half: number, tile?: { x: number; y: number }): void => {
    portOf.set(`${node.index}:${half}`, outputs.length)
    outputs.push({ id: `O${outputs.length + 1}`, node: node.index, ...(tile ? { tile } : {}) })
  }
  for (const node of sorted) {
    if (node.prev.length === 0 && node.openBehind)
      inputs.push({ id: `I${inputs.length + 1}`, node: node.index })
    if (node.halves) {
      if (node.halves.every((h) => h.target === null && !h.blocked)) {
        node.halves.forEach((h, i) => addOutput(node, i, h.front))
      }
    } else if (node.next.length === 0 && !node.blocked && node.kind !== 'underground-input') {
      addOutput(node, 0)
    }
  }
  return { inputs, outputs, portOf }
}

/** Nodes from which an output can be reached. */
function aliveNodes(graph: BeltGraph, outputs: readonly BalancerPort[]): Set<number> {
  const queue = [...new Set(outputs.map((o) => o.node))]
  const alive = new Set<number>(queue)
  for (const n of queue) {
    for (const prev of graph.nodes.get(n)!.prev) {
      if (alive.has(prev)) continue
      alive.add(prev)
      queue.push(prev)
    }
  }
  return alive
}

/** The parts of a splitter's items each half takes: its output priority, else even, over the open halves. */
function splitParts(node: BeltNode, outs: Out[]): number[] {
  const open = outs.map((o) => o !== null)
  const priority = priorityHalf(node)
  if (priority !== null && open[priority]) return outs.map((_, i) => (i === priority ? 1 : 0))
  const count = open.filter(Boolean).length
  return open.map((o) => (o ? 1 / count : 0))
}

/** Passes `amount` on from one node: to outputs (`shares`) and nodes (`next`); returns what is lost. */
function pass(
  node: BeltNode,
  outs: Out[],
  amount: number,
  shares: number[],
  next: Map<number, number>
): number {
  if (amount < 1e-14 || outs.every((o) => o === null)) return amount
  const parts = node.halves ? splitParts(node, outs) : [1]
  outs.forEach((o, h) => {
    const part = amount * parts[h]!
    if (o === null || part === 0) return
    if ('port' in o) shares[o.port]! += part
    else next.set(o.node, (next.get(o.node) ?? 0) + part)
  })
  return 0
}

/**
 * Pushes one unit from `start` until it has all reached outputs (or is lost in
 * a dead end). Rounds: one per node for a path through every node, plus room
 * for loops to converge; flow still moving after them is `unfinished`, not lost.
 */
function spread(
  graph: BeltGraph,
  p: Ports,
  start: number
): { shares: number[]; lost: number; unfinished: number } {
  const shares = new Array<number>(p.outputs.length).fill(0)
  let pending = new Map<number, number>([[start, 1]])
  let lost = 0
  const rounds = graph.nodes.size + 100_000
  for (let round = 0; round < rounds && pending.size > 0; round++) {
    const next = new Map<number, number>()
    for (const [i, amount] of pending)
      lost += pass(graph.nodes.get(i)!, p.outs.get(i)!, amount, shares, next)
    pending = next
  }
  let unfinished = 0
  for (const amount of pending.values()) unfinished += amount
  return { shares, lost, unfinished }
}

/**
 * Every input's shares. A network without loops takes one pass in
 * topological order, carrying every input's amount at once; one with loops
 * spreads each input until it settles.
 */
function spreadAll(
  graph: BeltGraph,
  p: Ports
): { shares: number[]; lost: number; unfinished: number }[] {
  const order = topologicalOrder(graph, p)
  if (!order) return p.inputs.map((input) => spread(graph, p, input.node))
  const n = p.inputs.length
  // Per node, only the inputs that reach it (input index -> amount), dropped
  // once the node is passed on: storage follows the flow, not nodes × inputs.
  const amounts = new Map<number, Map<number, number>>()
  const add = (node: number, input: number, amount: number): void => {
    let here = amounts.get(node)
    if (!here) {
      here = new Map()
      amounts.set(node, here)
    }
    here.set(input, (here.get(input) ?? 0) + amount)
  }
  p.inputs.forEach((input, i) => add(input.node, i, 1))
  const shares = p.inputs.map(() => new Array<number>(p.outputs.length).fill(0))
  const lost = new Array<number>(n).fill(0)
  for (const index of order) {
    const here = amounts.get(index)
    if (!here) continue
    amounts.delete(index)
    const node = graph.nodes.get(index)!
    const outs = p.outs.get(index)!
    const blocked = outs.every((o) => o === null)
    const parts = node.halves && !blocked ? splitParts(node, outs) : [1]
    for (const [i, amount] of here) {
      if (blocked) {
        lost[i]! += amount
        continue
      }
      outs.forEach((o, h) => {
        const part = amount * parts[h]!
        if (o === null || part === 0) return
        if ('port' in o) shares[i]![o.port]! += part
        else add(o.node, i, part)
      })
    }
  }
  return shares.map((row, i) => ({ shares: row, lost: lost[i]!, unfinished: 0 }))
}

/** The nodes in an order where each comes after everything that passes items to it; null with a loop. */
function topologicalOrder(graph: BeltGraph, p: Ports): number[] | null {
  const targets = (index: number): number[] =>
    p.outs.get(index)!.flatMap((o) => (o !== null && 'node' in o ? [o.node] : []))
  const incoming = new Map<number, number>()
  for (const index of graph.nodes.keys()) incoming.set(index, 0)
  for (const index of graph.nodes.keys()) {
    for (const t of new Set(targets(index))) incoming.set(t, incoming.get(t)! + 1)
  }
  const order = [...graph.nodes.keys()].filter((i) => incoming.get(i) === 0)
  for (const index of order) {
    for (const t of new Set(targets(index))) {
      const left = incoming.get(t)! - 1
      incoming.set(t, left)
      if (left === 0) order.push(t)
    }
  }
  return order.length === graph.nodes.size ? order : null
}

// ---------------------------------------------------------------- max flow

interface FlowNet {
  size: number
  to: number[]
  cap: number[]
  head: number[]
  nextEdge: number[]
}

function addEdge(net: FlowNet, a: number, b: number, c: number): void {
  for (const [from, to, cap] of [
    [a, b, c],
    [b, a, 0]
  ] as const) {
    net.to.push(to)
    net.cap.push(cap)
    net.nextEdge.push(net.head[from]!)
    net.head[from] = net.to.length - 1
  }
}

/** Unit-capacity network: each belt carries one belt, a splitter two. Ports added per check. */
function flowNet(
  graph: BeltGraph,
  p: Ports
): { net: FlowNet; inOf: Map<number, number>; outOf: Map<number, number>; portBase: number } {
  const inOf = new Map<number, number>()
  const outOf = new Map<number, number>()
  let size = 0
  for (const i of graph.nodes.keys()) {
    inOf.set(i, size++)
    outOf.set(i, size++)
  }
  const portBase = size
  size += p.outputs.length + 2 // open output tiles reuse these; + source, sink
  const net: FlowNet = {
    size,
    to: [],
    cap: [],
    head: new Array<number>(size).fill(-1),
    nextEdge: []
  }
  for (const node of graph.nodes.values()) {
    addEdge(net, inOf.get(node.index)!, outOf.get(node.index)!, node.kind === 'splitter' ? 2 : 1)
    for (const o of p.outs.get(node.index)!) {
      if (o === null) continue
      const to = 'port' in o ? portBase + o.port : inOf.get(o.node)!
      addEdge(net, outOf.get(node.index)!, to, 1)
    }
  }
  return { net, inOf, outOf, portBase }
}

/** A shortest path with spare capacity from s to t, as the edge into each node; null when none. */
function augmentingPath(net: FlowNet, cap: number[], s: number, t: number): Int32Array | null {
  const prevEdge = new Int32Array(net.size).fill(-1)
  const seen = new Uint8Array(net.size)
  seen[s] = 1
  const queue = [s]
  for (const u of queue) {
    if (seen[t]) break
    for (let e = net.head[u]!; e !== -1; e = net.nextEdge[e]!) {
      const v = net.to[e]!
      if (cap[e]! <= 0 || seen[v]) continue
      seen[v] = 1
      prevEdge[v] = e
      queue.push(v)
    }
  }
  return seen[t] ? prevEdge : null
}

/** Unit augmenting paths until `limit` or none is left (unit capacities: one path, one belt). */
function maxFlow(net: FlowNet, cap: number[], s: number, t: number, limit: number): number {
  let flow = 0
  while (flow < limit) {
    const prevEdge = augmentingPath(net, cap, s, t)
    if (!prevEdge) break
    for (let v = t; v !== s; v = net.to[prevEdge[v]! ^ 1]!) {
      cap[prevEdge[v]!]! -= 1
      cap[prevEdge[v]! ^ 1]! += 1
    }
    flow++
  }
  return flow
}

function* subsets(n: number, k: number, from = 0, chosen: number[] = []): Generator<number[]> {
  if (chosen.length === k) {
    yield chosen
    return
  }
  for (let i = from; i <= n - (k - chosen.length); i++) yield* subsets(n, k, i + 1, [...chosen, i])
}

/**
 * The (input set, output set) pairs to check: every k inputs against every k
 * outputs, or, when that is too many, each single pair and all against all.
 */
function* tuChecks(n: number, m: number, all: boolean): Generator<[number[], number[]]> {
  if (all) {
    for (let k = 1; k <= Math.min(n, m); k++) {
      for (const ins of subsets(n, k)) for (const outs of subsets(m, k)) yield [ins, outs]
    }
    return
  }
  for (let i = 0; i < n; i++) for (let o = 0; o < m; o++) yield [[i], [o]]
  yield [Array.from({ length: n }, (_, i) => i), Array.from({ length: m }, (_, o) => o)]
}

function failure(p: Ports, ins: number[], outs: number[], flow: number): TuFailure {
  return {
    inputs: ins.map((i) => p.inputs[i]!.id),
    outputs: outs.map((o) => p.outputs[o]!.id),
    max_flow: flow
  }
}

function binomial(n: number, k: number): number {
  let r = 1
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i
  return Math.round(r)
}

function throughputUnlimited(
  graph: BeltGraph,
  p: Ports,
  outOfTime: () => boolean
): BalancerReport['throughput_unlimited'] {
  const n = p.inputs.length
  const m = p.outputs.length
  if (n === 0 || m === 0) return null
  const { net, inOf, portBase } = flowNet(graph, p)
  const source = portBase + m
  const sink = source + 1
  let total = 0
  for (let k = 1; k <= Math.min(n, m) && total <= MAX_TU_CHECKS; k++) {
    total += binomial(n, k) * binomial(m, k)
  }
  const all = total <= MAX_TU_CHECKS
  const failures: TuFailure[] = []
  let ok = true
  // Port edges go at the end of the edge list and are dropped after each check.
  const baseEdges = net.to.length
  const baseHead = [...net.head]
  const flowFor = (ins: number[], outs: number[]): number => {
    net.to.length = baseEdges
    net.cap.length = baseEdges
    net.nextEdge.length = baseEdges
    net.head = [...baseHead]
    for (const i of ins) addEdge(net, source, inOf.get(p.inputs[i]!.node)!, 1)
    for (const o of outs) addEdge(net, portBase + o, sink, 1)
    return maxFlow(net, [...net.cap], source, sink, Math.min(ins.length, outs.length))
  }
  let stopped = false
  for (const [ins, outs] of tuChecks(n, m, all)) {
    if (outOfTime()) {
      stopped = true
      break
    }
    const flow = flowFor(ins, outs)
    if (flow >= Math.min(ins.length, outs.length)) continue
    ok = false
    if (failures.length < MAX_FAILURES) failures.push(failure(p, ins, outs, flow))
  }
  return {
    ok,
    checked: all && !stopped ? 'all' : 'partial',
    failures,
    ...(stopped ? { stopped: true as const } : {})
  }
}

const round = (x: number): number => Math.round(x * 10_000) / 10_000

export interface BalancerOptions {
  /** Milliseconds the throughput check may take (it runs last). Default 2,000. */
  budgetMs?: number
  now?: () => number
}

export function checkBalancer(graph: BeltGraph, options: BalancerOptions = {}): BalancerReport {
  const now = options.now ?? Date.now
  const p = ports(graph)
  const notes: string[] = [
    'Whole belts only: lanes are not modelled, so a side-load counts as a full merge.'
  ]
  // Unrounded for the verdicts: a share after many splits can round to 0 and still arrive.
  const exact: number[][] = []
  const lost: number[] = []
  let unfinished = 0
  for (const result of spreadAll(graph, p)) {
    exact.push(result.shares)
    lost.push(round(result.lost))
    unfinished = Math.max(unfinished, result.unfinished)
  }
  if (unfinished > EPS)
    notes.push(
      'The shares did not settle within the round limit: they leave out items still on their way.'
    )
  const m = p.outputs.length
  const all_reach_all = m > 0 && exact.every((row) => row.every((s) => s > EPS))
  const balanced =
    all_reach_all && exact.every((row) => row.every((s) => Math.abs(s - 1 / m) < 1e-3))
  const filtered = [...graph.nodes.values()].some(
    (n) =>
      n.kind === 'splitter' &&
      (n.entity.entity['filter'] !== undefined || n.entity.entity['input_priority'] !== undefined)
  )
  if (filtered)
    notes.push(
      'Splitter filters and input priorities are ignored; output priorities send everything to their side.'
    )
  // The budget covers the throughput check only; the shares above have none (06 § 8).
  const deadline = now() + (options.budgetMs ?? 2000)
  const tu = throughputUnlimited(graph, p, () => now() > deadline)
  if (tu?.stopped) {
    notes.push('The throughput check ran out of time: it covers only the combinations it reached.')
  } else if (tu?.checked === 'partial') {
    notes.push(
      `Too many ends for every combination: throughput checked for 1 belt and for all belts only.`
    )
  }
  return {
    inputs: p.inputs,
    outputs: p.outputs,
    shares: exact.map((row) => row.map(round)),
    lost,
    all_reach_all,
    balanced,
    throughput_unlimited: tu,
    notes
  }
}
