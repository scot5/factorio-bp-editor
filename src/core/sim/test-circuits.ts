import { layoutBlueprint, type Blueprint, type BlueprintEntity, type WireTuple } from '../model'
import { WireConnectorId } from '../model/wires'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { compile, type CircuitGraph } from './graph'
import { initialState, step, type SimState } from './session'
import type { SignalId, SignalVec } from './types'

/**
 * Builders for small circuit blueprints in tests: entities through the real
 * blueprint model, so tests cover settings parsing too.
 */

const TYPES: Readonly<Record<string, string>> = {
  'constant-combinator': 'constant-combinator',
  'arithmetic-combinator': 'arithmetic-combinator',
  'decider-combinator': 'decider-combinator',
  'selector-combinator': 'selector-combinator',
  'small-electric-pole': 'electric-pole',
  'medium-electric-pole': 'electric-pole',
  'small-lamp': 'lamp',
  'iron-chest': 'container',
  inserter: 'inserter'
}

export const testLookup: PrototypeLookup = (name) =>
  TYPES[name] ? { type: TYPES[name], width: 1, height: 1 } : undefined

/** A virtual signal by letter or name: `sig('A')` is `signal-A`. */
export const sig = (name: string, quality?: string): SignalId => ({
  type: 'virtual',
  name: name.length === 1 ? `signal-${name}` : name,
  ...(quality ? { quality } : {})
})

export const item = (name: string, quality?: string): SignalId => ({
  type: 'item',
  name,
  ...(quality ? { quality } : {})
})

export const EACH = sig('signal-each')
export const EVERYTHING = sig('signal-everything')
export const ANYTHING = sig('signal-anything')

/** One side of an entity: combinators have `in` (1/2) and `out` (3/4); others use 1/2. */
export type Side = 'in' | 'out'

export class CircuitBuilder {
  private readonly entities: BlueprintEntity[] = []
  private readonly wires: WireTuple[] = []

  /** Adds an entity; returns its `entity_number`. */
  add(name: string, fields: Record<string, unknown> = {}): number {
    const entity_number = this.entities.length + 1
    this.entities.push({
      entity_number,
      name,
      position: { x: entity_number * 2 + 0.5, y: 0.5 },
      ...fields
    } as BlueprintEntity)
    return entity_number
  }

  constant(
    values: readonly (readonly [SignalId, number])[],
    fields: Record<string, unknown> = {}
  ): number {
    const filters = values.map(([s, count], i) => ({ index: i + 1, ...s, count }))
    return this.add('constant-combinator', {
      control_behavior: { sections: { sections: [{ index: 1, filters }] }, ...fields }
    })
  }

  arithmetic(params: Record<string, unknown>): number {
    return this.add('arithmetic-combinator', {
      control_behavior: { arithmetic_conditions: params }
    })
  }

  decider(params: {
    conditions: Record<string, unknown>[]
    outputs: Record<string, unknown>[]
    else_outputs?: Record<string, unknown>[]
  }): number {
    return this.add('decider-combinator', {
      control_behavior: { decider_conditions: { else_outputs: [], ...params } }
    })
  }

  selector(params: Record<string, unknown>): number {
    return this.add('selector-combinator', { control_behavior: params })
  }

  /** Wires two entity sides; constant combinators and other entities only have one side (`in`). */
  wire(color: 'red' | 'green', a: number, aSide: Side, b: number, bSide: Side): this {
    const connector = (side: Side): number => {
      if (color === 'red')
        return side === 'in' ? WireConnectorId.CircuitRed : WireConnectorId.CombinatorOutputRed
      return side === 'in' ? WireConnectorId.CircuitGreen : WireConnectorId.CombinatorOutputGreen
    }
    this.wires.push([a, connector(aSide), b, connector(bSide)])
    return this
  }

  blueprint(): Blueprint {
    return {
      item: 'blueprint',
      version: 562954250027018,
      entities: this.entities,
      wires: this.wires
    } as Blueprint
  }
}

export interface Simulation {
  graph: CircuitGraph
  /** `states[t]` is the state after tick `t` (`states[0]` is the start). */
  states: SimState[]
}

export function simulate(
  blueprint: Blueprint,
  ticks: number,
  options: { db?: PrototypeDb | null; seed?: number } = {}
): Simulation {
  const graph = compile(layoutBlueprint(blueprint, testLookup), testLookup, {
    db: options.db ?? null
  })
  const states = [initialState(graph, options.seed)]
  for (let t = 0; t < ticks; t++) states.push(step(states.at(-1)!, graph))
  return { graph, states }
}

/** A vector as `{ name: value }` (`name@quality` for other qualities), for readable assertions. */
export function values(graph: CircuitGraph, vec: SignalVec): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [id, value] of vec) {
    const s = graph.signals.signal(id)
    out[s.quality ? `${s.name}@${s.quality}` : s.name] = value
  }
  return out
}

/** What an entity writes after tick `t`. */
export function outputAt(sim: Simulation, entity: number, t: number): Record<string, number> {
  const m = sim.graph.modelOf.get(entity)
  if (m === undefined) throw new Error(`Entity ${entity} is not simulated`)
  return values(sim.graph, sim.states[t]!.out[m]!)
}

type Values = readonly (readonly [SignalId, number])[]

/**
 * The output of one combinator (`build` adds it and returns its number) fed
 * by a constant combinator on red and one on green: the golden-test shape
 * `(inputs, settings) → output`. Constants write in tick 1, the combinator
 * reads them in tick 2.
 */
export function combinatorOutput(
  build: (b: CircuitBuilder) => number,
  red: Values,
  green: Values = [],
  options: { db?: PrototypeDb | null; ticks?: number } = {}
): Record<string, number> {
  const b = new CircuitBuilder()
  const r = b.constant(red)
  const g = b.constant(green)
  const c = build(b)
  b.wire('red', r, 'in', c, 'in').wire('green', g, 'in', c, 'in')
  const ticks = options.ticks ?? 2
  return outputAt(simulate(b.blueprint(), ticks, options), c, ticks)
}
