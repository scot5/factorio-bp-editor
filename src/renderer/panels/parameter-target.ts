import { createContext, useContext } from 'react'
import type { StateCommand } from '@core/edit'
import type { OwnEntry } from '@core/subbp'
import type { VariantSignal } from '@core/variants'
import { useDocuments, type CommandResult } from '../store/documents'

/**
 * What the parameter rows of `ParametersSection` edit: the variant document
 * (docs/spec/10-variants.md § Editing a variant), or the own parameters of a
 * sub-blueprint instance (11 § Own parameters), which run the same commands.
 */
export interface ParameterTarget {
  run<A>(command: StateCommand<A>, args: A): CommandResult
  /** What the parameters come from, in texts: a variant's base, or an instance's source. */
  origin: 'base' | 'source'
  /** Formulas the editor worked out for the instance, by parameter index. */
  fixed: ReadonlyMap<number, number>
  /** Ingredients and products the editor worked out for the instance, by parameter index. */
  fixedIds: ReadonlyMap<number, VariantSignal>
  /** The entries of its own the instance has in the parent, by parameter index. */
  own: ReadonlyMap<number, OwnEntry>
}

export const ParameterTargetContext = createContext<ParameterTarget | null>(null)

const NONE: ReadonlyMap<number, never> = new Map<number, never>()

/** The instance whose parameters are shown, or the variant document. */
export function useParameterTarget(): ParameterTarget {
  const run = useDocuments((s) => s.runCommand)
  return (
    useContext(ParameterTargetContext) ?? {
      run,
      origin: 'base',
      fixed: NONE,
      fixedIds: NONE,
      own: NONE
    }
  )
}
