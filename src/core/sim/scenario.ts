import { z } from 'zod'
import {
  holds,
  modelIndex,
  networkIndex,
  type EntityRef,
  type NetworkRef,
  type SimCondition
} from './conditions'
import type { CircuitGraph } from './graph'
import { add, toInt32 } from './int32'
import { COMPUTED, READING_KINDS, type ReadingKind } from './readings'
import type { SimState } from './session'
import { VecBuilder, type SignalTable } from './signals'
import { bindTrains, type BoundTrains } from './trains'
import { EMPTY_VEC, type SignalId, type SignalValue, type SignalVec } from './types'

/**
 * Scenarios: the world around the circuits for one debug run
 * (docs/spec/09-circuit-debugger.md § Scenarios). JSON, validated with Zod
 * (imported scenarios are untrusted), then bound to a compiled graph.
 */

export const INT32 = z.int().min(-2147483648).max(2147483647)
const TICK = z
  .int()
  .nonnegative()
  .max(2 ** 31 - 1)
const NAME = z.string().min(1).max(200)
const MAX_LIST = 10_000

export const SignalIdSchema = z.object({
  type: NAME,
  name: NAME,
  quality: NAME.optional()
})

const SignalValueSchema = z.object({ signal: SignalIdSchema, count: INT32 })
const Signals = z.array(SignalValueSchema).max(MAX_LIST)

export const EntityRefSchema = z.union([
  z.object({ entity: z.int().positive() }),
  z.object({ slot: z.string().min(1).max(100) })
])

export const NetworkRefSchema = z.object({
  entity: EntityRefSchema,
  connector: z.int().min(1).max(4)
})

export const SignalAtSchema = z.object({
  signal: z.union([SignalIdSchema, z.literal('anything'), z.literal('everything')]),
  at: z.union([
    z.object({ network: NetworkRefSchema }),
    z.object({
      entity: EntityRefSchema,
      side: z.enum(['input', 'output']),
      wires: z.enum(['red', 'green', 'both'])
    })
  ])
})

/** Every `EntityState` field, for conditions on entity state. */
export const STATE_KINDS = [
  'enabled',
  'logistic',
  'on',
  'colorSignal',
  'color',
  'closed',
  'gateOpen',
  'filters',
  'filter',
  'stackSize',
  'recipe',
  'message',
  'playing',
  'pitch',
  'inputPriority',
  'outputPriority',
  'harvest',
  'plant',
  'ignoreUnlisted',
  'priorities',
  'trainLimit',
  'stopPriority'
] as const

export const SimConditionSchema: z.ZodType<SimCondition> = z.lazy(() =>
  z.union([
    z.object({
      kind: z.literal('compare'),
      left: SignalAtSchema,
      op: z.enum(['<', '>', '=', '≠', '≤', '≥']),
      right: z.union([INT32, SignalAtSchema])
    }),
    z.object({
      kind: z.literal('state'),
      entity: EntityRefSchema,
      state: z.enum(STATE_KINDS),
      to: z.boolean().optional()
    }),
    z.object({ kind: z.enum(['all', 'any']), of: z.array(SimConditionSchema).max(100) })
  ])
)

const Frames = z.array(z.object({ tick: TICK, signals: Signals })).max(MAX_LIST)

const TrackSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('constant'), signals: Signals }),
  z.object({
    kind: z.literal('keyframes'),
    frames: Frames,
    interpolate: z.enum(['hold', 'linear'])
  }),
  z.object({
    kind: z.literal('periodic'),
    period: z
      .int()
      .positive()
      .max(2 ** 31 - 1),
    frames: Frames
  }),
  z.object({ kind: z.literal('pulse'), ticks: z.array(TICK).max(MAX_LIST), signals: Signals }),
  z.object({
    kind: z.literal('rate'),
    start: Signals,
    perTick: Signals,
    while: SimConditionSchema.optional(),
    min: INT32.optional(),
    max: INT32.optional()
  })
])

export type Track = z.infer<typeof TrackSchema>

