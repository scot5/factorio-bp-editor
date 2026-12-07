import { strToU8 } from 'fflate'
import { VARIANT_VERSION, readVariantDef, type VariantDef } from './types'

/**
 * A variant's file in the library, `<id>.variant.json` (docs/spec/10-variants.md
 * § Library): the definition as JSON, at most `MAX_VARIANT_FILE_BYTES` in UTF-8.
 */

export const MAX_VARIANT_FILE_BYTES = 64 * 1024

/** Whether text is too large for a variant file, counted in UTF-8 bytes as written. */
const tooLarge = (text: string): boolean =>
  // Cheap checks first: a UTF-16 unit is at most 3 UTF-8 bytes, and at least 1.
  text.length > MAX_VARIANT_FILE_BYTES ||
  (text.length * 3 > MAX_VARIANT_FILE_BYTES && strToU8(text).length > MAX_VARIANT_FILE_BYTES)

/** A new variant of `base`: everything inherited. */
export const emptyVariant = (base: string): VariantDef => ({
  version: VARIANT_VERSION,
  base,
  values: []
})

/** The file text of a definition, or null when it is too large to save. */
export function variantFile(variant: VariantDef): string | null {
  const text = JSON.stringify(variant)
  return tooLarge(text) ? null : text
}

/** A definition read from a file's text, or null when it is too large, not JSON, or malformed. */
export function readVariantFile(text: string): VariantDef | null {
  if (tooLarge(text)) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  return readVariantDef(json)
}
