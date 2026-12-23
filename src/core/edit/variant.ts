import {
  isVariableName,
  MAX_FORMULA,
  MAX_PARAMETER_NAME,
  MAX_VARIANT_DESCRIPTION,
  MAX_VARIANT_ENTITIES,
  MAX_VARIANT_LABEL,
  type ParameterKey,
  type ParameterValue,
  type VariantDef,
  type VariantEntity,
  type VariantEntityKey,
  type VariantFormula,
  type VariantName,
  type VariantRelation,
  type VariantSignal,
  type VariantVariable
} from '../variants/types'
import { setControlBehavior } from './circuit'
import { CommandRejected } from './command'
import {
  json,
  replaceEntity,
  setEntityProperty,
  setModules,
  setQuality,
  setRecipe
} from './properties'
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

/** Why an edit of the blueprint itself is refused on a variant document (10 § Editing a variant). */
export const VARIANT_READ_ONLY =
  'This is a variant: change its parameters or entity settings, or edit the base.'

/** Why Delete excludes nothing on a variant (10 § Excluded entities). */
export const NOTHING_TO_EXCLUDE = 'These entities are already excluded from this variant.'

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

export interface SetVariantNameArgs {
  /** The name with the key of the parameter entry it renames. */
  name: VariantName
  /** Index in `names` of the name it replaces; absent adds a new one. */
  at?: number
  /** The parameter's title before the rename, for the undo label. */
  title: string
}

/** Renames a parameter in the variant (10 § Renaming). */
export const setVariantName = defineStateCommand<SetVariantNameArgs>({
  name: 'setVariantName',
  label: (args) => `Rename ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const name = args.name.name.trim()
    if (!name) throw new CommandRejected('A name cannot be empty.')
    if (name.length > MAX_PARAMETER_NAME)
      throw new CommandRejected(`The name is too long: at most ${MAX_PARAMETER_NAME} characters.`)
    const value = { ...args.name, name }
    if (args.at === undefined) {
      if (variant.names) variant.names.push(value)
      else variant.names = [value]
      return
    }
    nameAt(variant, args.at)
    variant.names![args.at] = value
  }
})

export interface ClearVariantNameArgs {
  /** Index in `names`. */
  at: number
  title: string
  /** Removing an orphan, not going back to the base's name. */
  orphan?: boolean
}

/** Drops a name, so the parameter has the base's name again. Also removes an orphan. */
export const clearVariantName = defineStateCommand<ClearVariantNameArgs>({
  name: 'clearVariantName',
  label: (args) => (args.orphan ? `Remove ${args.title}` : `Inherit the name of ${args.title}`),
  run(draft, args) {
    const variant = variantOf(draft)
    nameAt(variant, args.at)
    variant.names!.splice(args.at, 1)
    if (variant.names!.length === 0) delete variant.names
  }
})

function nameAt(variant: VariantDef, at: number): VariantName {
  const name = variant.names?.[at]
  if (!name) throw new CommandRejected('That parameter name no longer exists.')
  return name
}

export interface SetVariantVariableArgs {
  /** The variable with the key of the number entry it renames. */
  variable: VariantVariable
  /** Index in `variables` of the variable it replaces; absent adds a new one. */
  at?: number
  /** The parameter's title, for the undo label. */
  title: string
}

/**
 * Renames a number parameter's formula variable in the variant (10
 * § Renaming); formulas that read it follow when the variant is resolved.
 */
export const setVariantVariable = defineStateCommand<SetVariantVariableArgs>({
  name: 'setVariantVariable',
  label: (args) => `Rename the variable of ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const name = args.variable.variable.trim()
    if (!isVariableName(name))
      throw new CommandRejected(
        'A variable is a letter or _ followed by letters, digits or _ (at most 100), and not a game variable such as p0_s.'
      )
    const value = { ...args.variable, variable: name }
    if (args.at === undefined) {
      if (variant.variables) variant.variables.push(value)
      else variant.variables = [value]
      return
    }
    variableAt(variant, args.at)
    variant.variables![args.at] = value
  }
})

