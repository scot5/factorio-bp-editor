import {
  evaluateArithmetic,
  evaluateDecider,
  evaluateSelector,
  type CombinatorInput,
  type RandomMemory
} from './combinators'
import type { CircuitGraph, EntityModel } from './graph'
import { toInt32 } from './int32'
import { sumVecs, vecEqual } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * The simulator's state and its tick (docs/spec/09-circuit-debugger.md
 * § Tick model). `step` is pure: it returns a new state and shares every
 * network value, output and memory that did not change, so a tick costs
 * about as much as the entities and networks it changes.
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
    rng: toInt32(seed),
    changed: [],
    pending: graph.models.map((_, i) => i)
  }
}

/** Models that run in the next tick, in model order. */
function dueModels(state: SimState, graph: CircuitGraph): number[] {
  const due = new Set<number>(state.pending)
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
}

function evaluate(
  m: EntityModel,
  state: SimState,
  tick: number,
  index: number,
  rng: number
): ModelResult {
  const logic = m.logic
  switch (logic.kind) {
    case 'constant':
      return { out: logic.out }
    case 'arithmetic':
      return { out: evaluateArithmetic(logic, inputOf(m, state.nets)) }
    case 'decider':
      return { out: evaluateDecider(logic, inputOf(m, state.nets)) }
    case 'selector':
      return evaluateSelector(logic, inputOf(m, state.nets), {
        tick,
        rng,
        memory: state.memory[index]
      })
  }
}

/**
 * Runs one tick: every due model reads the networks as they were after the
 * last tick and writes its output; then the networks it writes to are summed
 * again. So each combinator adds one tick of delay, as in the game.
 */
export function step(state: SimState, graph: CircuitGraph): SimState {
  const tick = state.tick + 1
  let out: SignalVec[] | undefined
  let memory: (RandomMemory | undefined)[] | undefined
  let rng = state.rng
  const touched = new Set<number>()
  for (const i of dueModels(state, graph)) {
    const m = graph.models[i]!
    const result = evaluate(m, state, tick, i, rng)
    if (result.rng !== undefined) rng = result.rng
    if (result.memory !== undefined && result.memory !== state.memory[i]) {
      memory ??= [...state.memory]
      memory[i] = result.memory
    }
    if (vecEqual(result.out, state.out[i]!)) continue
    out ??= [...state.out]
    out[i] = result.out
    if (m.output.red !== undefined) touched.add(m.output.red)
    if (m.output.green !== undefined) touched.add(m.output.green)
  }
  const outputs = out ?? state.out
  let nets: SignalVec[] | undefined
  const changed: number[] = []
  for (const n of [...touched].sort((a, b) => a - b)) {
    const value = sumVecs(graph.networks[n]!.writers.map((w) => outputs[w]!))
    if (vecEqual(value, state.nets[n]!)) continue
    nets ??= [...state.nets]
    nets[n] = value
    changed.push(n)
  }
  return {
    tick,
    nets: nets ?? state.nets,
    out: outputs,
    memory: memory ?? state.memory,
    rng,
    changed,
    pending: []
  }
}

/** Runs `ticks` ticks. */
export function run(state: SimState, graph: CircuitGraph, ticks: number): SimState {
  let s = state
  for (let i = 0; i < ticks; i++) s = step(s, graph)
  return s
}
