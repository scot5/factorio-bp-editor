import type { SignalId, SignalValue } from '@core/sim'
import type { SimView } from '../canvas/sim-overlay'
import type { EntityFrame, EntityStateView, SimFrame } from './protocol'

/**
 * What the canvas draws for an entity in debug mode
 * (docs/spec/09-circuit-debugger.md § Canvas in debug mode), from its frame.
 */
export interface SimEntityView {
  /** Lamps: the colour when lit (0xRRGGBB), null when off. */
  lamp?: number | null
  /** Entities with an enable condition: whether it holds. */
  enabled?: boolean
  /** The output's largest signal by size, and how many more there are. */
  badge?: { signal: SignalId; count: number; more: number }
}

/** Lit lamp colour when no colour signal decides it (the game's warm white). */
export const LAMP_WHITE = 0xfff4d6

/** The lamp colours of the colour mapping mode (virtual signal → RGB). */
const SIGNAL_COLORS: Readonly<Record<string, number>> = {
  'signal-red': 0xff2020,
  'signal-green': 0x20ff20,
  'signal-blue': 0x2050ff,
  'signal-yellow': 0xffff20,
  'signal-pink': 0xff40ff,
  'signal-cyan': 0x20ffff,
  'signal-white': 0xffffff,
  'signal-grey': 0x808080,
  'signal-black': 0x202020
}

/** The colour a lamp shows, or null when it is off; undefined when the entity is not a lamp. */
export function lampColor(state: EntityStateView): number | null | undefined {
  if (state.on === undefined) return undefined
  if (!state.on) return null
  if (state.color) return (state.color.r << 16) | (state.color.g << 8) | state.color.b
  if (state.colorSignal) return SIGNAL_COLORS[state.colorSignal.name] ?? LAMP_WHITE
  return LAMP_WHITE
}

/** The signal with the largest absolute value; the first one on a tie. */
export function topSignal(values: readonly SignalValue[]): SignalValue | undefined {
  let top: SignalValue | undefined
  for (const v of values) if (!top || Math.abs(v.count) > Math.abs(top.count)) top = v
  return top
}

/** A count in at most four characters plus sign: 999, 1.2k, 12k, 3.4M, 2.1G. */
export function formatCount(n: number): string {
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs < 1000) return String(n)
  for (const [unit, size] of [
    ['G', 1e9],
    ['M', 1e6],
    ['k', 1e3]
  ] as const) {
    if (abs < size) continue
    const v = abs / size
    const text = v < 10 ? (Math.floor(v * 10) / 10).toFixed(1).replace(/\.0$/, '') : Math.floor(v)
    return `${sign}${text}${unit}`
  }
  return String(n)
}

export function entityView(frame: EntityFrame): SimEntityView {
  const view: SimEntityView = {}
  const state = frame.state
  if (state) {
    const lamp = lampColor(state)
    if (lamp !== undefined) view.lamp = lamp
    if (state.enabled !== undefined) view.enabled = state.enabled
  }
  const top = topSignal(frame.output)
  if (top) view.badge = { signal: top.signal, count: top.count, more: frame.output.length - 1 }
  return view
}

/**
 * The canvas view of a frame: the wires of the networks carrying signals
 * (`wireNets` from the matching compile) and each subscribed entity's view.
 * A toggle that is off gives null for its part.
 */
export function simView(
  frame: SimFrame,
  wireNets: readonly number[] | undefined,
  overlays: { wires: boolean; states: boolean },
  icon: SimView['icon']
): SimView {
  let activeWires: Set<number> | null = null
  if (overlays.wires) {
    const wires = new Set<number>()
    const active = new Set(frame.active)
    wireNets?.forEach((net, wire) => {
      if (active.has(net)) wires.add(wire)
    })
    activeWires = wires
  }
  const entities = overlays.states
    ? new Map(frame.entities.map((e) => [e.entity, entityView(e)]))
    : null
  return { tick: frame.tick, activeWires, entities, hit: hitsOf(frame, wireNets), icon }
}

/** The entities and wires the breakpoints that paused the run read. */
function hitsOf(frame: SimFrame, wireNets: readonly number[] | undefined): SimView['hit'] {
  if (!frame.hits?.length) return null
  const entities = new Set(frame.hits.flatMap((h) => h.entities))
  const nets = new Set(frame.hits.flatMap((h) => h.nets))
  const wires = new Set<number>()
  wireNets?.forEach((net, wire) => {
    if (nets.has(net)) wires.add(wire)
  })
  return { entities, wires }
}