/** Drops a variable, so the entry has the base's again. Also removes an orphan. */
export const clearVariantVariable = defineStateCommand<ClearVariantNameArgs>({
  name: 'clearVariantVariable',
  label: (args) =>
    args.orphan ? `Remove the variable of ${args.title}` : `Inherit the variable of ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    variableAt(variant, args.at)
    variant.variables!.splice(args.at, 1)
    if (variant.variables!.length === 0) delete variant.variables
  }
})

function variableAt(variant: VariantDef, at: number): VariantVariable {
  const variable = variant.variables?.[at]
  if (!variable) throw new CommandRejected('That variable no longer exists.')
  return variable
}

export interface SetVariantFormulaArgs {
  /** The formula, in the base's names, with the key of the number entry it is for. */
  formula: VariantFormula
  /** Index in `formulas` of the formula it replaces; absent adds a new one. */
  at?: number
  /** The parameter's title, for the undo label. */
  title: string
}

/**
 * Gives a number parameter a formula of the variant's own (10 § Formulas). One
 * the editor cannot read is kept, with a warning: the game may know more.
 */
export const setVariantFormula = defineStateCommand<SetVariantFormulaArgs>({
  name: 'setVariantFormula',
  label: (args) => `Set the formula of ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const formula = args.formula.formula.trim()
    if (!formula) throw new CommandRejected('A formula cannot be empty.')
    if (formula.length > MAX_FORMULA)
      throw new CommandRejected(`The formula is too long: at most ${MAX_FORMULA} characters.`)
    const value = { ...args.formula, formula }
    if (args.at === undefined) {
      variant.formulas = [...(variant.formulas ?? []), value]
      return
    }
    formulasWith(variant, args.at)[args.at] = value
  }
})