/** The blueprint's `CircuitCondition` shape, as train wait conditions use it. */
export const SignalConditionSchema = z.object({
  first_signal: SignalIdSchema.optional(),
  comparator: z.enum(['<', '>', '=', '≥', '>=', '≤', '<=', '≠', '!=']).optional(),
  constant: INT32.optional(),
  second_signal: SignalIdSchema.optional()
})

export const LeaveConditionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('time'), ticks: TICK }),
    z.object({ kind: z.literal('inactivity'), ticks: TICK }),
    z.object({ kind: z.literal('full') }),
    z.object({ kind: z.literal('empty') }),
    z.object({ kind: z.literal('item'), condition: SignalConditionSchema }),
    z.object({ kind: z.literal('fluid'), condition: SignalConditionSchema }),
    z.object({ kind: z.literal('circuit'), condition: SignalConditionSchema }),
    z.object({ kind: z.literal('manual') })
  ])
  .and(z.object({ compare_type: z.enum(['and', 'or']).optional() }))

/**
 * A value set by hand (§ Overrides): from `tick` on, a reading's value is
 * `signals` instead of its sources' (or signals are added to a network),
 * until a later event for the same target with `signals: null` clears it.
 */
/** A train id: what a stop outputs on its stopped-train signal, so a positive int32. */
const TRAIN_ID = z.int().positive().max(2147483647)

export const OverrideSchema = z
  .object({
    tick: TICK,
    target: z.union([
      z.object({ entity: EntityRefSchema, reading: z.enum(READING_KINDS) }),
      z.object({ network: NetworkRefSchema }),
      /** A click on Leave: the train's `manual` leave condition holds from `tick` (§ Trains). */
      z.object({ leave: TRAIN_ID })
    ]),
    signals: Signals.nullable()
  })
  // A Leave click carries no signals.
  .refine((o) => !('leave' in o.target) || o.signals === null, {
    message: 'a Leave override has signals: null',
    path: ['signals']
  })

export type Override = z.infer<typeof OverrideSchema>

/** Validates an untrusted override (from the UI or the agent). */
export function parseOverride(
  value: unknown
): { ok: true; override: Override } | { ok: false; message: string } {
  const result = OverrideSchema.safeParse(value)
  if (result.success) return { ok: true, override: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue ? `${issue.path.join('.') || 'override'}: ${issue.message}` : 'Invalid override'
  }
}

export const ScenarioSchema = z.object({
  version: z.literal(1),
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(2000).optional(),
  seed: INT32,
  end: z
    .int()
    .positive()
    .max(2 ** 31 - 1)
    .optional(),
  /** The surface's day for the selector combinator's time mode: day length and the day tick at tick 0. */
  surface: z
    .object({
      dayLength: z
        .int()
        .positive()
        .max(2 ** 31 - 1),
      dayTick: TICK.default(0)
    })
    .optional(),
  /** The shared scenario this one was applied from (§ Scenario library). */
  from: z.string().max(100).optional(),
  slots: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().max(100),
        match: z.object({
          station: z.string().max(500).optional(),
          name: NAME.optional(),
          type: NAME.optional()
        })
      })
    )
    .max(1000)
    .optional(),
  sources: z
    .array(
      z.object({ target: EntityRefSchema, reading: z.enum(READING_KINDS), track: TrackSchema })
    )
    .max(MAX_LIST)
    .default([]),
  injections: z
    .array(z.object({ network: NetworkRefSchema, track: TrackSchema }))
    .max(MAX_LIST)
    .default([]),
  /** Values set by hand and saved (§ Overrides), in tick order. */
  overrides: z.array(OverrideSchema).max(MAX_LIST).default([]),
  trains: z
    .array(
      z.object({
        id: TRAIN_ID,
        name: z.string().max(200).optional(),
        cargo: Signals,
        /** Total cargo for the `full` leave condition. */
        capacity: z.int().positive().max(2147483647).optional()
      })
    )
    .max(1000)
    .default([]),
  arrivals: z
    .array(
      z.object({
        train: TRAIN_ID,
        station: z.string().max(500),
        stop: EntityRefSchema.optional(),
        tick: TICK,
        travel: TICK.default(0),
        /**
         * After waiting for the stop to free up: ticks until it moves into the
         * stop's block (at least 1; the entry signal is green meanwhile).
         */
        approach: z
          .int()
          .positive()
          .max(2 ** 31 - 1)
          .default(10),
        /** "Starts entering station": ticks before it stops that it passes the entry signal. */
        entering: TICK.default(10),
        leave: z.array(LeaveConditionSchema).max(100),
        load: z
          .object({ perTick: Signals, min: INT32.optional(), max: INT32.optional() })
          .optional()
      })
    )
    .max(MAX_LIST)
    .default([]),
  /** Entry signals chosen for stops, replacing the guessed one; `null` for none. */
  entrySignals: z
    .array(z.object({ stop: EntityRefSchema, signal: EntityRefSchema.nullable() }))
    .max(1000)
    .default([])
})

