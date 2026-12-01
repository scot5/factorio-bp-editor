import { circuitBehaviour } from '../analysis/circuits'
import { networkSelection, record, type CircuitColor } from '../circuit/settings'
import type { BlueprintLayout, EntityLayout } from '../model/layout'
import { WireConnectorId, wireNetworks, type WireEnd } from '../model/wires'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { parseCombinator, type Logic, type NotSimulatedReason, type ParseContext } from './parse'
import { parseEntity, readsCircuit } from './entities'
import { SignalTable } from './signals'

/**
 * Compiles a blueprint layout into the circuit graph the simulator steps
 * (docs/spec/09-circuit-debugger.md § Tick model): its red and green
 * networks, and a model per simulated entity with the networks it reads and
 * writes.
 */

export interface NetworkDef {
  color: CircuitColor
  /** The lowest `(entity, connector)` end: the network's identity across edits. */
  anchor: WireEnd
  /** The number Analysis → Circuits shows (per colour, by size, then first member). */
  displayId: number
  /** Models that write to it. */
  writers: number[]
  /** Models that read it. */
  readers: number[]
}

/** The networks on an entity's red and green connectors of one side. */
export interface Sides {
  red?: number
  green?: number
}

export interface EntityModel {
  /** `entity_number`. */
  entity: number
  name: string
  /** Index in `blueprint.entities`. */
  layoutIndex: number
  input: Sides
  output: Sides
  logic: Logic
  /** Evaluated every tick, not only when its inputs change (random and time selectors). */
  everyTick: boolean
}

/** A train stop: a destination for the scenario's trains (§ Trains), wired or not. */
export interface StopDef {
  /** `entity_number`. */
  entity: number
  name: string
  /** The station name, rich text kept as written. */
  station: string
  /** Its model when it has circuit settings (enable, limit, priority, readings). */
  model?: number
  /** The saved `manual_trains_limit`; none means no limit. */
  manualLimit?: number
  /** The saved priority (50 by default). */
  priority: number
  /**
   * The rail signal a train passes as it enters the stop's block, guessed
   * from the layout: the nearest rail or chain signal facing the same way,
   * behind the stop on its line (§ Train stops). A scenario can choose another.
   */
  entrySignal?: number
}

export interface NotSimulated {
  entity: number
  name: string
  reason: NotSimulatedReason
}

export interface CircuitGraph {
  signals: SignalTable
  networks: readonly NetworkDef[]
  /** `"entity:connector"` → network index. */
  netAt: ReadonlyMap<string, number>
  /** By `entity_number`. */
  models: readonly EntityModel[]
  /** `entity_number` → model index. */
  modelOf: ReadonlyMap<number, number>
  /** Models evaluated every tick. */
  everyTick: readonly number[]
  /** Entities on a circuit network that are not simulated, by `entity_number`. */
  notSimulated: readonly NotSimulated[]
  /** Indexes of wires whose connectors are not known circuit connectors. */
  ignoredWires: readonly number[]
  /** The network of each wire, by its index in the blueprint's `wires`; -1 for copper and ignored wires. */
  wireNets: readonly number[]
  /** Train stops, by `entity_number`. */
  stops: readonly StopDef[]
  /** Rail and chain signals, by `entity_number` (entry signals are chosen from them). */
  railSignals: readonly number[]
}

export interface CompileOptions {
  /** The session's signal table; a new one when absent. */
  signals?: SignalTable
  db?: PrototypeDb | null
}

const endKey = (entity: number, connector: number): string => `${entity}:${connector}`

const compareEnds = (a: WireEnd, b: WireEnd): number =>
  a.entity - b.entity || a.connector - b.connector

/** The connectors a combinator reads and writes; others read and write on 1/2. */
const COMBINATOR_SIDES: Readonly<
  Record<string, { input?: [number, number]; output: [number, number] }>
> = {
  'constant-combinator': {
    output: [WireConnectorId.CircuitRed, WireConnectorId.CircuitGreen]
  },
  'arithmetic-combinator': {
    input: [WireConnectorId.CircuitRed, WireConnectorId.CircuitGreen],
    output: [WireConnectorId.CombinatorOutputRed, WireConnectorId.CombinatorOutputGreen]
  },
  'decider-combinator': {
    input: [WireConnectorId.CircuitRed, WireConnectorId.CircuitGreen],
    output: [WireConnectorId.CombinatorOutputRed, WireConnectorId.CombinatorOutputGreen]
  },
  'selector-combinator': {
    input: [WireConnectorId.CircuitRed, WireConnectorId.CircuitGreen],
    output: [WireConnectorId.CombinatorOutputRed, WireConnectorId.CombinatorOutputGreen]
  }
}

interface RawNetwork {
  color: CircuitColor
  ends: WireEnd[]
  /** Layout indexes of the entities on it, sorted. */
  members: number[]
}

