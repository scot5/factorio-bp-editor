import { z } from 'zod'
import { signalTag } from '../analysis/circuits'
import {
  holds,
  modelIndex,
  networkIndex,
  valueOf,
  valuesAt,
  type EntityRef,
  type SignalAt,
  type SimCondition
} from './conditions'
import type { CircuitGraph } from './graph'
import { EntityRefSchema, INT32, SignalAtSchema, STATE_KINDS } from './scenario'
import type { SimState } from './session'
import { vecEqual } from './signals'
import { trainEventText, type TrainEvent } from './trains'
import type { SignalId } from './types'

/**
 * Breakpoints (docs/spec/09-circuit-debugger.md § Breakpoints): conditions
 * checked after every tick, with hit counts and tracepoints. The counts live
 * in `SimState.bp`, so stepping back rewinds them.
 */

export type BreakCondition =
  | Extract<SimCondition, { kind: 'compare' | 'state' }>
  /** Any change since the tick before. */
  | { kind: 'changed'; value: SignalAt }
  | { kind: 'crosses'; value: SignalAt; direction: 'up' | 'down' | 'either'; threshold: number }
  /** A train event in the tick (§ Trains), of one train or station when given. */
  | {
      kind: 'train'
      event: 'sets-off' | 'held' | 'arrives' | 'leaves'
      train?: number
      station?: string
    }
  | { kind: 'all' | 'any'; of: BreakCondition[] }

export type HitMode = 'every' | 'nth' | 'from' | 'multiple'

export interface Breakpoint {
  id: string
  enabled: boolean
  label?: string
  when: BreakCondition
  /** Default: every hit. */
  hit?: { mode: HitMode; n: number }
  /** Tracepoint: log this message (with `{[item=…]}` placeholders) and do not pause. */
  log?: string
}

/** Hit counts by breakpoint id. */
export type HitCounts = ReadonlyMap<string, number>

/** A breakpoint that fired on a tick: it pauses the run, or (a tracepoint) logs a line. */
export interface BreakHit {
  id: string
  tick: number
  /** Why, as rich text: "[item=iron-plate] on red network #4 crossed 1000 upwards: 950 → 1010". */
  reason: string
  /** A tracepoint's message with its placeholders filled in. */
  log?: string
  /** Entities (`entity_number`) and networks (indexes) involved, for the canvas highlight. */
  entities: number[]
  nets: number[]
}

/** Tracepoint lines kept (§ Breakpoints). */
export const MAX_LOG_LINES = 10_000

// --- Schema -----------------------------------------------------------------

const MAX_BREAKPOINTS = 1000

export const BreakConditionSchema: z.ZodType<BreakCondition> = z.lazy(() =>
  z.union([
    z.object({ kind: z.literal('changed'), value: SignalAtSchema }),
    z.object({
      kind: z.literal('crosses'),
      value: SignalAtSchema,
      direction: z.enum(['up', 'down', 'either']),
      threshold: INT32
    }),
    z.object({
      kind: z.literal('train'),
      event: z.enum(['sets-off', 'held', 'arrives', 'leaves']),
      train: z.int().positive().optional(),
      station: z.string().max(500).optional()
    }),
    z.object({ kind: z.enum(['all', 'any']), of: z.array(BreakConditionSchema).max(100) }),
    z.object({
      kind: z.literal('state'),
      entity: EntityRefSchema,
      state: z.enum(STATE_KINDS),
      to: z.boolean().optional()
    }),
    z.object({
      kind: z.literal('compare'),
      left: SignalAtSchema,
      op: z.enum(['<', '>', '=', '≠', '≤', '≥']),
      right: z.union([INT32, SignalAtSchema])
    })
  ])
)

export const BreakpointSchema: z.ZodType<Breakpoint> = z.object({
  id: z.string().min(1).max(100),
  enabled: z.boolean(),
  label: z.string().max(500).optional(),
  when: BreakConditionSchema,
  hit: z
    .object({
      mode: z.enum(['every', 'nth', 'from', 'multiple']),
      n: z
        .int()
        .min(1)
        .max(2 ** 31 - 1)
    })
    .optional(),
  log: z.string().max(2000).optional()
})

