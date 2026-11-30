import type { NetworkSelection, Wildcard } from '../circuit/settings'
import { add, arithmetic, compare, mul, toInt32, type ArithmeticOp, type Comparator } from './int32'
import { randomIndex } from './rng'
import { sortedIds, VecBuilder } from './signals'
import { EMPTY_VEC, type SignalVec } from './types'

/**
 * Combinator semantics (docs/spec/09-circuit-debugger.md § Combinators):
 * pure functions from the networks a combinator reads (and, for the
 * selector, the tick and its memory) to its output. Settings are parsed once
 * into the `*Logic` types below (`parse.ts`).
 */

/** The red and green networks on a combinator's input connectors. */
export interface CombinatorInput {
  red: SignalVec
  green: SignalVec
}

/** A signal's value on the selected networks, summed. */
export function read(input: CombinatorInput, id: number, nets: NetworkSelection): number {
  const red = nets.red ? (input.red.get(id) ?? 0) : 0
  const green = nets.green ? (input.green.get(id) ?? 0) : 0
  return add(red, green)
}

/** Signals present on the selected networks, in id order (a signal can cancel out to 0 and still count). */
export function signalsOn(input: CombinatorInput, nets: NetworkSelection): number[] {
  const red = nets.red && input.red.size > 0
  const green = nets.green && input.green.size > 0
  // One network: a vector never holds a 0, so its keys are the signals.
  if (!green) return red ? sortedIds(input.red) : []
  if (!red) return sortedIds(input.green)
  const ids = new Set<number>()
  if (nets.red) for (const id of input.red.keys()) ids.add(id)
  if (nets.green) for (const id of input.green.keys()) ids.add(id)
  return [...ids].filter((id) => read(input, id, nets) !== 0).sort((a, b) => a - b)
}

// --- Constant combinator -------------------------------------------------

export interface ConstantLogic {
  kind: 'constant'
  out: SignalVec
}

// --- Arithmetic combinator -----------------------------------------------

export type ArithmeticOperand =
  | { kind: 'signal'; id: number; nets: NetworkSelection }
  | { kind: 'each'; nets: NetworkSelection }
  | { kind: 'constant'; value: number }

export interface ArithmeticLogic {
  kind: 'arithmetic'
  op: ArithmeticOp
  first: ArithmeticOperand
  second: ArithmeticOperand
  /** `each`: every result on its own signal; a signal: the results summed. */
  output: { kind: 'signal'; id: number } | { kind: 'each' }
}

function operandValue(o: ArithmeticOperand, input: CombinatorInput, each: number): number {
  if (o.kind === 'constant') return o.value
  return read(input, o.kind === 'each' ? each : o.id, o.nets)
}

export function evaluateArithmetic(logic: ArithmeticLogic, input: CombinatorInput): SignalVec {
  const eachOperand = [logic.first, logic.second].find((o) => o.kind === 'each')
  const out = new VecBuilder()
  if (!eachOperand) {
    // Each as the output needs Each as an input.
    if (logic.output.kind === 'signal') {
      const a = operandValue(logic.first, input, -1)
      const b = operandValue(logic.second, input, -1)
      out.add(logic.output.id, arithmetic(logic.op, a, b))
    }
    return out.build()
  }
  for (const id of signalsOn(input, eachOperand.nets)) {
    const r = arithmetic(
      logic.op,
      operandValue(logic.first, input, id),
      operandValue(logic.second, input, id)
    )
    out.add(logic.output.kind === 'each' ? id : logic.output.id, r)
  }
  return out.build()
}

// --- Decider combinator --------------------------------------------------

export type DeciderLeft =
  | { kind: 'signal'; id: number; nets: NetworkSelection }
  | { kind: Wildcard; nets: NetworkSelection }
  /** No first signal: the condition is false. */
  | { kind: 'none' }

