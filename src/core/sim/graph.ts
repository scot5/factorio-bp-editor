import { circuitBehaviour } from '../analysis/circuits'
import { record, type CircuitColor } from '../circuit/settings'
import type { BlueprintLayout } from '../model/layout'
import { WireConnectorId, wireNetworks, type WireEnd } from '../model/wires'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { parseCombinator, type Logic, type NotSimulatedReason } from './parse'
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

export function compile(
  layout: BlueprintLayout,
  lookup: PrototypeLookup,
  options: CompileOptions = {}
): CircuitGraph {
  const signals = options.signals ?? new SignalTable()
  const layoutIndex = new Map<number, number>()
  for (const e of layout.entities) layoutIndex.set(e.entity.entity_number, e.index)

  const raw = rawNetworks(layout, layoutIndex)
  const netAt = new Map<string, number>()
  const displayIds = { red: 0, green: 0 }
  const networks: NetworkDef[] = raw.map((n, i) => {
    for (const end of n.ends) netAt.set(endKey(end.entity, end.connector), i)
    return {
      color: n.color,
      anchor: n.ends[0]!,
      displayId: ++displayIds[n.color],
      writers: [],
      readers: []
    }
  })

  const models: EntityModel[] = []
  const notSimulated: NotSimulated[] = []
  const wired = (entity: number): boolean => [1, 2, 3, 4].some((c) => netAt.has(endKey(entity, c)))
  const entities = [...layout.entities].sort(
    (a, b) => a.entity.entity_number - b.entity.entity_number
  )
  for (const e of entities) {
    const { entity_number: entity, name } = e.entity
    const type = lookup(name)?.type
    const cb = record(e.entity['control_behavior']) ?? {}
    const parsed = parseCombinator(type, cb, { signals, db: options.db ?? null })
    if (!parsed) {
      if (!wired(entity)) continue
      if (type === undefined) notSimulated.push({ entity, name, reason: 'unknown-prototype' })
      else if (circuitBehaviour(e, type).lines.length > 0)
        notSimulated.push({ entity, name, reason: 'unsupported-type' })
      continue
    }
    if ('notSimulated' in parsed) {
      notSimulated.push({ entity, name, reason: parsed.notSimulated })
      continue
    }
    const pins = COMBINATOR_SIDES[type!]!
    const logic = parsed.logic
    models.push({
      entity,
      name,
      layoutIndex: e.index,
      input: sides(netAt, entity, pins.input),
      output: sides(netAt, entity, pins.output),
      logic,
      everyTick: logic.kind === 'selector' && (logic.mode === 'random' || logic.mode === 'time')
    })
  }

  const modelOf = new Map<number, number>()
  const everyTick: number[] = []
  for (const [i, m] of models.entries()) {
    modelOf.set(m.entity, i)
    if (m.everyTick) everyTick.push(i)
    for (const n of [m.input.red, m.input.green]) if (n !== undefined) networks[n]!.readers.push(i)
    for (const n of [m.output.red, m.output.green])
      if (n !== undefined) networks[n]!.writers.push(i)
  }

  const ignoredWires = layout.wires.filter((w) => w.color === null).map((w) => w.index)
  return { signals, networks, netAt, models, modelOf, everyTick, notSimulated, ignoredWires }
}

/** The network through an entity's connector, if it is on one. */
export function networkAt(graph: CircuitGraph, end: WireEnd): number | undefined {
  return graph.netAt.get(endKey(end.entity, end.connector))
}
