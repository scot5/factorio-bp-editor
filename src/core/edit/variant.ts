import {
  MAX_VARIANT_DESCRIPTION,
  MAX_VARIANT_LABEL,
  type ParameterKey,
  type ParameterValue,
  type VariantDef,
  type VariantSignal
} from '../variants/types'
import { CommandRejected } from './command'
import { defineStateCommand, type EditState } from './state'

/**
 * Variant commands (docs/spec/10-variants.md § Editing a variant). They change
 * the definition in `links.variant`; the store resolves the blueprint again
 * after each one, so the history never holds resolved entities.
 *
 * The caller matches values to base parameters (`matchValues`) and passes the
 * index of a value in the definition's `values` (`at`) and the key a new value
 * gets (`keyOf`). Commands only check that the definition and the value exist.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** The definition being edited, or a rejection when the document is not a variant. */
function variantOf(draft: EditState): Mutable<VariantDef> {
  const variant = draft.links.variant
  if (!variant) throw new CommandRejected('This document is not a variant.')
  return variant
}

function valueAt(variant: VariantDef, at: number): ParameterValue {
  const value = variant.values[at]
  if (!value) throw new CommandRejected('That parameter value no longer exists.')
  return value
}

export interface SetVariantValueArgs {
  /** The value with the key of the parameter it is set on. */
  value: ParameterValue
  /** Index in `values` of the value it replaces; absent adds a new one. */
  at?: number
  /** The parameter's title, for the undo label. */
  title: string
}

/** Sets a parameter's value (Set, or a new value while Set). */
export const setVariantValue = defineStateCommand<SetVariantValueArgs>({
  name: 'setVariantValue',
  label: (args) => `Set ${args.title}`,
  // Typing into a number field is one step.
  mergeKey: (args) =>
    args.value.type === 'number' ? `setVariantValue:${args.value.key.index}` : undefined,
  run(draft, args) {
    const variant = variantOf(draft)
    if (args.at === undefined) {
      variant.values.push(args.value)
      return
    }
    const current = valueAt(variant, args.at)
    if (current.type !== args.value.type)
      throw new CommandRejected('That parameter value is of another type.')
    variant.values[args.at] = args.value
  }
})

export interface ClearVariantValueArgs {
  /** Index in `values`. */
  at: number
  title: string
  /** Removing an orphan (10 § Matching), not inheriting a matched value. */
  orphan?: boolean
}

/** Inherit: drops a value, so the parameter follows the base. Also removes an orphan. */
export const clearVariantValue = defineStateCommand<ClearVariantValueArgs>({
  name: 'clearVariantValue',
  label: (args) => (args.orphan ? `Remove ${args.title}` : `Inherit ${args.title}`),
  run(draft, args) {
    const variant = variantOf(draft)
    valueAt(variant, args.at)
    variant.values.splice(args.at, 1)
  }
})

export interface AssignOrphanArgs {
  /** Index in `values` of the orphan. */
  at: number
  /** The key of the parameter it is assigned to (of the same type). */
  key: ParameterKey
  /** Index in `values` of the value that parameter had, which the orphan replaces. */
  replace?: number
  /** The parameter's title. */
  title: string
}

/** Assign: points an orphan at a parameter of its type by rewriting its key (10 § Matching). */
export const assignOrphan = defineStateCommand<AssignOrphanArgs>({
  name: 'assignOrphan',
  label: (args) => `Assign to ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const orphan = valueAt(variant, args.at)
    orphan.key = args.key
    if (args.replace === undefined || args.replace === args.at) return
    valueAt(variant, args.replace)
    variant.values.splice(args.replace, 1)
  }
})

export type VariantIcons = { index: number; signal: VariantSignal }[] | null

export type SetVariantMetaArgs =
  | { field: 'label' | 'description'; value: string | undefined }
  | { field: 'icons'; value: VariantIcons | undefined }

/** Key order of a definition, as the schema lists it. */
const META_ORDER = ['version', 'base', 'label', 'description', 'icons', 'values'] as const

/**
 * Label, description or icons: a value of the variant's own (Set), or
 * `undefined` to inherit the base's. Icons `null` means no icons.
 */
export const setVariantMeta = defineStateCommand<SetVariantMetaArgs>({
  name: 'setVariantMeta',
  label: (args) => (args.value === undefined ? `Inherit ${args.field}` : `Set ${args.field}`),
  mergeKey: (args) =>
    args.field !== 'icons' && args.value !== undefined ? `setVariantMeta:${args.field}` : undefined,
  run(draft, args) {
    const variant = variantOf(draft) as Record<string, unknown>
    if (typeof args.value === 'string') {
      const max = args.field === 'label' ? MAX_VARIANT_LABEL : MAX_VARIANT_DESCRIPTION
      if (args.value.length > max)
        throw new CommandRejected(
          `The ${args.field} is too long: at most ${max.toLocaleString('en')} characters.`
        )
    }
    if (args.value === undefined) {
      delete variant[args.field]
      return
    }
    if (args.field in variant) {
      variant[args.field] = args.value
      return
    }
    // A new key goes where the schema lists it, so files read the same way.
    const entries = Object.entries(variant)
    for (const key of Object.keys(variant)) delete variant[key]
    const rank = (key: string): number => META_ORDER.indexOf(key as (typeof META_ORDER)[number])
    for (const [key, value] of [...entries, [args.field, args.value] as const].sort(
      ([a], [b]) => rank(a) - rank(b)
    ))
      variant[key] = value
  }
})
