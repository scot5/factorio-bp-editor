import { signalTag, type CarriedSignal, type CircuitNetwork, type CircuitReport } from '../analysis'
import { WireConnectorId, type BlueprintLayout, type EntityLayout, type Wire } from '../model'
import type { PrototypeLookup } from '../prototypes'

/**
 * The `explain_network` tool (docs/spec/07-agent-acp.md § Read tools): the
 * circuit networks one entity is on, from the circuits report (06; the
 * caller passes the analysis worker's), with
 * layout indexes turned into entity_numbers and each member's part in words.
 */

/** Members listed per network; larger networks are cut and flagged. */
export const MAX_MEMBERS = 100

/** Why explain_network refuses its input. */
export class CircuitToolRefused extends Error {
  constructor(
    readonly code: 'stale-entity',
    message: string
  ) {
    super(message)
  }
}

type Side = 'input' | 'output'

const COMBINATOR_OUTPUTS: ReadonlySet<number> = new Set([
  WireConnectorId.CombinatorOutputRed,
  WireConnectorId.CombinatorOutputGreen
])

/** A constant combinator only writes, on 1/2; the others read on 1/2 and write on 3/4 (sim/graph.ts). */
const sideOf = (type: string, connector: number): Side =>
  type === 'constant-combinator' || COMBINATOR_OUTPUTS.has(connector) ? 'output' : 'input'

/** The sides an entity's wire ends on this network use (combinators have two). */
function sidesOn(
  network: CircuitNetwork,
  wires: readonly Wire[],
  entity: number,
  type: string
): Set<Side> {
  const sides = new Set<Side>()
  for (const i of network.wires) {
    const w = wires[i]
    if (!w) continue
    for (const end of [w.a, w.b]) if (end.entity === entity) sides.add(sideOf(type, end.connector))
  }
  return sides
}

const signalText = (s: CarriedSignal): string => (s.signal ? signalTag(s.signal) : s.label!)

export function explainNetworkTool(
  layout: BlueprintLayout,
  lookup: PrototypeLookup,
  report: CircuitReport,
  entityNumber: number
): unknown {
  const target = layout.entities.find((e) => e.entity.entity_number === entityNumber)
  if (!target) {
    throw new CircuitToolRefused(
      'stale-entity',
      `No entity ${entityNumber}. Read the blueprint again.`
    )
  }
  const settings = new Map<number, string[]>()
  for (const row of report.entities) for (const i of row.indexes) settings.set(i, row.lines)
  const typeOf = (e: EntityLayout): string => lookup(e.entity.name)?.type ?? ''
  const combinator = (e: EntityLayout): boolean => typeOf(e).endsWith('-combinator')
  const describe = (index: number, network: CircuitNetwork): unknown => {
    const e = layout.entities[index]!
    const number = e.entity.entity_number
    const sends = network.signals.filter((s) => s.sources.includes(index)).map(signalText)
    const sides = combinator(e) ? [...sidesOn(network, layout.wires, number, typeOf(e))] : undefined
    return {
      entity_number: number,
      name: e.entity.name,
      position: e.entity.position,
      ...(sides ? { sides } : {}),
      ...(sends.length > 0 ? { sends } : {}),
      reads: network.readers.includes(index),
      ...(settings.has(index) ? { settings: settings.get(index) } : {})
    }
  }
  const networks = report.networks
    .filter((n) => n.members.includes(target.index))
    .map((n) => ({
      color: n.color,
      id: n.id,
      ...(combinator(target)
        ? { side: [...sidesOn(n, layout.wires, entityNumber, typeOf(target))].join(' and ') }
        : {}),
      member_count: n.members.length,
      members: n.members.slice(0, MAX_MEMBERS).map((i) => describe(i, n)),
      ...(n.members.length > MAX_MEMBERS ? { truncated: true } : {}),
      signals: n.signals.map((s) => ({
        signal: signalText(s),
        ...(s.count === undefined ? {} : { count: s.count }),
        from: s.sources.map((i) => layout.entities[i]!.entity.entity_number)
      }))
    }))
  return {
    entity: {
      entity_number: entityNumber,
      name: target.entity.name,
      position: target.entity.position,
      settings: settings.get(target.index) ?? []
    },
    networks,
    ...(networks.length === 0 ? { note: 'Not on a red or green wire.' } : {})
  }
}