export type Scenario = z.infer<typeof ScenarioSchema>

/** Validates untrusted JSON as a scenario. */
export function parseScenario(
  value: unknown
): { ok: true; scenario: Scenario } | { ok: false; message: string } {
  const result = ScenarioSchema.safeParse(value)
  if (result.success) return { ok: true, scenario: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue ? `${issue.path.join('.') || 'scenario'}: ${issue.message}` : 'Invalid scenario'
  }
}

// --- Binding --------------------------------------------------------------

export type BoundTrack =
  | { kind: 'constant'; value: SignalVec }
  | { kind: 'keyframes'; frames: { tick: number; value: SignalVec }[]; linear: boolean }
  | { kind: 'periodic'; period: number; frames: { tick: number; value: SignalVec }[] }
  | { kind: 'pulse'; ticks: ReadonlySet<number>; value: SignalVec }
  | {
      kind: 'rate'
      start: SignalVec
      perTick: SignalVec
      while?: SimCondition
      min?: number
      max?: number
    }

export interface BoundSource {
  /** Its index in the scenario's `sources`, so its value can follow it across a rebind. */
  index: number
  model: number
  kind: ReadingKind
  track: BoundTrack
}

export interface BoundInjection {
  net: number
  track: BoundTrack
}

/** A reading's overrides: from each event's tick, its value (null: back to its sources). */
export interface BoundOverride {
  model: number
  kind: ReadingKind
  events: { tick: number; value: SignalVec | null }[]
}

/** The scenario as `step` uses it: references resolved to graph indexes. */
export interface StepInputs {
  sources: readonly BoundSource[]
  injections: readonly BoundInjection[]
  overrides: readonly BoundOverride[]
  surface?: { dayLength: number; dayTick: number }
  /** The scenario's trains and arrivals, when it has any. */
  trains?: BoundTrains
  /** Models with a source: they run every tick. */
  due: readonly number[]
  /** Networks with an injection: summed again every tick. */
  injected: readonly number[]
}

export const NO_INPUTS: StepInputs = {
  sources: [],
  injections: [],
  overrides: [],
  due: [],
  injected: []
}

/** A part of the scenario that names something this blueprint does not have. */
export interface Unbound {
  part: 'source' | 'injection' | 'override' | 'arrival'
  index: number
  reason: 'slot' | 'no-entity' | 'no-reading' | 'no-network' | 'no-train' | 'no-stop'
}

/** A reading of a simulated entity that has no source (the Debug tool window marks it "no source"). */
export interface NoSource {
  entity: number
  reading: ReadingKind
}

export interface BoundScenario {
  inputs: StepInputs
  unbound: Unbound[]
  noSource: NoSource[]
}

function vecOf(values: readonly SignalValue[], signals: SignalTable): SignalVec {
  const b = new VecBuilder()
  for (const v of values) b.add(signals.intern(v.signal), v.count)
  return b.build()
}

