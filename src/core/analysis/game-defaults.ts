import type { BlueprintEntity } from '../model'
import { fallbackPrototypeLookup, type PrototypeLookup } from '../prototypes'

/**
 * Entity settings the game writes out on export although leaving them out
 * means the same (docs/spec/06-analysis.md § 7 Diff). An entity placed or
 * wired in the editor, or by another tool, may not have them; after a round
 * trip through the game it does. Comparing entities treats both as equal;
 * the blueprint itself is never changed (02 § Round-trip guarantee).
 */

type Fields = Readonly<Record<string, unknown>>

const virtual = (name: string): Fields => ({ type: 'virtual', name })

/** The game writes these for a signal with a circuit wire. */
const RAIL_SIGNAL: Fields = {
  circuit_close_signal: false,
  circuit_read_signal: true,
  red_output_signal: virtual('signal-red'),
  orange_output_signal: virtual('signal-yellow'),
  green_output_signal: virtual('signal-green')
}

/** Top-level fields by prototype type. */
const FIELDS: Readonly<Record<string, Fields>> = {
  'underground-belt': { type: 'input' }
}

/** `control_behavior` fields by prototype type. */
const CONTROL_BEHAVIOR: Readonly<Record<string, Fields>> = {
  'rail-signal': RAIL_SIGNAL,
  'rail-chain-signal': { ...RAIL_SIGNAL, blue_output_signal: virtual('signal-blue') }
}

/**
 * The entity with the defaults it leaves out filled in, for comparing only.
 * A field that is there keeps its value, `null` ("no signal") included.
 */
export function withGameDefaults(
  entity: BlueprintEntity,
  lookup: PrototypeLookup
): Readonly<Record<string, unknown>> {
  const type = (lookup(entity.name) ?? fallbackPrototypeLookup(entity.name))?.type ?? ''
  const filled: Record<string, unknown> = { ...FIELDS[type], ...entity }
  if (filled['recipe'] !== undefined) filled['recipe_quality'] ??= 'normal'
  const behavior = CONTROL_BEHAVIOR[type]
  if (behavior)
    filled['control_behavior'] = { ...behavior, ...(filled['control_behavior'] as Fields) }
  return filled
}
