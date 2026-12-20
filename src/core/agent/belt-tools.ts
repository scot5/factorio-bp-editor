import {
  beltGraph,
  checkBalancer,
  traceBelt,
  type BalancerPort,
  type BeltGraph,
  type TraceEnd
} from '../analysis'
import {
  pickTemplate,
  placeTemplate,
  resolveTier,
  templateSize,
  templateSizes,
  TierRefused,
  type BalancerRequest,
  type BeltTier,
  type PlacedEntity
} from '../balancers'
import type { Direction } from '../geometry'
import { layoutBlueprint, type Blueprint, type BlueprintLayout, type EntityLayout } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'

/**
 * The belt tools, `trace_belt`, `check_balancer` and `find_balancer`
 * (docs/spec/07-agent-acp.md § Read tools): the core checks of 06 § 8 with
 * layout indexes turned into entity_numbers, and the templates of 06 § 9.
 */

type TypeOf = (name: string) => string | undefined
type Box = { left: number; top: number; right: number; bottom: number }

export interface BeltSelection {
  area?: Box
  entity_numbers?: number[]
}

/** Why a belt tool refuses its input: the message says what to do. */
export class BeltToolRefused extends Error {
  constructor(
    readonly code: 'invalid-input' | 'stale-entity',
    message: string
  ) {
    super(message)
  }
}

const numberOf = (layout: BlueprintLayout, index: number): number =>
  layout.entities[index]!.entity.entity_number

function where(e: EntityLayout): {
  entity_number: number
  name: string
  position: { x: number; y: number }
} {
  return { entity_number: e.entity.entity_number, name: e.entity.name, position: e.entity.position }
}

function selected(sel: BeltSelection): ((e: EntityLayout) => boolean) | undefined {
  const { area, entity_numbers } = sel
  if (!area && !entity_numbers) return undefined
  const numbers = entity_numbers ? new Set(entity_numbers) : undefined
  return (e) =>
    (!numbers || numbers.has(e.entity.entity_number)) &&
    (!area ||
      (e.box.left < area.right &&
        e.box.right > area.left &&
        e.box.top < area.bottom &&
        e.box.bottom > area.top))
}

export function checkBalancerTool(
  layout: BlueprintLayout,
  typeOf: TypeOf,
  sel: BeltSelection
): unknown {
  const graph = beltGraph(layout, typeOf, selected(sel))
  if (graph.nodes.size === 0) {
    throw new BeltToolRefused(
      'invalid-input',
      'No belts, underground belts or splitters there. Pass the balancer’s area or entity_numbers.'
    )
  }
  const report = checkBalancer(graph)
  const port = (p: BalancerPort): unknown => ({
    id: p.id,
    ...where(layout.entities[p.node]!),
    ...(p.tile ? { half_front: p.tile } : {})
  })
  const lost = report.lost.some((l) => l > 0) ? report.lost : undefined
  return {
    inputs: report.inputs.map(port),
    outputs: report.outputs.map(port),
    shares: report.shares,
    ...(lost ? { lost } : {}),
    all_reach_all: report.all_reach_all,
    balanced: report.balanced,
    throughput_unlimited: report.throughput_unlimited,
    notes: [
      ...report.notes,
      'shares[i][o] is the part of input i that reaches output o while no output backs up; designs that balance only when outputs back up can read uneven here.'
    ]
  }
}

export function traceBeltTool(
  layout: BlueprintLayout,
  typeOf: TypeOf,
  entityNumber: number,
  upstream: boolean
): unknown {
  const start = layout.entities.find((e) => e.entity.entity_number === entityNumber)
  if (!start) {
    throw new BeltToolRefused(
      'stale-entity',
      `No entity with entity_number ${entityNumber}. The user may have edited the blueprint; query again.`
    )
  }
  const graph: BeltGraph = beltGraph(layout, typeOf)
  if (!graph.nodes.has(start.index)) {
    throw new BeltToolRefused(
      'invalid-input',
      `Entity ${entityNumber} (${start.entity.name}) is not a belt, underground belt or splitter facing north, east, south or west.`
    )
  }
  const trace = traceBelt(graph, start.index, upstream)
  const n = (i: number): number => numberOf(layout, i)
  return {
    steps: trace.steps.map((s) => ({
      ...where(layout.entities[s.index]!),
      kind: s.kind,
      direction: layout.entities[s.index]!.direction,
      ...(s.side_loaded_by
        ? {
            side_loaded_by: s.side_loaded_by.map((x) => ({
              entity_number: n(x.index),
              lane: x.lane
            }))
          }
        : {}),
      ...(s.joined_by ? { joined_by: s.joined_by.map(n) } : {})
    })),
    end: endOf(trace.end, n)
  }
}