/** Drops a formula, so the entry has the base's again. Also removes an orphan. */
export const clearVariantFormula = defineStateCommand<ClearVariantNameArgs>({
  name: 'clearVariantFormula',
  label: (args) =>
    args.orphan ? `Remove the formula of ${args.title}` : `Inherit the formula of ${args.title}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const formulas = formulasWith(variant, args.at)
    formulas.splice(args.at, 1)
    if (formulas.length === 0) delete variant.formulas
  }
})

/** The variant's formulas, when there is one at `at`. */
function formulasWith(variant: VariantDef, at: number): VariantFormula[] {
  if (!variant.formulas?.[at]) throw new CommandRejected('That formula no longer exists.')
  return variant.formulas
}

export interface SetVariantRelationArgs {
  /** The dependency, in the base's names, with the key of the id entry it is for. */
  relation: VariantRelation
  /** Index in `relations` of the dependency it replaces; absent adds a new one. */
  at?: number
  /** The parameter's title, for the undo label. */
  title: string
}

/** Makes an id parameter an ingredient or a product of another one, or independent (10 § Dependencies). */
export const setVariantRelation = defineStateCommand<SetVariantRelationArgs>({
  name: 'setVariantRelation',
  label: (args) => `Set what ${args.title} depends on`,
  run(draft, args) {
    const variant = variantOf(draft)
    const { key, relation } = args.relation
    if (relation && relation.of === key.id)
      throw new CommandRejected('A parameter cannot depend on itself.')
    if (args.at === undefined) {
      variant.relations = [...(variant.relations ?? []), args.relation]
      return
    }
    relationsWith(variant, args.at)[args.at] = args.relation
  }
})

/** Drops a dependency, so the entry has the base's again. Also removes an orphan. */
export const clearVariantRelation = defineStateCommand<ClearVariantNameArgs>({
  name: 'clearVariantRelation',
  label: (args) =>
    args.orphan ? `Remove what ${args.title} depends on` : `Inherit what ${args.title} depends on`,
  run(draft, args) {
    const variant = variantOf(draft)
    const relations = relationsWith(variant, args.at)
    relations.splice(args.at, 1)
    if (relations.length === 0) delete variant.relations
  }
})

/** The variant's dependencies, when there is one at `at`. */
function relationsWith(variant: VariantDef, at: number): VariantRelation[] {
  if (!variant.relations?.[at]) throw new CommandRejected('That dependency no longer exists.')
  return variant.relations
}

/**
 * Edits of entities a variant document takes, as own settings (10 § Entity
 * settings): the inspector's forms and Raw JSON. Any other edit is refused.
 */
const SETTING_COMMANDS: ReadonlySet<string> = new Set([
  setEntityProperty.name,
  setQuality.name,
  setRecipe.name,
  setModules.name,
  setControlBehavior.name,
  replaceEntity.name
])

export const isSettingCommand = (command: { readonly name: string }): boolean =>
  SETTING_COMMANDS.has(command.name)

export interface SetVariantEntitiesArgs {
  /** All own settings after the edit (`captureSettings`). */
  entities: readonly VariantEntity[]
  /** The undo label and merge key of the entity edit they come from. */
  label: string
  mergeKey?: string
}

/** Own entity settings after an edit of the resolved entities (10 § Entity settings). */
export const setVariantEntities = defineStateCommand<SetVariantEntitiesArgs>({
  name: 'setVariantEntities',
  label: (args) => args.label,
  mergeKey: (args) =>
    args.mergeKey === undefined ? undefined : `setVariantEntities:${args.mergeKey}`,
  run(draft, args) {
    const variant = variantOf(draft)
    // An edit that changed nothing adds no undo step.
    if (json(args.entities) === json(variant.entities ?? [])) return
    if (args.entities.length > 0) variant.entities = [...args.entities]
    else delete variant.entities
  }
})

export interface ClearVariantEntityArgs {
  /** Index in `entities`. */
  at: number
  /** Index in its `settings`; absent drops them all. */
  setting?: number
  /** The setting's or the entity's title, for the undo label. */
  title: string
  /** Removing an orphan, not inheriting. */
  orphan?: boolean
}

/** Inherit: drops an entity's own settings, or one of them. Also removes an orphan. */
export const clearVariantEntity = defineStateCommand<ClearVariantEntityArgs>({
  name: 'clearVariantEntity',
  label: (args) => (args.orphan ? `Remove ${args.title}` : `Inherit ${args.title}`),
  run(draft, args) {
    const variant = variantOf(draft)
    const entity = variant.entities?.[args.at]
    if (!entity || (args.setting !== undefined && !entity.settings[args.setting]))
      throw new CommandRejected('That entity setting no longer exists.')
    if (args.setting !== undefined && entity.settings.length > 1)
      entity.settings.splice(args.setting, 1)
    else variant.entities!.splice(args.at, 1)
    if (variant.entities!.length === 0) delete variant.entities
  }
})

export interface ExcludeVariantEntitiesArgs {
  /** Keys of the base entities to leave out (`excludeKeys`). */
  keys: readonly VariantEntityKey[]
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const entityCount = (n: number): string => counted(n, 'entity', 'entities')

/** Leaves entities of the base out of the variant (10 § Excluded entities). */
export const excludeVariantEntities = defineStateCommand<ExcludeVariantEntitiesArgs>({
  name: 'excludeVariantEntities',
  label: (args) => `Exclude ${entityCount(args.keys.length)}`,
  run(draft, args) {
    const variant = variantOf(draft)
    const had = variant.excluded ?? []
    const known = new Set(had.map((key) => json(key)))
    const fresh = args.keys.filter((key) => !known.has(json(key)))
    if (fresh.length === 0) return
    if (had.length + fresh.length > MAX_VARIANT_ENTITIES)
      throw new CommandRejected(
        `A variant can exclude at most ${MAX_VARIANT_ENTITIES.toLocaleString('en')} entities.`
      )
    if (variant.excluded) variant.excluded.push(...fresh)
    else variant.excluded = [...fresh]
  }
})

export interface IncludeVariantEntitiesArgs {
  /** Positions in `excluded`. */
  at: readonly number[]
  /** Removing orphans, not including entities again. */
  orphan?: boolean
}

/** Includes excluded entities again, or removes exclusions whose entity is gone. */
export const includeVariantEntities = defineStateCommand<IncludeVariantEntitiesArgs>({
  name: 'includeVariantEntities',
  label: (args) => {
    const n = new Set(args.at).size
    return args.orphan
      ? `Remove ${counted(n, 'exclusion', 'exclusions')}`
      : `Include ${entityCount(n)}`
  },
  run(draft, args) {
    const variant = variantOf(draft)
    const had = variant.excluded ?? []
    const at = new Set(args.at)
    if (at.size === 0) return
    if ([...at].some((i) => !had[i]))
      throw new CommandRejected('That excluded entity is no longer excluded.')
    const left = had.filter((_, i) => !at.has(i))
    if (left.length > 0) variant.excluded = left
    else delete variant.excluded
  }
})

export type VariantIcons = { index: number; signal: VariantSignal }[] | null

export type SetVariantMetaArgs =
  | { field: 'label' | 'description'; value: string | undefined }
  | { field: 'icons'; value: VariantIcons | undefined }

/** Key order of a definition, as the schema lists it. */
const META_ORDER = [
  'version',
  'base',
  'label',
  'description',
  'icons',
  'values',
  'names',
  'variables',
  'formulas',
  'relations',
  'entities',
  'excluded'
] as const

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
