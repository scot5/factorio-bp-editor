import {
  beltGraph,
  checkBalancer,
  traceBelt,
  type BalancerPort,
  type BeltGraph,
  type TraceEnd
} from '../analysis'
import type { BlueprintLayout, EntityLayout } from '../model'

/**
 * The belt check tools, `trace_belt` and `check_balancer`
 * (docs/spec/07-agent-acp.md § Read tools): the core checks of 06 § 8 with
 * layout indexes turned into entity_numbers.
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