function rawNetworks(
  layout: BlueprintLayout,
  layoutIndex: ReadonlyMap<number, number>
): RawNetwork[] {
  const out: RawNetwork[] = []
  for (const color of ['red', 'green'] as const) {
    const nets: RawNetwork[] = []
    for (const ends of wireNetworks(layout.wires, color)) {
      const members = new Set<number>()
      for (const end of ends) {
        const index = layoutIndex.get(end.entity)
        if (index !== undefined) members.add(index)
      }
      if (members.size === 0) continue
      nets.push({
        color,
        ends: [...ends].sort(compareEnds),
        members: [...members].sort((a, b) => a - b)
      })
    }
    // The same order as the circuit report (06 § 5), so the numbers match.
    nets.sort((a, b) => b.members.length - a.members.length || a.members[0]! - b.members[0]!)
    out.push(...nets)
  }
  return out
}

const sides = (
  netAt: ReadonlyMap<string, number>,
  entity: number,
  pair: readonly [number, number] | undefined
): Sides => {
  if (!pair) return {}
  const red = netAt.get(endKey(entity, pair[0]))
  const green = netAt.get(endKey(entity, pair[1]))
  return { ...(red === undefined ? {} : { red }), ...(green === undefined ? {} : { green }) }
}

/** Network definitions and the connector index, numbered as the circuit report does. */
function numberNetworks(raw: readonly RawNetwork[]): {
  networks: NetworkDef[]
  netAt: Map<string, number>
} {
  const netAt = new Map<string, number>()
  const displayIds = { red: 0, green: 0 }
  const networks = raw.map((n, i): NetworkDef => {
    for (const end of n.ends) netAt.set(endKey(end.entity, end.connector), i)
    return {
      color: n.color,
      anchor: n.ends[0]!,
      displayId: ++displayIds[n.color],
      writers: [],
      readers: []
    }
  })
  return { networks, netAt }
}

interface ModelContext {
  lookup: PrototypeLookup
  netAt: ReadonlyMap<string, number>
  parse: ParseContext
}

/** One entity's model; or why it is not simulated; or undefined when it is not on the circuit side. */
function buildModel(
  e: EntityLayout,
  ctx: ModelContext
): { model: EntityModel } | { skip: NotSimulated } | undefined {
  const { entity_number: entity, name } = e.entity
  const type = typeOf(ctx, name)
  const parsed = parseCombinator(type, record(e.entity['control_behavior']) ?? {}, ctx.parse)
  if (!parsed) return entityModel(e, type, ctx) ?? passive(e, type, ctx)
  if ('notSimulated' in parsed) return { skip: { entity, name, reason: parsed.notSimulated } }
  const pins = COMBINATOR_SIDES[type!]!
  const logic = parsed.logic
  return {
    model: {
      entity,
      name,
      layoutIndex: e.index,
      input: sides(ctx.netAt, entity, pins.input),
      output: sides(ctx.netAt, entity, pins.output),
      logic,
      everyTick: logic.kind === 'selector' && (logic.mode === 'random' || logic.mode === 'time')
    }
  }
}

const typeOf = (ctx: ModelContext, name: string): string | undefined => ctx.lookup(name)?.type

/**
 * An entity with circuit settings: it reads connectors 1/2 of the colours in
 * its `input_networks`. Only wired entities get one, except for a logistic
 * condition, which needs no wire.
 */
function entityModel(
  e: EntityLayout,
  type: string | undefined,
  ctx: ModelContext
): { model: EntityModel } | undefined {
  if (type === undefined) return undefined
  const logic = parseEntity(type, e.entity, ctx.parse)
  if (!logic) return undefined
  const { entity_number: entity, name } = e.entity
  if (!isWired(ctx, entity) && !logic.logistic) return undefined
  const cb = record(e.entity['control_behavior'])
  const nets = networkSelection(cb?.['input_networks'])
  const outNets = networkSelection(cb?.['output_networks'])
  const pins = sides(ctx.netAt, entity, ENTITY_PINS)
  const pick = (sel: { red: boolean; green: boolean }): Sides => ({
    ...(sel.red && pins.red !== undefined ? { red: pins.red } : {}),
    ...(sel.green && pins.green !== undefined ? { green: pins.green } : {})
  })
  return {
    model: {
      entity,
      name,
      layoutIndex: e.index,
      input: readsCircuit(logic) ? pick(nets) : {},
      // Readings go out on the colours in `output_networks`.
      output: logic.readings.length > 0 ? pick(outNets) : {},
      logic,
      everyTick: false
    }
  }
}

const ENTITY_PINS: readonly [number, number] = [
  WireConnectorId.CircuitRed,
  WireConnectorId.CircuitGreen
]

const isWired = (ctx: ModelContext, entity: number): boolean =>
  [1, 2, 3, 4].some((c) => ctx.netAt.has(endKey(entity, c)))

/** A wired entity without a model is listed when it does something on the circuit side. */
function passive(
  e: EntityLayout,
  type: string | undefined,
  ctx: ModelContext
): { skip: NotSimulated } | undefined {
  const { entity_number: entity, name } = e.entity
  if (!isWired(ctx, entity)) return undefined
  if (type === undefined) return { skip: { entity, name, reason: 'unknown-prototype' } }
  if (circuitBehaviour(e, type).lines.length > 0)
    return { skip: { entity, name, reason: 'unsupported-type' } }
  return undefined
}

