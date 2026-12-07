import type { Patch } from 'immer'
import type { BlueprintEnvelope } from '../codec'
import type { CommandOutcome } from './command'

/**
 * The state edit commands change: the envelope plus the document's links
 * (docs/spec/10-variants.md § Edit state). Links hold what belongs to the
 * document but never goes into the blueprint string: a variant's definition
 * (10) and sub-blueprint instances (11). Both are added by later steps; for
 * now every document's links are `{}`.
 *
 * History steps record patches over the whole state, so their paths start
 * with `'envelope'` or `'links'`.
 */

/** Empty until the variant (10) and sub-blueprint (11) steps add their fields. */
export type DocumentLinks = Readonly<Record<string, never>>

export interface EditState {
  readonly envelope: BlueprintEnvelope
  readonly links: DocumentLinks
}

export const NO_LINKS: DocumentLinks = Object.freeze({})

/** The first path key of a patch to the envelope. */
export const ENVELOPE_KEY = 'envelope'

/**
 * A command that changes links (and maybe the envelope) through a draft of the
 * whole edit state. Ordinary commands (`Command`) see only the envelope.
 */
export interface StateCommand<A> {
  readonly name: string
  /** Marks the command as one that runs on the edit state. */
  readonly scope: 'state'
  label(args: A): string
  mergeKey?(args: A): string | undefined
  run(draft: EditState, args: A): CommandOutcome | void
}

export function defineStateCommand<A>(command: Omit<StateCommand<A>, 'scope'>): StateCommand<A> {
  return { ...command, scope: 'state' }
}

/** The envelope patches among state patches, with the `'envelope'` key removed. */
export function envelopePatches(patches: readonly Patch[]): Patch[] {
  return patches
    .filter((p) => p.path[0] === ENVELOPE_KEY)
    .map((p) => ({ ...p, path: p.path.slice(1) }))
}
