import type { RandomMemory } from './combinators'
import type { EntityState } from './entities'
import type { CircuitGraph } from './graph'
import type { Scenario, StepInputs } from './scenario'
import { trackAt } from './scenario'
import type { SimState } from './session'
import { sumVecs } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * Hot reload (docs/spec/09-circuit-debugger.md § Live edits): carries a
 * state from one compiled graph to another. `SimState` arrays are indexed by
 * model, network and source index, which change with every compile, so the
 * kept state is matched by `entity_number` and prototype `name`.
 */

/** A compiled graph with the scenario bound to it: what a state's indexes refer to. */
export interface Compiled {
  graph: CircuitGraph
  inputs: StepInputs
  /** The scenario `inputs` was bound from; source values carry over only within the same one. */
  scenario: Scenario | undefined
}

/** For each model of `to`, the model of `from` whose state it keeps (same number and name). */
function keptModels(from: CircuitGraph, to: CircuitGraph): (number | undefined)[] {
  return to.models.map((m) => {
    const j = from.modelOf.get(m.entity)
    return j !== undefined && from.models[j]!.name === m.name ? j : undefined
  })
}

/** For each source of `to`, its value in `state` when the same scenario source fed the same entity. */
function keptSources(state: SimState, from: Compiled, to: Compiled): SignalVec[] {
  if (from.scenario !== to.scenario) return []
  const before = new Map(from.inputs.sources.map((s, i) => [s.index, { s, i }]))
  return to.inputs.sources.map((s) => {
    const old = before.get(s.index)
    if (old?.s.kind !== s.kind) return EMPTY_VEC
    const a = from.graph.models[old.s.model]!
    const b = to.graph.models[s.model]!
    return a.entity === b.entity && a.name === b.name
      ? (state.sources[old.i] ?? EMPTY_VEC)
      : EMPTY_VEC
  })
}

/**
 * The state of `from` as a state of `to`: outputs, memory and entity states
 * kept per `entity_number` + `name` (other entities start empty), network
 * values summed again from the kept outputs and the injections, and every
 * model due in the next tick. The tick and the PRNG carry over.
 */
export function remapState(state: SimState, from: Compiled, to: Compiled): SimState {
  if (from.graph === to.graph && from.inputs === to.inputs) return state
  const kept = keptModels(from.graph, to.graph)
  const out = kept.map((j) => (j === undefined ? EMPTY_VEC : state.out[j]!))
  const memory: (RandomMemory | undefined)[] = kept.map((j) =>
    j === undefined ? undefined : state.memory[j]
  )
  const states: (EntityState | undefined)[] = kept.map((j) =>
    j === undefined ? undefined : state.states[j]
  )
  const injected = new Map<number, SignalVec[]>()
  for (const inj of to.inputs.injections) {
    const list = injected.get(inj.net) ?? []
    list.push(trackAt(inj.track, state.tick, undefined, to.graph, state))
    injected.set(inj.net, list)
  }
  const nets = to.graph.networks.map((n, i) =>
    sumVecs([...n.writers.map((w) => out[w]!), ...(injected.get(i) ?? [])])
  )
  return {
    tick: state.tick,
    nets,
    out,
    memory,
    states,
    sources: keptSources(state, from, to),
    rng: state.rng,
    changed: [],
    pending: to.graph.models.map((_, i) => i),
    // Trains carry over while the scenario is the same one (edited or not); another one starts
    // them again. `trainsIn` reconciles them with the new binding.
    trains: from.scenario?.id === to.scenario?.id ? state.trains : [],
    // The tick already ran: its events stay; the next step replaces them.
    events: state.events,
    ...(state.bp ? { bp: state.bp } : {})
  }
}
