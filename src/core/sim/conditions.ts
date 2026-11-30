import type { EntityStateKind } from './entities'
import type { CircuitGraph } from './graph'
import { add, compare, type Comparator } from './int32'
import type { SimState } from './session'
import type { SignalId, SignalVec } from './types'
import { EMPTY_VEC } from './types'

/**
 * References into a running simulation, and the conditions built from them
 * (docs/spec/09-circuit-debugger.md § Scenarios, § Breakpoints). Scenario
 * `while` clauses use `SimCondition`; breakpoints extend it.
 */

/** An entity by `entity_number`, or a slot of a shared scenario (§ Scenario library). */
export type EntityRef = { entity: number } | { slot: string }

/** The network through an entity's connector: its anchor survives wire edits elsewhere. */
export interface NetworkRef {
  entity: EntityRef
  connector: number
}

export type WireChoice = 'red' | 'green' | 'both'

/** A signal on a network or on one side of an entity. */
export interface SignalAt {
  signal: SignalId | 'anything' | 'everything'
  at: { network: NetworkRef } | { entity: EntityRef; side: 'input' | 'output'; wires: WireChoice }
}

export type SimComparator = '<' | '>' | '=' | '≠' | '≤' | '≥'

export type SimCondition =
  | { kind: 'compare'; left: SignalAt; op: SimComparator; right: number | SignalAt }
  /** An entity state field (§ Entities with conditions and settings): truthy, or equal to `to`. */
  | { kind: 'state'; entity: EntityRef; state: EntityStateKind; to?: boolean }
  | { kind: 'all' | 'any'; of: SimCondition[] }

/** The model of an entity reference, if it is bound and simulated. */
export function modelIndex(graph: CircuitGraph, ref: EntityRef): number | undefined {
  return 'entity' in ref ? graph.modelOf.get(ref.entity) : undefined
}

/** The network a reference names, if it exists in this graph. */
export function networkIndex(graph: CircuitGraph, ref: NetworkRef): number | undefined {
  if (!('entity' in ref.entity)) return undefined
  return graph.netAt.get(`${ref.entity.entity}:${ref.connector}`)
}

function sumOf(vecs: readonly SignalVec[]): SignalVec {
  if (vecs.length === 1) return vecs[0]!
  const out = new Map<number, number>()
  for (const v of vecs) for (const [id, x] of v) out.set(id, add(out.get(id) ?? 0, x))
  for (const [id, x] of out) if (x === 0) out.delete(id)
  return out
}

/** The values a `SignalAt` place holds in a state (after its tick); undefined when unbound. */
export function valuesAt(
  at: SignalAt['at'],
  graph: CircuitGraph,
  state: SimState
): SignalVec | undefined {
  if ('network' in at) {
    const n = networkIndex(graph, at.network)
    return n === undefined ? undefined : state.nets[n]
  }
  const m = modelIndex(graph, at.entity)
  if (m === undefined) return undefined
  if (at.side === 'output') return state.out[m]
  const model = graph.models[m]!
  const nets: SignalVec[] = []
  if (at.wires !== 'green' && model.input.red !== undefined) nets.push(state.nets[model.input.red]!)
  if (at.wires !== 'red' && model.input.green !== undefined)
    nets.push(state.nets[model.input.green]!)
  return nets.length ? sumOf(nets) : EMPTY_VEC
}

const COMPARATORS: Readonly<Record<SimComparator, Comparator>> = {
  '<': '<',
  '>': '>',
  '=': '=',
  '≠': '≠',
  '≤': '≤',
  '≥': '≥'
}

/** A specific signal's value at a place; 0 when absent or unbound. */
export function valueOf(s: SignalAt, graph: CircuitGraph, state: SimState): number {
  if (typeof s.signal === 'string') return 0
  const id = graph.signals.find(s.signal)
  const vec = valuesAt(s.at, graph, state)
  return id === undefined || !vec ? 0 : (vec.get(id) ?? 0)
}

function compareHolds(
  c: Extract<SimCondition, { kind: 'compare' }>,
  graph: CircuitGraph,
  state: SimState
): boolean {
  const right = typeof c.right === 'number' ? c.right : valueOf(c.right, graph, state)
  const cmp = COMPARATORS[c.op]
  if (typeof c.left.signal !== 'string') return compare(cmp, valueOf(c.left, graph, state), right)
  const vec = valuesAt(c.left.at, graph, state)
  if (!vec) return false
  const values = [...vec.values()]
  // As in the decider: Everything also holds with no signals; Anything needs one.
  return c.left.signal === 'everything'
    ? values.every((v) => compare(cmp, v, right))
    : values.some((v) => compare(cmp, v, right))
}

/** Whether a condition holds in a state. Unbound references make it false. */
export function holds(c: SimCondition, graph: CircuitGraph, state: SimState): boolean {
  switch (c.kind) {
    case 'compare':
      return compareHolds(c, graph, state)
    case 'state': {
      const m = modelIndex(graph, c.entity)
      if (m === undefined) return false
      const value = Boolean(state.states[m]?.[c.state])
      return c.to === undefined ? value : value === c.to
    }
    case 'all':
      return c.of.every((x) => holds(x, graph, state))
    case 'any':
      return c.of.some((x) => holds(x, graph, state))
  }
}