export type DeciderRight =
  { kind: 'signal'; id: number; nets: NetworkSelection } | { kind: 'constant'; value: number }

export interface DeciderCondition {
  left: DeciderLeft
  comparator: Comparator
  right: DeciderRight
}

export interface DeciderOutput {
  target: { kind: 'signal'; id: number } | { kind: Wildcard }
  /** Output the input value (from `nets`) rather than `constant`. */
  copy: boolean
  nets: NetworkSelection
  constant: number
}

export interface DeciderLogic {
  kind: 'decider'
  /** OR of AND groups. */
  groups: DeciderCondition[][]
  outputs: DeciderOutput[]
  elseOutputs: DeciderOutput[]
  /** Networks Each reads in the conditions; undefined when no condition uses Each. */
  each?: NetworkSelection
}

export function conditionHolds(
  c: DeciderCondition,
  input: CombinatorInput,
  each: number | undefined
): boolean {
  const left = c.left
  if (left.kind === 'none') return false
  const right = c.right.kind === 'constant' ? c.right.value : read(input, c.right.id, c.right.nets)
  const nets = left.nets
  const passes = (id: number): boolean => compare(c.comparator, read(input, id, nets), right)
  switch (left.kind) {
    case 'signal':
      return passes(left.id)
    case 'each':
      return each !== undefined && passes(each)
    case 'everything':
      // True when every input signal passes, and also when there are none.
      return signalsOn(input, nets).every(passes)
    case 'anything':
      return signalsOn(input, nets).some(passes)
  }
}

const groupsHold = (
  logic: DeciderLogic,
  input: CombinatorInput,
  each: number | undefined
): boolean => logic.groups.some((g) => g.every((c) => conditionHolds(c, input, each)))

const BOTH: NetworkSelection = { red: true, green: true }

/**
 * Adds one output. `passing` is the signals that passed the Each conditions,
 * or undefined when no condition uses Each.
 */
function emit(
  o: DeciderOutput,
  input: CombinatorInput,
  passing: readonly number[] | undefined,
  out: VecBuilder
): void {
  const value = (id: number): number => (o.copy ? read(input, id, o.nets) : o.constant)
  const all = (): number[] => signalsOn(input, o.copy ? o.nets : BOTH)
  switch (o.target.kind) {
    case 'signal': {
      if (!passing) out.add(o.target.id, value(o.target.id))
      // (verify) With Each in the conditions, a specific output sums the passing signals' inputs, or is constant × their number.
      else if (o.copy) for (const id of passing) out.add(o.target.id, read(input, id, o.nets))
      else out.add(o.target.id, mul(o.constant, passing.length))
      return
    }
    case 'each':
      // (verify) Each as an output without Each in the conditions acts like Everything.
      for (const id of passing ?? all()) out.add(id, value(id))
      return
    case 'everything':
      for (const id of all()) out.add(id, value(id))
      return
    case 'anything': {
      // (verify) Anything outputs one signal: the first passing (or input) signal in id order.
      const first = (passing ?? all())[0]
      if (first !== undefined) out.add(first, value(first))
    }
  }
}

export function evaluateDecider(logic: DeciderLogic, input: CombinatorInput): SignalVec {
  const out = new VecBuilder()
  if (!logic.each) {
    const outputs = groupsHold(logic, input, undefined) ? logic.outputs : logic.elseOutputs
    for (const o of outputs) emit(o, input, undefined, out)
    return out.build()
  }
  const passing = signalsOn(input, logic.each).filter((id) => groupsHold(logic, input, id))
  if (passing.length > 0) for (const o of logic.outputs) emit(o, input, passing, out)
  // (verify) The else outputs, when no signal passes, behave as without Each.
  else for (const o of logic.elseOutputs) emit(o, input, undefined, out)
  return out.build()
}

// --- Selector combinator -------------------------------------------------

