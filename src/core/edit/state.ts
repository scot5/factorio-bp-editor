import type { Patch } from 'immer'
import type { BlueprintEnvelope } from '../codec'
import type { Instance } from '../subbp'
import type { VariantDef } from '../variants'
import type { CommandOutcome } from './command'

/**
 * The state edit commands change: the envelope plus the document's links
 * (docs/spec/10-variants.md § Edit state). Links hold what belongs to the
 * document but never goes into the blueprint string: a variant's definition
 * (10) and sub-blueprint instances (11). Most
 * documents' links are `{}`.
 *
 * History steps record patches over the whole state, so their paths start
 * with `'envelope'` or `'links'`.
 */

export interface DocumentLinks {
  /** Only in a variant document: the definition its envelope is resolved from (10 § Editing a variant). */
  readonly variant?: VariantDef
  /** Sub-blueprint instances by book path, `''` for a lone blueprint (11 § Instance). */
  readonly instances?: Record<string, Instance[]>
}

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
  /**
   * The command keeps sub-blueprint instance records in step with the
   * entities itself (11 § Commands), so `execute` skips the lock check.
   */
  readonly ownsInstances?: boolean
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
