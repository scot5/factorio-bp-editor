import {
  circuitSignal,
  conditionGroups,
  constantFilters,
  flag,
  integer,
  list,
  networkSelection,
  record,
  wildcardOf,
  type NetworkSelection,
  type Settings
} from '../circuit/settings'
import type { PrototypeDb } from '../prototypes'
import type {
  ArithmeticLogic,
  ArithmeticOperand,
  ConstantLogic,
  DeciderCondition,
  DeciderLogic,
  DeciderOutput,
  DeciderRight,
  SelectorLogic
} from './combinators'
import type { EntityLogic } from './entities'
import { comparatorOf, isArithmeticOp, toInt32 } from './int32'
import { VecBuilder, type SignalTable } from './signals'
import { EMPTY_VEC } from './types'

/**
 * Combinator settings (`control_behavior`) parsed once per compile into the
 * logic `step` runs, so no tick reads blueprint JSON
 * (docs/spec/09-circuit-debugger.md § Combinators).
 */

export type Logic = ConstantLogic | ArithmeticLogic | DeciderLogic | SelectorLogic | EntityLogic

/** Why an entity on a circuit network is not simulated. */
export type NotSimulatedReason =
  /** The prototype is not known (modded or removed). */
  | 'unknown-prototype'
  /** The simulator has no model for this entity type yet. */
  | 'unsupported-type'
  /** A combinator mode or operation the simulator does not model. */
  | 'unsupported-mode'
  /** Needs prototype data (stack sizes) and no game data is loaded. */
  | 'needs-game-data'

export type ParseResult = { logic: Logic } | { notSimulated: NotSimulatedReason }

export interface ParseContext {
  signals: SignalTable
  db: PrototypeDb | null
}

const NOTHING: ParseResult = { logic: { kind: 'constant', out: EMPTY_VEC } }
const unsupported: ParseResult = { notSimulated: 'unsupported-mode' }

/** The logic of a combinator type, or undefined for other types. */
export function parseCombinator(
  type: string | undefined,
  cb: Settings,
  ctx: ParseContext
): ParseResult | undefined {
  switch (type) {
    case 'constant-combinator':
      return { logic: parseConstant(cb, ctx) }
    case 'arithmetic-combinator':
      return parseArithmetic(record(cb['arithmetic_conditions']) ?? {}, ctx)
    case 'decider-combinator':
      return { logic: parseDecider(record(cb['decider_conditions']) ?? {}, ctx) }
    case 'selector-combinator':
      return parseSelector(cb, ctx)
    default:
      return undefined
  }
}

/** (verify) A section's `multiplier` scales its counts, rounded toward zero. */
function parseConstant(cb: Settings, ctx: ParseContext): ConstantLogic {
  const out = new VecBuilder()
  for (const f of constantFilters(cb))
    out.add(ctx.signals.intern(f.signal), toInt32(f.count * f.multiplier))
  return { kind: 'constant', out: out.build() }
}

function parseArithmetic(p: Settings, ctx: ParseContext): ParseResult {
  const op = p['operation'] === undefined ? '*' : p['operation']
  if (!isArithmeticOp(op)) return unsupported
  const first = arithmeticOperand(p, 'first', ctx)
  const second = arithmeticOperand(p, 'second', ctx)
  if (!first || !second) return unsupported
  const outSignal = circuitSignal(p['output_signal'])
  if (!outSignal) return NOTHING
  const wildcard = wildcardOf(outSignal)
  if (wildcard && wildcard !== 'each') return unsupported
  const output = wildcard
    ? ({ kind: 'each' } as const)
    : ({ kind: 'signal', id: ctx.signals.intern(outSignal) } as const)
  return { logic: { kind: 'arithmetic', op, first, second, output } }
}

/** An operand; undefined for Everything or Anything, which arithmetic does not take. */
function arithmeticOperand(
  p: Settings,
  side: 'first' | 'second',
  ctx: ParseContext
): ArithmeticOperand | undefined {
  const s = circuitSignal(p[`${side}_signal`])
  if (!s) return { kind: 'constant', value: toInt32(integer(p[`${side}_constant`], 0)) }
  const nets = networkSelection(p[`${side}_signal_networks`])
  const wildcard = wildcardOf(s)
  if (wildcard === 'each') return { kind: 'each', nets }
  if (wildcard) return undefined
  return { kind: 'signal', id: ctx.signals.intern(s), nets }
}

