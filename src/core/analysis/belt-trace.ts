import type { BeltGraph, BeltKind, BeltNode } from './belt-graph'

/**
 * Follows a belt line through belts, underground belts and splitters
 * (docs/spec/06-analysis.md § 8 Belt checks), downstream or upstream, until
 * it ends, splits, merges (upstream) or loops.
 */

export interface TraceStep {
  /** Layout index. */
  index: number
  kind: BeltKind
  /** Belts that side-load onto this one, with the lane they fill. */
  side_loaded_by?: { index: number; lane: 'left' | 'right' }[]
  /** Other belts that join this one from behind or as a corner (downstream traces). */
  joined_by?: number[]
}

export type TraceEnd =
  /** Nothing in front takes the items (an open end, or one that backs up). */
  | { reason: 'end'; blocked: boolean }
  /** Downstream, a splitter: the trace stops; `branches` is what each half feeds (left, right), null for nothing. */
  | { reason: 'splitter'; branches: (number | null)[] }
  /** Upstream: nothing feeds the first step. */
  | { reason: 'start' }
  /** Upstream: more than one entity feeds the first step. */
  | { reason: 'merge'; fed_by: number[] }
  | { reason: 'loop'; to: number }
  | { reason: 'limit' }

export interface Trace {
  steps: TraceStep[]
  end: TraceEnd
}

export const MAX_TRACE = 1000

function step(node: BeltNode, from: number | undefined): TraceStep {
  const out: TraceStep = { index: node.index, kind: node.kind }
  if (node.sideLoads.length > 0)
    out.side_loaded_by = node.sideLoads.map((s) => ({ index: s.from, lane: s.lane }))
  const side = new Set(node.sideLoads.map((s) => s.from))
  const others = node.prev.filter((p) => p !== from && !side.has(p))
  if (from !== undefined && others.length > 0) out.joined_by = others
  return out
}

/** Where a trace goes from `node`: the next node's index, or how it ends. */
function onward(node: BeltNode, upstream: boolean): number | TraceEnd {
  if (upstream) {
    if (node.prev.length === 0) return { reason: 'start' }
    if (node.prev.length > 1) return { reason: 'merge', fed_by: node.prev }
    return node.prev[0]!
  }
  if (node.halves) return { reason: 'splitter', branches: node.halves.map((h) => h.target) }
  if (node.next.length === 0) return { reason: 'end', blocked: node.blocked }
  return node.next[0]!
}

export function traceBelt(graph: BeltGraph, start: number, upstream = false): Trace {
  const steps: TraceStep[] = []
  const seen = new Set<number>()
  let node = graph.nodes.get(start)
  let from: number | undefined
  while (node) {
    if (seen.has(node.index)) return { steps, end: { reason: 'loop', to: node.index } }
    if (steps.length >= MAX_TRACE) return { steps, end: { reason: 'limit' } }
    seen.add(node.index)
    steps.push(step(node, upstream ? undefined : from))
    const next = onward(node, upstream)
    if (typeof next !== 'number') return { steps, end: next }
    from = node.index
    node = graph.nodes.get(next)
  }
  return { steps, end: { reason: 'end', blocked: false } }
}