/** Validates untrusted JSON as a list of breakpoints. */
export function parseBreakpoints(
  value: unknown
): { ok: true; breakpoints: Breakpoint[] } | { ok: false; message: string } {
  const result = z.array(BreakpointSchema).max(MAX_BREAKPOINTS).safeParse(value)
  if (result.success) return { ok: true, breakpoints: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue
      ? `${issue.path.join('.') || 'breakpoints'}: ${issue.message}`
      : 'Invalid breakpoints'
  }
}

// --- Evaluation -------------------------------------------------------------

/** The tick before and the tick just run. */
interface Step {
  graph: CircuitGraph
  prev: SimState
  next: SimState
}

function crossed(
  c: Extract<BreakCondition, { kind: 'crosses' }>,
  before: number,
  after: number
): boolean {
  const up = before < c.threshold && after >= c.threshold
  const down = before > c.threshold && after <= c.threshold
  if (c.direction === 'up') return up
  if (c.direction === 'down') return down
  return up || down
}

function changed(value: SignalAt, { graph, prev, next }: Step): boolean {
  if (typeof value.signal !== 'string')
    return valueOf(value, graph, prev) !== valueOf(value, graph, next)
  const a = valuesAt(value.at, graph, prev)
  const b = valuesAt(value.at, graph, next)
  return a !== undefined && b !== undefined && !vecEqual(a, b)
}

/** The tick's train events a `train` condition matches. */
function trainEvents(
  c: Extract<BreakCondition, { kind: 'train' }>,
  events: readonly TrainEvent[]
): TrainEvent[] {
  return events.filter(
    (e) =>
      e.event === c.event &&
      (c.train === undefined || e.train === c.train) &&
      (c.station === undefined || e.station === c.station)
  )
}

/** Whether a condition hits on the step `prev` → `next`. Unbound references never hit. */
export function conditionHits(c: BreakCondition, s: Step): boolean {
  switch (c.kind) {
    case 'compare':
    case 'state':
      return holds(c, s.graph, s.next)
    case 'changed':
      return changed(c.value, s)
    case 'crosses':
      return crossed(c, valueOf(c.value, s.graph, s.prev), valueOf(c.value, s.graph, s.next))
    case 'train':
      return trainEvents(c, s.next.events).length > 0
    case 'all':
      return c.of.length > 0 && c.of.every((x) => conditionHits(x, s))
    case 'any':
      return c.of.some((x) => conditionHits(x, s))
  }
}

/** Whether the `count`-th hit fires under a hit mode. */
export function fires(hit: Breakpoint['hit'], count: number): boolean {
  if (!hit) return true
  switch (hit.mode) {
    case 'every':
      return true
    case 'nth':
      return count === hit.n
    case 'from':
      return count >= hit.n
    case 'multiple':
      return count % hit.n === 0
  }
}

export interface Evaluated {
  /** The counts after this tick; the same map when nothing hit. */
  counts: HitCounts
  /** Breakpoints that fired, with their reasons (only when `report`). */
  hits: BreakHit[]
}

const NO_COUNTS: HitCounts = new Map()

/**
 * Checks the breakpoints after the tick `prev` → `next`. Every breakpoint
 * counts its hits; only enabled ones fire, so switching one off and on does
 * not change the counts a replay finds. With `report` false (a replay) only
 * the counts are kept up to date.
 */
export function evaluateBreakpoints(
  breakpoints: readonly Breakpoint[],
  graph: CircuitGraph,
  prev: SimState,
  next: SimState,
  report = true
): Evaluated {
  const counts = prev.bp ?? NO_COUNTS
  let out: Map<string, number> | undefined
  const hits: BreakHit[] = []
  const s: Step = { graph, prev, next }
  for (const bp of breakpoints) {
    if (!conditionHits(bp.when, s)) continue
    out ??= new Map(counts)
    const count = (out.get(bp.id) ?? 0) + 1
    out.set(bp.id, count)
    if (report && bp.enabled && fires(bp.hit, count)) hits.push(hitOf(bp, s))
  }
  return { counts: out ?? counts, hits }
}