/** Fills each network's readers and writers. */
function link(models: readonly EntityModel[], networks: NetworkDef[]): void {
  for (const [i, m] of models.entries()) {
    for (const n of [m.input.red, m.input.green]) if (n !== undefined) networks[n]!.readers.push(i)
    for (const n of [m.output.red, m.output.green])
      if (n !== undefined) networks[n]!.writers.push(i)
  }
}

export function compile(
  layout: BlueprintLayout,
  lookup: PrototypeLookup,
  options: CompileOptions = {}
): CircuitGraph {
  const signals = options.signals ?? new SignalTable()
  const layoutIndex = new Map<number, number>()
  for (const e of layout.entities) layoutIndex.set(e.entity.entity_number, e.index)
  const { networks, netAt } = numberNetworks(rawNetworks(layout, layoutIndex))

  const ctx: ModelContext = { lookup, netAt, parse: { signals, db: options.db ?? null } }
  const models: EntityModel[] = []
  const notSimulated: NotSimulated[] = []
  const entities = [...layout.entities].sort(
    (a, b) => a.entity.entity_number - b.entity.entity_number
  )
  for (const e of entities) {
    const result = buildModel(e, ctx)
    if (result && 'model' in result) models.push(result.model)
    else if (result) notSimulated.push(result.skip)
  }
  link(models, networks)

  const index = new Map(models.map((m, i) => [m.entity, i]))
  const signalLayouts = entities.filter((e) => RAIL_SIGNALS.has(typeOf(ctx, e.entity.name) ?? ''))
  const stops = entities.flatMap((e) =>
    typeOf(ctx, e.entity.name) === 'train-stop' ? [stopDef(e, index, signalLayouts)] : []
  )
  const railSignals = signalLayouts.map((e) => e.entity.entity_number)
  const everyTick = models.flatMap((m, i) => (m.everyTick ? [i] : []))
  const ignoredWires = layout.wires.filter((w) => w.color === null).map((w) => w.index)
  const wireCount = layout.wires.reduce((n, w) => Math.max(n, w.index + 1), 0)
  const wireNets = Array.from({ length: wireCount }, () => -1)
  for (const w of layout.wires)
    if (w.color !== null && w.color !== 'copper')
      wireNets[w.index] = netAt.get(endKey(w.a.entity, w.a.connector)) ?? -1
  return {
    signals,
    networks,
    netAt,
    models,
    modelOf: index,
    everyTick,
    notSimulated,
    ignoredWires,
    wireNets,
    stops,
    railSignals
  }
}

const RAIL_SIGNALS: ReadonlySet<string> = new Set(['rail-signal', 'rail-chain-signal'])

/** Travel direction per stop facing (16-way: 0/4/8/12 for N/E/S/W). */
const HEADINGS: Readonly<Record<number, readonly [number, number]>> = {
  0: [0, -1],
  4: [1, 0],
  8: [0, 1],
  12: [-1, 0]
}

/** How far a signal may sit beside the stop's line, in tiles (the stop is 2 tiles from the rail, a signal 1.5). */
const MAX_SIDE = 2.5

/**
 * The entry signal a stop most likely has (verify): of the signals facing
 * the stop's way, beside its line and behind it, the nearest. Diagonal stops
 * get none.
 */
function guessEntrySignal(
  stop: EntityLayout,
  signals: readonly EntityLayout[]
): number | undefined {
  const heading = HEADINGS[stop.direction]
  if (!heading) return undefined
  const [hx, hy] = heading
  const { x, y } = stop.entity.position
  let best: { entity: number; behind: number } | undefined
  for (const s of signals) {
    if (s.direction !== stop.direction) continue
    const dx = s.entity.position.x - x
    const dy = s.entity.position.y - y
    const behind = -(dx * hx + dy * hy)
    if (behind <= 0 || Math.abs(dx * hy - dy * hx) > MAX_SIDE) continue
    if (!best || behind < best.behind) best = { entity: s.entity.entity_number, behind }
  }
  return best?.entity
}

function stopDef(
  e: EntityLayout,
  modelOf: ReadonlyMap<number, number>,
  signals: readonly EntityLayout[]
): StopDef {
  const entry = guessEntrySignal(e, signals)
  const { entity_number: entity, name } = e.entity
  const limit = e.entity['manual_trains_limit']
  const priority = e.entity['priority']
  const model = modelOf.get(entity)
  return {
    entity,
    name,
    station: typeof e.entity['station'] === 'string' ? e.entity['station'] : '',
    ...(model === undefined ? {} : { model }),
    ...(typeof limit === 'number' && Number.isInteger(limit)
      ? { manualLimit: Math.max(0, limit) }
      : {}),
    priority:
      typeof priority === 'number' && Number.isInteger(priority)
        ? Math.min(255, Math.max(0, priority))
        : 50,
    ...(entry === undefined ? {} : { entrySignal: entry })
  }
}

/** The network through an entity's connector, if it is on one. */
export function networkAt(graph: CircuitGraph, end: WireEnd): number | undefined {
  return graph.netAt.get(endKey(end.entity, end.connector))
}