function endOf(end: TraceEnd, n: (i: number) => number): unknown {
  switch (end.reason) {
    case 'splitter':
      return { reason: 'splitter', branches: end.branches.map((b) => (b === null ? null : n(b))) }
    case 'merge':
      return { reason: 'merge', fed_by: end.fed_by.map(n) }
    case 'loop':
      return { reason: 'loop', to: n(end.to) }
    default:
      return end
  }
}

export interface FindBalancerArgs extends BalancerRequest {
  belt?: string
  origin: { x: number; y: number }
  direction?: 0 | 4 | 8 | 12
}

/**
 * `find_balancer`: the smallest template that fits, placed at the origin and
 * checked with check_balancer, as `place` ops for propose_edits. Nothing fits:
 * `found: false` with the sizes there are.
 */
export function findBalancerTool(
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  typeOf: TypeOf,
  args: FindBalancerArgs
): unknown {
  let tier: BeltTier
  try {
    tier = resolveTier(db, args.belt)
  } catch (error) {
    if (error instanceof TierRefused) throw new BeltToolRefused('invalid-input', error.message)
    throw error
  }
  const template = pickTemplate(args, tier)
  if (!template) return notFound(args, tier)
  const direction: Direction = args.direction ?? 0
  const { origin } = args
  const placed = placeTemplate(template, tier, origin, direction)
  const report = checkPlaced(placed.entities, tier, lookup, typeOf)
  const tu = report.throughput_unlimited
  const port = (p: BalancerPort): unknown => {
    const e = placed.entities[p.node]!
    return {
      id: p.id,
      name: e.name,
      position: e.position,
      direction: e.direction,
      ...(p.tile ? { half_front: p.tile } : {})
    }
  }
  return {
    found: true,
    template: templateSize(template),
    belts: { belt: tier.belt, underground: tier.underground, splitter: tier.splitter },
    area: {
      left: origin.x,
      top: origin.y,
      right: origin.x + placed.width,
      bottom: origin.y + placed.height
    },
    inputs: report.inputs.map(port),
    outputs: report.outputs.map(port),
    check: {
      balanced: report.balanced,
      all_reach_all: report.all_reach_all,
      throughput_unlimited: tu?.ok ?? false,
      ...(tu?.checked === 'partial' ? { throughput_checked: 'partial' } : {}),
      ...(tu?.stopped ? { throughput_stopped: true } : {}),
      notes: report.notes
    },
    ops: placed.entities.map((e) => ({
      op: 'place',
      name: e.name,
      position: e.position,
      direction: e.direction,
      ...(e.type ? { properties: { type: e.type } } : {})
    })),
    next: 'Make sure the area is free (get_ascii_map), pass ops to propose_edits with belts that join the inputs and outputs, then run check_balancer with draft: true on this area.'
  }
}

function notFound(args: FindBalancerArgs, tier: BeltTier): unknown {
  const unlimited = { belt: tier.belt, underground: tier.underground, splitter: tier.splitter }
  const reachable = pickTemplate(args, unlimited)
  const kind = args.tu ? ' throughput-unlimited' : ''
  const message = reachable
    ? `The ${reachable.id} template needs undergrounds that reach farther than ${tier.underground} (${tier.maxDistance} tiles). Try a faster belt.`
    : `No ${args.inputs} → ${args.outputs}${kind} template fits. Pick one of the available sizes, or build it by hand (get_guide balancers).`
  return { found: false, message, available: templateSizes() }
}

/** The base-game name of each part of a tier, for tier names the lookup does not know. */
const BASE_TIER: BeltTier = {
  belt: 'transport-belt',
  underground: 'underground-belt',
  splitter: 'splitter'
}

/**
 * check_balancer's core on placed template entities. A tier name the lookup
 * does not know (a modded belt without game data) is checked as the base
 * game's entity of the same part, so the ports are still found.
 */
function checkPlaced(
  entities: readonly PlacedEntity[],
  tier: BeltTier,
  baseLookup: PrototypeLookup,
  baseTypeOf: TypeOf
): ReturnType<typeof checkBalancer> {
  const base = new Map<string, string>([
    [tier.belt, BASE_TIER.belt],
    [tier.underground, BASE_TIER.underground],
    [tier.splitter, BASE_TIER.splitter]
  ])
  const asBase = (name: string): string => base.get(name) ?? name
  const lookup: PrototypeLookup = (name) => baseLookup(name) ?? baseLookup(asBase(name))
  const typeOf: TypeOf = (name) => baseTypeOf(name) ?? baseTypeOf(asBase(name))
  const blueprint = {
    item: 'blueprint',
    version: 0,
    entities: entities.map((e, i) => ({
      entity_number: i + 1,
      name: e.name,
      position: e.position,
      direction: e.direction,
      ...(e.type ? { type: e.type } : {})
    }))
  } as unknown as Blueprint
  return checkBalancer(beltGraph(layoutBlueprint(blueprint, lookup), typeOf))
}