function bindTrack(track: Track, signals: SignalTable): BoundTrack {
  const frames = (
    list: readonly { tick: number; signals: SignalValue[] }[]
  ): { tick: number; value: SignalVec }[] =>
    [...list]
      .sort((a, b) => a.tick - b.tick)
      .map((f) => ({ tick: f.tick, value: vecOf(f.signals, signals) }))
  switch (track.kind) {
    case 'constant':
      return { kind: 'constant', value: vecOf(track.signals, signals) }
    case 'keyframes':
      return {
        kind: 'keyframes',
        frames: frames(track.frames),
        linear: track.interpolate === 'linear'
      }
    case 'periodic':
      return {
        kind: 'periodic',
        period: track.period,
        frames: frames(track.frames.filter((f) => f.tick < track.period))
      }
    case 'pulse':
      return { kind: 'pulse', ticks: new Set(track.ticks), value: vecOf(track.signals, signals) }
    case 'rate':
      return {
        kind: 'rate',
        start: vecOf(track.start, signals),
        perTick: vecOf(track.perTick, signals),
        ...(track.while ? { while: track.while } : {}),
        ...(track.min === undefined ? {} : { min: track.min }),
        ...(track.max === undefined ? {} : { max: track.max })
      }
  }
}

/** Readings a model has: its reading definitions, plus the logistic condition's input. */
export function readingsOf(graph: CircuitGraph, m: number): ReadingKind[] {
  const logic = graph.models[m]!.logic
  if (logic.kind !== 'entity') return []
  const kinds = logic.readings.map((r) => r.kind)
  if (logic.logistic) kinds.push('logistic-condition')
  return kinds
}

/**
 * The one signal each of a model's readings outputs on, where its settings
 * choose one (a stop's train count on `trains_count_signal`, `signal-C` by
 * default): a source's values are summed onto it, so forms ask only for a value.
 */
export function readingSignalsOf(
  graph: CircuitGraph,
  m: number
): Partial<Record<ReadingKind, SignalId>> {
  const logic = graph.models[m]!.logic
  const out: Partial<Record<ReadingKind, SignalId>> = {}
  if (logic.kind !== 'entity') return out
  for (const r of logic.readings)
    if (r.signals.length === 1) out[r.kind] = graph.signals.signal(r.signals[0]!)
  return out
}

function bindSources(scenario: Scenario, graph: CircuitGraph, unbound: Unbound[]): BoundSource[] {
  const sources: BoundSource[] = []
  for (const [index, s] of scenario.sources.entries()) {
    if (!('entity' in s.target)) {
      unbound.push({ part: 'source', index, reason: 'slot' })
      continue
    }
    const m = modelIndex(graph, s.target)
    if (m === undefined) unbound.push({ part: 'source', index, reason: 'no-entity' })
    else if (!readingsOf(graph, m).includes(s.reading))
      unbound.push({ part: 'source', index, reason: 'no-reading' })
    else
      sources.push({ index, model: m, kind: s.reading, track: bindTrack(s.track, graph.signals) })
  }
  return sources
}

/**
 * Resolves a scenario's references against a compiled graph. Parts that
 * name a slot, or an entity, reading or network this blueprint does not
 * have, are listed as unbound and skipped.
 */
export function bindScenario(scenario: Scenario, graph: CircuitGraph): BoundScenario {
  const unbound: Unbound[] = []
  const sources = bindSources(scenario, graph, unbound)
  const injections = bindInjections(scenario, graph, unbound)
  const manual = bindOverrides(scenario.overrides, graph, unbound)
  const allInjections = [...injections, ...manual.injections]
  const trains = bindTrains(
    scenario.trains,
    scenario.arrivals,
    manual.leaves,
    scenario.entrySignals,
    graph,
    (index, reason) => unbound.push({ part: 'arrival', index, reason })
  )
  return {
    inputs: {
      sources,
      injections: allInjections,
      overrides: manual.overrides,
      ...(scenario.surface ? { surface: scenario.surface } : {}),
      ...(trains ? { trains } : {}),
      due: [
        ...new Set([
          ...[...sources, ...manual.overrides].map((s) => s.model),
          ...(trains?.due ?? [])
        ])
      ].sort((a, b) => a - b),
      injected: [...new Set(allInjections.map((i) => i.net))].sort((a, b) => a - b)
    },
    unbound,
    noSource: withoutSource(graph, sources)
  }
}

