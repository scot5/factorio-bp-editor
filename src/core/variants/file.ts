import { VARIANT_VERSION, readVariantDef, type VariantDef } from './types'

/**
 * A variant's file in the library, `<id>.variant.json` (docs/spec/10-variants.md
 * § Library): the definition as JSON, at most `MAX_VARIANT_FILE_BYTES`.
 */

export const MAX_VARIANT_FILE_BYTES = 64 * 1024

/** A new variant of `base`: everything inherited. */
export const emptyVariant = (base: string): VariantDef => ({
  version: VARIANT_VERSION,
  base,
  values: []
})

/** The file text of a definition, or null when it is too large to save. */
export function variantFile(variant: VariantDef): string | null {
  const text = JSON.stringify(variant)
  return text.length > MAX_VARIANT_FILE_BYTES ? null : text
}

/** A definition read from a file's text, or null when it is too large, not JSON, or malformed. */
export function readVariantFile(text: string): VariantDef | null {
  if (text.length > MAX_VARIANT_FILE_BYTES) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  return readVariantDef(json)
}