export type SelectorLogic =
  | {
      kind: 'selector'
      mode: 'select'
      /** Sort descending (largest first). */
      max: boolean
      index: { kind: 'signal'; id: number } | { kind: 'constant'; value: number }
    }
  | { kind: 'selector'; mode: 'count'; output?: number }
  | { kind: 'selector'; mode: 'random'; interval: number }
  | { kind: 'selector'; mode: 'stack-size'; stackSize: (id: number) => number | undefined }
  | { kind: 'selector'; mode: 'time'; gameTick?: number; dayTick?: number; dayLength?: number }

/** What a random selector keeps between ticks. */
export interface RandomMemory {
  /** The picked signal, if any. */
  pick?: number
  /** The tick of the next pick. */
  next: number
}

export interface SelectorContext {
  tick: number
  rng: number
  memory: RandomMemory | undefined
  /** The scenario's surface day (§ Scenarios), for the time mode. */
  surface?: { dayLength: number; dayTick: number }
}

export interface SelectorResult {
  out: SignalVec
  rng?: number
  memory?: RandomMemory
}

/** Inputs sorted by value, ties by signal id (verify the game's tie order). */
function selectInput(
  logic: Extract<SelectorLogic, { mode: 'select' }>,
  input: CombinatorInput
): SignalVec {
  const values = signalsOn(input, BOTH).map((id) => ({ id, value: read(input, id, BOTH) }))
  values.sort((a, b) => (logic.max ? b.value - a.value : a.value - b.value) || a.id - b.id)
  const index =
    logic.index.kind === 'constant' ? logic.index.value : read(input, logic.index.id, BOTH)
  const chosen = values[index]
  return chosen ? new Map([[chosen.id, chosen.value]]) : EMPTY_VEC
}

/** (verify) An interval of 0 picks again every tick; without inputs it tries again next tick. */
function randomInput(
  logic: Extract<SelectorLogic, { mode: 'random' }>,
  input: CombinatorInput,
  ctx: SelectorContext
): SelectorResult {
  let memory = ctx.memory
  let rng = ctx.rng
  if (!memory || ctx.tick >= memory.next) {
    const ids = signalsOn(input, BOTH)
    if (ids.length === 0) memory = { next: ctx.tick + 1 }
    else {
      const next = ctx.tick + Math.max(1, logic.interval)
      const r = randomIndex(rng, ids.length)
      rng = r.state
      memory = { pick: ids[r.index], next }
    }
  }
  const pick = memory.pick
  const value = pick === undefined ? 0 : read(input, pick, BOTH)
  const out = pick !== undefined && value !== 0 ? new Map([[pick, value]]) : EMPTY_VEC
  return { out, rng, memory }
}

export function evaluateSelector(
  logic: SelectorLogic,
  input: CombinatorInput,
  ctx: SelectorContext
): SelectorResult {
  switch (logic.mode) {
    case 'select':
      return { out: selectInput(logic, input) }
    case 'count': {
      const out = new VecBuilder()
      if (logic.output !== undefined) out.add(logic.output, signalsOn(input, BOTH).length)
      return { out: out.build() }
    }
    case 'random':
      return randomInput(logic, input, ctx)
    case 'stack-size': {
      const out = new VecBuilder()
      for (const id of sortedIds(sumInputs(input))) out.add(id, logic.stackSize(id) ?? 0)
      return { out: out.build() }
    }
    case 'time': {
      const out = new VecBuilder()
      if (logic.gameTick !== undefined) out.add(logic.gameTick, toInt32(ctx.tick))
      const day = ctx.surface
      if (day && logic.dayTick !== undefined)
        out.add(logic.dayTick, (day.dayTick + ctx.tick) % day.dayLength)
      if (day && logic.dayLength !== undefined) out.add(logic.dayLength, day.dayLength)
      return { out: out.build() }
    }
  }
}

const sumInputs = (input: CombinatorInput): SignalVec =>
  new VecBuilder().addVec(input.red).addVec(input.green).build()
