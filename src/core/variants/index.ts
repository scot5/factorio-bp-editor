export {
  isPlaceholder,
  isVariableName,
  keyOf,
  MAX_PARAMETER_NAME,
  MAX_VARIANT_DESCRIPTION,
  MAX_VARIANT_LABEL,
  MAX_VARIABLE,
  parametersOf,
  readVariantDef,
  wholeNumber,
  VARIANT_VERSION,
  VariantDefSchema,
  type BaseParameter,
  type ParameterKey,
  type ParameterValue,
  type VariantDef,
  type VariantName,
  type VariantSignal,
  type VariantVariable
} from './types'
export { variantTargets } from './targets'
export { matchValues, type Match, type MatchResult } from './match'
export {
  idsInSettings,
  numberSlotValues,
  renameFormulaVariables,
  renameIds,
  replaceIds,
  replaceNumbers,
  replaceRichText,
  settingSignals,
  type IdUse
} from './fields'
export {
  newOrphans,
  rekeyVariant,
  resolveEnvelope,
  resolveVariant,
  type IdChange,
  type NumberChange,
  type NumberConflict,
  type PlaceholderChange,
  type ResolveResult,
  type VariantChanges
} from './resolve'
export {
  inheritBlocker,
  orphanText,
  parameterTitle,
  signalText,
  variantRows,
  type NameOrphanRow,
  type OrphanRow,
  type ParameterRow
} from './rows'
export { variantWarnings, type VariantWarning, type VariantWarningKind } from './warnings'
export { variantBook, type BookVariant, type VariantBook } from './book'
export { MAX_VARIANT_FILE_BYTES, emptyVariant, readVariantFile, variantFile } from './file'