function hitOf(bp: Breakpoint, s: Step): BreakHit {
  const { entities, nets } = involved(bp.when, s.graph)
  const reason = describeHit(bp.when, s)
  return {
    id: bp.id,
    tick: s.next.tick,
    reason: bp.label ? `${bp.label}: ${reason}` : reason,
    ...(bp.log === undefined ? {} : { log: formatLog(bp.log, bp.when, s) }),
    entities,
    nets
  }
}

// --- Text -------------------------------------------------------------------

const fmt = (n: number): string => n.toLocaleString('en')

function signalText(signal: SignalAt['signal']): string {
  if (signal === 'anything') return 'Anything'
  if (signal === 'everything') return 'Everything'
  return signalTag(signal)
}

/** Entity names for texts: the graph's prototype names, or a lookup (the UI's display names). */
export type EntityNames = CircuitGraph | ((entity: number) => string | undefined)

function nameOf(names: EntityNames | undefined, entity: number): string | undefined {
  if (typeof names === 'function') return names(entity)
  const m = names?.modelOf.get(entity)
  return m === undefined ? undefined : names?.models[m]?.name
}

function entityText(ref: EntityRef, names: EntityNames | undefined): string {
  if (!('entity' in ref)) return `slot “${ref.slot}”`
  const name = nameOf(names, ref.entity)
  return name ? `${name} #${ref.entity}` : `#${ref.entity}`
}

/** Where a `SignalAt` reads: "red network #4", "decider-combinator #2 output", "#3 red input". */
export function placeText(at: SignalAt['at'], names?: EntityNames): string {
  const graph = typeof names === 'function' ? undefined : names
  if ('network' in at) {
    const n = graph ? networkIndex(graph, at.network) : undefined
    const net = n === undefined ? undefined : graph?.networks[n]
    if (net) return `${net.color} network #${net.displayId}`
    return `the network at ${entityText(at.network.entity, names)} connector ${at.network.connector}`
  }
  const wires = at.side === 'input' && at.wires !== 'both' ? `${at.wires} ` : ''
  return `${entityText(at.entity, names)} ${wires}${at.side}`
}

const DIRECTIONS: Readonly<Record<'up' | 'down' | 'either', string>> = {
  up: ' upwards',
  down: ' downwards',
  either: ''
}

function trainText(c: Extract<BreakCondition, { kind: 'train' }>): string {
  const train = c.train === undefined ? '' : ' #' + String(c.train)
  const station = c.station ? ' at ' + c.station : ''
  return `train ${c.event}${train}${station}`
}

/** A condition as text, without values: for the Breakpoints list. */
export function conditionText(c: BreakCondition, graph?: EntityNames): string {
  switch (c.kind) {
    case 'compare': {
      const right =
        typeof c.right === 'number'
          ? fmt(c.right)
          : `${signalText(c.right.signal)} on ${placeText(c.right.at, graph)}`
      return `${signalText(c.left.signal)} on ${placeText(c.left.at, graph)} ${c.op} ${right}`
    }
    case 'changed':
      return `${signalText(c.value.signal)} on ${placeText(c.value.at, graph)} changes`
    case 'crosses':
      return `${signalText(c.value.signal)} on ${placeText(c.value.at, graph)} crosses ${fmt(c.threshold)}${DIRECTIONS[c.direction]}`
    case 'state': {
      const to = c.to === undefined ? '' : ' is ' + String(c.to)
      return `${entityText(c.entity, graph)} ${c.state}${to}`
    }
    case 'train':
      return trainText(c)
    case 'all':
    case 'any':
      return c.of
        .map((x) => `(${conditionText(x, graph)})`)
        .join(c.kind === 'all' ? ' and ' : ' or ')
  }
}

