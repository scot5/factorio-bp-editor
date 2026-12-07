import type { BlueprintEnvelope, JsonObject } from '../codec'
import { copy } from '../edit/properties'
import type { PrototypeDb } from '../prototypes'
import { resolveVariant } from './resolve'
import type { VariantDef } from './types'
import type { VariantWarning } from './warnings'

/**
 * Export with variants (docs/spec/10-variants.md § Export): one blueprint book
 * holding the base in slot 0 and each variant after it, resolved.
 */

export interface BookVariant {
  /** The variant entry's title: the slot order, and the warnings' prefix. */
  title: string
  variant: VariantDef
}

export interface VariantBook {
  envelope: BlueprintEnvelope
  /** The book's label. */
  label: string
  /** Each variant's warnings, with its title. */
  warnings: { title: string; warning: VariantWarning }[]
}

/**
 * The book of a base and its variants. `variants` are put in title order
 * (as `variantsOf` lists them). The book is labelled with the base's label,
 * or `title` (the base entry's) when the base has none, and carries the
 * base's version. Null when the base is no single blueprint.
 */
export function variantBook(
  base: BlueprintEnvelope,
  title: string,
  variants: readonly BookVariant[],
  db?: PrototypeDb
): VariantBook | null {
  if (!('blueprint' in base)) return null
  const warnings: VariantBook['warnings'] = []
  const sorted = variants.toSorted((a, b) => a.title.localeCompare(b.title))
  const blueprints: JsonObject[] = [{ blueprint: copy(base.blueprint), index: 0 }]
  for (const [i, entry] of sorted.entries()) {
    const result = resolveVariant(base.blueprint, entry.variant, db)
    blueprints.push({ blueprint: result.blueprint, index: i + 1 })
    for (const warning of result.warnings) warnings.push({ title: entry.title, warning })
  }
  const own = base.blueprint['label']
  const label = typeof own === 'string' && own !== '' ? own : title
  const version = base.blueprint['version']
  const book: JsonObject = {
    blueprints,
    item: 'blueprint-book',
    label,
    active_index: 0,
    ...(version === undefined ? {} : { version })
  }
  return { envelope: { blueprint_book: book }, label, warnings }
}
