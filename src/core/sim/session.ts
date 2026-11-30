import {
  evaluateArithmetic,
  evaluateDecider,
  evaluateSelector,
  type CombinatorInput,
  type RandomMemory
} from './combinators'
import {
  entityOutput,
  evaluateEntity,
  stateEqual,
  type EntitySources,
  type EntityState
} from './entities'
import type { CircuitGraph, EntityModel } from './graph'
import { toInt32 } from './int32'
import type { ReadingKind, SourceValue } from './readings'
import { NO_INPUTS, trackAt, type StepInputs } from './scenario'
import { sumVecs, VecBuilder, vecEqual } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * The simulator's state and its tick (docs/spec/09-circuit-debugger.md
 * § Tick model). `step` is pure: it returns a new state and shares every
 * network value, output, memory and entity state that did not change, so a
 * tick costs about as much as the entities and networks it changes.
 */

export interface SimState {
  /** The last tick run; 0 before the first. */
  readonly tick: number
  /** Each network's value after `tick` (the sum of the outputs written in it), by network index. */
  readonly nets: readonly SignalVec[]
  /** Each model's output written in `tick`, by model index. */
  readonly out: readonly SignalVec[]
  /** What models keep between ticks (random selectors), by model index. */
  readonly memory: readonly (RandomMemory | undefined)[]
  /** Entity states decided in `tick` (§ Entities with conditions and settings), by model index. */
  readonly states: readonly (EntityState | undefined)[]
  /** Each scenario source's value in `tick`, by source index (rate tracks continue from it). */
  readonly sources: readonly SignalVec[]
  /** The PRNG state (`rng.ts`). */
  readonly rng: number
  /** Networks whose value changed in `tick`: their readers run in the next tick. */
  readonly changed: readonly number[]
  /** Models that run in the next tick whatever their inputs (all of them at the start). */
  readonly pending: readonly number[]
}

/** The state at tick 0: nothing written yet, every model due to run. */
export function initialState(graph: CircuitGraph, seed = 0): SimState {
  return {
    tick: 0,
    nets: graph.networks.map(() => EMPTY_VEC),
    out: graph.models.map(() => EMPTY_VEC),
    memory: [],
    states: [],
    sources: [],
    rng: toInt32(seed),
    changed: [],
    pending: graph.models.map((_, i) => i)
  }
}

/** Models that run in the next tick, in model order. */
function dueModels(state: SimState, graph: CircuitGraph, inputs: StepInputs): number[] {
  const due = new Set<number>(state.pending)
  for (const m of inputs.due) due.add(m)
  for (const n of state.changed) for (const m of graph.networks[n]!.readers) due.add(m)
  for (const m of graph.everyTick) due.add(m)
  return [...due].sort((a, b) => a - b)
}

const inputOf = (m: EntityModel, nets: readonly SignalVec[]): CombinatorInput => ({
  red: m.input.red === undefined ? EMPTY_VEC : nets[m.input.red]!,
  green: m.input.green === undefined ? EMPTY_VEC : nets[m.input.green]!
})

interface ModelResult {
  out: SignalVec
  rng?: number
  memory?: RandomMemory
  state?: EntityState
}

/** What one tick needs besides the model: the scenario's values for it. */
interface TickContext {
  tick: number
  rng: number
  inputs: StepInputs
  sources: ReadonlyMap<number, EntitySources>
}

function evaluate(
  m: EntityModel,
  graph: CircuitGraph,
  state: SimState,
  index: number,
  ctx: TickContext
): ModelResult {
  const { tick, rng } = ctx
  const logic = m.logic
  const input = inputOf(m, state.nets)
  switch (logic.kind) {
    case 'constant':
      return { out: logic.out }
    case 'arithmetic':
      return { out: evaluateArithmetic(logic, input) }
    case 'decider':
      return { out: evaluateDecider(logic, input) }
    case 'selector':
      return evaluateSelector(logic, input, {
        tick,
        rng,
        memory: state.memory[index],
        ...(ctx.inputs.surface ? { surface: ctx.inputs.surface } : {})
      })
    case 'entity': {
      const sources = ctx.sources.get(index)
      const entityState = evaluateEntity(logic, input, graph.signals, state.states[index], sources)
      return {
        out: entityOutput(logic, entityState, graph.signals, sources),
        state: entityState
      }
    }
  }
}