function bindInjections(
  scenario: Scenario,
  graph: CircuitGraph,
  unbound: Unbound[]
): BoundInjection[] {
  const injections: BoundInjection[] = []
  for (const [index, inj] of scenario.injections.entries()) {
    const net = networkIndex(graph, inj.network)
    if (!('entity' in inj.network.entity))
      unbound.push({ part: 'injection', index, reason: 'slot' })
    else if (net === undefined) unbound.push({ part: 'injection', index, reason: 'no-network' })
    else injections.push({ net, track: bindTrack(inj.track, graph.signals) })
  }
  return injections
}

/** Override events per target, in tick order; a later event at the same tick wins. */
function overrideGroups(
  overrides: readonly Override[]
): Map<string, { target: Override['target']; index: number; events: Override[] }> {
  const groups = new Map<
    string,
    { target: Override['target']; index: number; events: Override[] }
  >()
  for (const [index, o] of overrides.entries()) {
    const key = JSON.stringify(o.target)
    const group = groups.get(key) ?? { target: o.target, index, events: [] }
    group.events.push(o)
    groups.set(key, group)
  }
  for (const g of groups.values()) g.events.sort((a, b) => a.tick - b.tick)
  return groups
}

/**
 * Binds overrides: a reading's events replace its sources' value; a
 * network's become an injection that holds each event's signals (nothing
 * once cleared).
 */
function bindOverrides(
  list: readonly Override[],
  graph: CircuitGraph,
  unbound: Unbound[]
): {
  overrides: BoundOverride[]
  injections: BoundInjection[]
  leaves: { tick: number; train: number }[]
} {
  const overrides: BoundOverride[] = []
  const injections: BoundInjection[] = []
  const leaves: { tick: number; train: number }[] = []
  for (const { target, index, events } of overrideGroups(list).values()) {
    if ('leave' in target) {
      for (const e of events) leaves.push({ tick: e.tick, train: target.leave })
      continue
    }
    const bound = events.map((e) => ({
      tick: e.tick,
      value: e.signals === null ? null : vecOf(e.signals, graph.signals)
    }))
    const result =
      'network' in target
        ? bindNetworkOverride(target.network, bound, graph)
        : bindReadingOverride(target, bound, graph)
    if ('reason' in result) unbound.push({ part: 'override', index, reason: result.reason })
    else if ('net' in result) injections.push(result)
    else overrides.push(result)
  }
  return { overrides, injections, leaves }
}

type OverrideEvents = { tick: number; value: SignalVec | null }[]

/** A network's override events as an injection that holds each one's signals. */
function bindNetworkOverride(
  ref: NetworkRef,
  events: OverrideEvents,
  graph: CircuitGraph
): BoundInjection | { reason: Unbound['reason'] } {
  const net = networkIndex(graph, ref)
  if (net === undefined) return { reason: 'no-network' }
  const frames = events.map((e) => ({ tick: e.tick, value: e.value ?? EMPTY_VEC }))
  return { net, track: { kind: 'keyframes', frames, linear: false } }
}

function bindReadingOverride(
  target: { entity: EntityRef; reading: ReadingKind },
  events: OverrideEvents,
  graph: CircuitGraph
): BoundOverride | { reason: Unbound['reason'] } {
  const m = modelIndex(graph, target.entity)
  if (m === undefined) return { reason: 'no-entity' }
  if (!readingsOf(graph, m).includes(target.reading)) return { reason: 'no-reading' }
  return { model: m, kind: target.reading, events }
}

/** An override's value in tick `t`: undefined when none is in force. */
export function overrideAt(o: BoundOverride, t: number): SignalVec | undefined {
  const i = frameAt(o.events, t)
  return i < 0 ? undefined : (o.events[i]!.value ?? undefined)
}