function parseDecider(p: Settings, ctx: ParseContext): DeciderLogic {
  const groups = conditionGroups(list(p['conditions']), (c) =>
    deciderCondition(record(c) ?? {}, ctx)
  )
  const outputs = (key: string): DeciderOutput[] =>
    list(p[key])
      .map((o) => deciderOutput(record(o) ?? {}, ctx))
      .filter((o) => o !== undefined)
  let each: NetworkSelection | undefined
  for (const c of groups.flat()) {
    if (c.left.kind !== 'each') continue
    each = {
      red: (each?.red ?? false) || c.left.nets.red,
      green: (each?.green ?? false) || c.left.nets.green
    }
  }
  return {
    kind: 'decider',
    groups,
    outputs: outputs('outputs'),
    elseOutputs: outputs('else_outputs'),
    ...(each ? { each } : {})
  }
}

/** Comparator `<` and constant 0 are the defaults; a blank first signal makes the condition false. */
function deciderCondition(c: Settings, ctx: ParseContext): DeciderCondition {
  const comparator = comparatorOf(c['comparator']) ?? '<'
  const first = circuitSignal(c['first_signal'])
  const second = circuitSignal(c['second_signal'])
  const right: DeciderRight =
    second && !wildcardOf(second)
      ? {
          kind: 'signal',
          id: ctx.signals.intern(second),
          nets: networkSelection(c['second_signal_networks'])
        }
      : { kind: 'constant', value: toInt32(integer(c['constant'], 0)) }
  if (!first) return { left: { kind: 'none' }, comparator, right }
  const nets = networkSelection(c['first_signal_networks'])
  const wildcard = wildcardOf(first)
  const left = wildcard
    ? { kind: wildcard, nets }
    : { kind: 'signal' as const, id: ctx.signals.intern(first), nets }
  return { left, comparator, right }
}

/** An output; `copy_count_from_input` defaults to true and `constant` to 1. */
function deciderOutput(o: Settings, ctx: ParseContext): DeciderOutput | undefined {
  const signal = circuitSignal(o['signal'])
  if (!signal) return undefined
  const wildcard = wildcardOf(signal)
  return {
    target: wildcard ? { kind: wildcard } : { kind: 'signal', id: ctx.signals.intern(signal) },
    copy: flag(o, 'copy_count_from_input', true),
    nets: networkSelection(o['networks']),
    constant: toInt32(integer(o['constant'], 1))
  }
}

/** The selector's settings are flat on `control_behavior` (`SelectorCombinatorParameters`). */
function parseSelector(cb: Settings, ctx: ParseContext): ParseResult {
  const signal = (key: string): number | undefined => {
    const s = circuitSignal(cb[key])
    return s && !wildcardOf(s) ? ctx.signals.intern(s) : undefined
  }
  const op = cb['operation'] === undefined ? 'select' : cb['operation']
  let logic: SelectorLogic
  switch (op) {
    case 'select': {
      const comparator = cb['index_comparator']
      if (comparator !== undefined && comparatorOf(comparator) !== '=') return unsupported
      const id = signal('index_signal')
      logic = {
        kind: 'selector',
        mode: 'select',
        max: flag(cb, 'select_max', true),
        index:
          id === undefined
            ? { kind: 'constant', value: toInt32(integer(cb['index_constant'], 0)) }
            : { kind: 'signal', id }
      }
      break
    }
    case 'count':
      logic = { kind: 'selector', mode: 'count', output: signal('count_signal') }
      break
    case 'random':
      logic = {
        kind: 'selector',
        mode: 'random',
        interval: Math.max(0, integer(cb['random_update_interval'], 0))
      }
      break
    case 'stack-size':
      return stackSizeLogic(ctx)
    case 'time':
      logic = {
        kind: 'selector',
        mode: 'time',
        gameTick: signal('game_tick_signal'),
        dayTick: signal('day_tick_signal'),
        dayLength: signal('day_length_signal')
      }
      break
    default:
      // rocket-capacity needs item weights; the quality modes are not confirmed in game yet.
      return unsupported
  }
  return { logic }
}

function stackSizeLogic(ctx: ParseContext): ParseResult {
  const db = ctx.db
  if (!db) return { notSimulated: 'needs-game-data' }
  const stackSize = (id: number): number | undefined => {
    const s = ctx.signals.signal(id)
    return s.type === 'item' ? db.items[s.name]?.stackSize : undefined
  }
  return { logic: { kind: 'selector', mode: 'stack-size', stackSize } }
}