/** Copy-on-write arrays for one tick: only what changes is copied. */
class Changes {
  out: SignalVec[] | undefined
  memory: (RandomMemory | undefined)[] | undefined
  states: (EntityState | undefined)[] | undefined
  readonly touched = new Set<number>()

  constructor(private readonly prev: SimState) {}

  apply(i: number, m: EntityModel, result: ModelResult): void {
    if (result.memory !== undefined && result.memory !== this.prev.memory[i]) {
      this.memory ??= [...this.prev.memory]
      this.memory[i] = result.memory
    }
    if (result.state !== undefined && !stateEqual(result.state, this.prev.states[i])) {
      this.states ??= [...this.prev.states]
      this.states[i] = result.state
    }
    if (vecEqual(result.out, this.prev.out[i]!)) return
    this.out ??= [...this.prev.out]
    this.out[i] = result.out
    if (m.output.red !== undefined) this.touched.add(m.output.red)
    if (m.output.green !== undefined) this.touched.add(m.output.green)
  }
}

/** The scenario's values for tick `t`: each source's value, grouped by model and reading. */
function scenarioValues(
  state: SimState,
  graph: CircuitGraph,
  inputs: StepInputs,
  tick: number
): { values: SignalVec[]; byModel: Map<number, Map<ReadingKind, SourceValue>> } {
  const values = inputs.sources.map((s, i) =>
    trackAt(s.track, tick, state.sources[i], graph, state)
  )
  const byModel = new Map<number, Map<ReadingKind, SourceValue>>()
  for (const [i, s] of inputs.sources.entries()) {
    let kinds = byModel.get(s.model)
    if (!kinds) {
      kinds = new Map()
      byModel.set(s.model, kinds)
    }
    const now = kinds.get(s.kind)?.now
    // Several sources for one reading add up.
    const value = now ? new VecBuilder().addVec(now).addVec(values[i]!).build() : values[i]!
    kinds.set(s.kind, { now: value, before: state.sources[i] })
  }
  return { values, byModel }
}

/** Injections on each network this tick. */
function injectionsAt(
  inputs: StepInputs,
  graph: CircuitGraph,
  state: SimState,
  tick: number
): Map<number, SignalVec[]> {
  const out = new Map<number, SignalVec[]>()
  for (const inj of inputs.injections) {
    const list = out.get(inj.net) ?? []
    list.push(trackAt(inj.track, tick, undefined, graph, state))
    out.set(inj.net, list)
  }
  return out
}

/**
 * Runs one tick: every due model reads the networks as they were after the
 * last tick and writes its output; then the networks it writes to are summed
 * again, with the scenario's injections. So each combinator adds one tick of
 * delay, as in the game. `inputs` is the bound scenario (`bindScenario`).
 */
export function step(
  state: SimState,
  graph: CircuitGraph,
  inputs: StepInputs = NO_INPUTS
): SimState {
  const tick = state.tick + 1
  const scenario = scenarioValues(state, graph, inputs, tick)
  const changes = new Changes(state)
  const ctx: TickContext = { tick, rng: state.rng, inputs, sources: scenario.byModel }
  for (const i of dueModels(state, graph, inputs)) {
    const m = graph.models[i]!
    const result = evaluate(m, graph, state, i, ctx)
    if (result.rng !== undefined) ctx.rng = result.rng
    changes.apply(i, m, result)
  }
  for (const n of inputs.injected) changes.touched.add(n)
  const injected = injectionsAt(inputs, graph, state, tick)
  const outputs = changes.out ?? state.out
  let nets: SignalVec[] | undefined
  const changed: number[] = []
  for (const n of [...changes.touched].sort((a, b) => a - b)) {
    const writers = graph.networks[n]!.writers.map((w) => outputs[w]!)
    const value = sumVecs([...writers, ...(injected.get(n) ?? [])])
    if (vecEqual(value, state.nets[n]!)) continue
    nets ??= [...state.nets]
    nets[n] = value
    changed.push(n)
  }
  return {
    tick,
    nets: nets ?? state.nets,
    out: outputs,
    memory: changes.memory ?? state.memory,
    states: changes.states ?? state.states,
    sources: scenario.values,
    rng: ctx.rng,
    changed,
    pending: []
  }
}

/** Runs `ticks` ticks. */
export function run(
  state: SimState,
  graph: CircuitGraph,
  ticks: number,
  inputs: StepInputs = NO_INPUTS
): SimState {
  let s = state
  for (let i = 0; i < ticks; i++) s = step(s, graph, inputs)
  return s
}