function describeHit(c: BreakCondition, s: Step): string {
  const { graph, prev, next } = s
  switch (c.kind) {
    case 'compare': {
      if (typeof c.left.signal !== 'string')
        return `${conditionText(c, graph)}: ${fmt(valueOf(c.left, graph, next))}`
      return conditionText(c, graph)
    }
    case 'changed': {
      if (typeof c.value.signal === 'string')
        return `Signals on ${placeText(c.value.at, graph)} changed`
      const before = valueOf(c.value, graph, prev)
      const after = valueOf(c.value, graph, next)
      return `${signalText(c.value.signal)} on ${placeText(c.value.at, graph)} changed: ${fmt(before)} → ${fmt(after)}`
    }
    case 'crosses': {
      const before = valueOf(c.value, graph, prev)
      const after = valueOf(c.value, graph, next)
      const dir = after > before ? 'upwards' : 'downwards'
      return `${signalText(c.value.signal)} on ${placeText(c.value.at, graph)} crossed ${fmt(c.threshold)} ${dir}: ${fmt(before)} → ${fmt(after)}`
    }
    case 'state': {
      const m = modelIndex(graph, c.entity)
      const value = m === undefined ? undefined : next.states[m]?.[c.state]
      return `${entityText(c.entity, graph)} ${c.state}: ${JSON.stringify(value ?? false)}`
    }
    case 'train':
      return trainEvents(c, next.events).map(trainEventText).join('; ')
    case 'all':
      return c.of.map((x) => describeHit(x, s)).join('; ')
    case 'any':
      return c.of
        .filter((x) => conditionHits(x, s))
        .map((x) => describeHit(x, s))
        .join('; ')
  }
}

/** The places a condition reads, in order. */
function places(c: BreakCondition): SignalAt['at'][] {
  switch (c.kind) {
    case 'compare':
      return typeof c.right === 'number' ? [c.left.at] : [c.left.at, c.right.at]
    case 'changed':
    case 'crosses':
      return [c.value.at]
    case 'state':
      return [{ entity: c.entity, side: 'output', wires: 'both' }]
    case 'train':
      return []
    case 'all':
    case 'any':
      return c.of.flatMap(places)
  }
}

/** The entities and networks a condition reads, for the canvas highlight. */
export function involved(
  c: BreakCondition,
  graph: CircuitGraph
): { entities: number[]; nets: number[] } {
  const entities = new Set<number>()
  const nets = new Set<number>()
  for (const at of places(c)) {
    if ('network' in at) {
      const n = networkIndex(graph, at.network)
      if (n !== undefined) nets.add(n)
    } else if ('entity' in at.entity) {
      entities.add(at.entity.entity)
      for (const n of inputNets(at, graph)) nets.add(n)
    }
  }
  return { entities: [...entities], nets: [...nets] }
}

/** The networks an entity's input side reads (none for its output). */
function inputNets(at: Extract<SignalAt['at'], { side: string }>, graph: CircuitGraph): number[] {
  const m = modelIndex(graph, at.entity)
  const model = m === undefined ? undefined : graph.models[m]
  if (!model || at.side !== 'input') return []
  const out: number[] = []
  if (at.wires !== 'green' && model.input.red !== undefined) out.push(model.input.red)
  if (at.wires !== 'red' && model.input.green !== undefined) out.push(model.input.green)
  return out
}

const TAG_TYPES: Readonly<Record<string, string>> = {
  item: 'item',
  fluid: 'fluid',
  'virtual-signal': 'virtual',
  entity: 'entity',
  recipe: 'recipe',
  quality: 'quality',
  'space-location': 'space-location'
}

const PLACEHOLDER = /\{\[([a-z-]+)=([\w.-]+)(?:,quality=([\w.-]+))?\]\}/g

/**
 * A tracepoint's message: each `{[item=iron-plate]}` becomes that signal's
 * value at the first place the condition reads.
 */
export function formatLog(message: string, c: BreakCondition, s: Step): string {
  const at = places(c)[0]
  return message.replaceAll(PLACEHOLDER, (whole, tag: string, name: string, quality?: string) => {
    const type = TAG_TYPES[tag]
    if (!type || !at) return whole
    const signal: SignalId = { type, name, ...(quality ? { quality } : {}) }
    return fmt(valueOf({ signal, at }, s.graph, s.next))
  })
}

/** Whether every entity and network a breakpoint names exists in the graph. */
export function breakpointBound(bp: Breakpoint, graph: CircuitGraph): boolean {
  return refsBound(bp.when, graph)
}

function refsBound(c: BreakCondition, graph: CircuitGraph): boolean {
  if (c.kind === 'all' || c.kind === 'any') return c.of.every((x) => refsBound(x, graph))
  return places(c).every((at) =>
    'network' in at
      ? networkIndex(graph, at.network) !== undefined
      : modelIndex(graph, at.entity) !== undefined
  )
}
