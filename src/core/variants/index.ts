export {
  isPlaceholder,
  keyOf,
  parametersOf,
  readVariantDef,
  wholeNumber,
  VARIANT_VERSION,
  VariantDefSchema,
  type BaseParameter,
  type ParameterKey,
  type ParameterValue,
  type VariantDef,
  type VariantSignal
} from './types'
export { matchValues, type Match, type MatchResult } from './match'
export { numberSlotValues, replaceIds, replaceNumbers, replaceRichText, type IdUse } from './fields'
export {
  newOrphans,
  rekeyVariant,
  resolveEnvelope,
  resolveVariant,
  type IdChange,
  type NumberChange,
  type NumberConflict,
  type ResolveResult,
  type VariantChanges
} from './resolve'
export {
  orphanText,
  parameterTitle,
  signalText,
  variantRows,
  type OrphanRow,
  type ParameterRow
} from './rows'
export { variantWarnings, type VariantWarning, type VariantWarningKind } from './warnings'
export { MAX_VARIANT_FILE_BYTES, emptyVariant, readVariantFile, variantFile } from './file'