/** Readings of simulated entities that no source feeds and the simulator does not compute. */
function withoutSource(graph: CircuitGraph, sources: readonly BoundSource[]): NoSource[] {
  const sourced = new Set(sources.map((s) => `${s.model}:${s.kind}`))
  const needsSource = (m: number, kind: ReadingKind): boolean =>
    !sourced.has(`${m}:${kind}`) && !COMPUTED.has(kind) && kind !== 'logistic-condition'
  return graph.models.flatMap((model, m) =>
    readingsOf(graph, m)
      .filter((kind) => needsSource(m, kind))
      .map((reading) => ({ entity: model.entity, reading }))
  )
}

// --- Tracks over time -------------------------------------------------------

/** The last frame at or before `t`, if any. */
function frameAt<T extends { tick: number }>(frames: readonly T[], t: number): number {
  let index = -1
  for (const [i, f] of frames.entries()) {
    if (f.tick > t) break
    index = i
  }
  return index
}

/** Linear interpolation, each value rounded toward zero. */
function lerp(
  a: { tick: number; value: SignalVec },
  b: { tick: number; value: SignalVec },
  t: number
): SignalVec {
  const out = new VecBuilder()
  const ids = new Set([...a.value.keys(), ...b.value.keys()])
  const f = (t - a.tick) / (b.tick - a.tick)
  for (const id of ids) {
    const v0 = a.value.get(id) ?? 0
    const v1 = b.value.get(id) ?? 0
    out.add(id, toInt32(Math.trunc(v0 + (v1 - v0) * f)))
  }
  return out.build()
}

function keyframesAt(track: Extract<BoundTrack, { kind: 'keyframes' }>, t: number): SignalVec {
  const i = frameAt(track.frames, t)
  if (i < 0) return EMPTY_VEC
  const next = track.frames[i + 1]
  return track.linear && next ? lerp(track.frames[i]!, next, t) : track.frames[i]!.value
}

/** Within a period, the last frame at or before the tick, wrapping to the period's last frame. */
function periodicAt(track: Extract<BoundTrack, { kind: 'periodic' }>, t: number): SignalVec {
  if (track.frames.length === 0) return EMPTY_VEC
  const i = frameAt(track.frames, t % track.period)
  return (i < 0 ? track.frames.at(-1)! : track.frames[i]!).value
}

function clamp(v: number, min: number | undefined, max: number | undefined): number {
  if (min !== undefined && v < min) return min
  if (max !== undefined && v > max) return max
  return v
}

function rateStep(
  track: Extract<BoundTrack, { kind: 'rate' }>,
  before: SignalVec | undefined,
  active: boolean
): SignalVec {
  if (!before) {
    const start = new VecBuilder()
    for (const [id, v] of track.start) start.add(id, clamp(v, track.min, track.max))
    return start.build()
  }
  if (!active) return before
  const out = new VecBuilder()
  const ids = new Set([...before.keys(), ...track.perTick.keys()])
  for (const id of ids)
    out.add(id, clamp(add(before.get(id) ?? 0, track.perTick.get(id) ?? 0), track.min, track.max))
  return out.build()
}

/**
 * A track's value in tick `t`. A rate track changes from its value in the
 * last tick (`before`); its `while` condition reads the last tick's state,
 * so a reading and the state it depends on never form a loop in one tick.
 */
export function trackAt(
  track: BoundTrack,
  t: number,
  before: SignalVec | undefined,
  graph: CircuitGraph,
  last: SimState
): SignalVec {
  switch (track.kind) {
    case 'constant':
      return track.value
    case 'keyframes':
      return keyframesAt(track, t)
    case 'periodic':
      return periodicAt(track, t)
    case 'pulse':
      return track.ticks.has(t) ? track.value : EMPTY_VEC
    case 'rate':
      return rateStep(track, before, !track.while || holds(track.while, graph, last))
  }
}
