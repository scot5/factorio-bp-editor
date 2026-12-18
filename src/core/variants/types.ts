import { z } from 'zod'
import { isJsonObject, type JsonObject } from '../codec'
import { relationOf, RelationSchema, type Relation } from './relations'

/**
 * Variant definitions and the base blueprint's parameters
 * (docs/spec/10-variants.md § Variant definition, § Background).
 */

export const VARIANT_VERSION = 1
/** Circuit values are 32-bit signed integers. */
const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647
/** Placeholder prototypes the game substitutes: `parameter-0` … `parameter-9`. */
const PLACEHOLDER = /^parameter-\d$/

export const isPlaceholder = (name: unknown): name is string =>
  typeof name === 'string' && PLACEHOLDER.test(name)

const SignalSchema = z.object({
  type: z.string().min(1).max(100).optional(),
  name: z.string().min(1).max(200),
  quality: z.string().min(1).max(100).optional()
})

const KeySchema = z.object({
  id: z.string().max(200).optional(),
  name: z.string().max(500).optional(),
  index: z.int().nonnegative(),
  count: z.int().nonnegative().optional(),
  number: z.string().max(100).optional(),
  formula: z.string().max(1000).optional(),
  /** A value in the settings that is no parameter (§ Settings values). */
  setting: z.literal(true).optional()
})

const ValueSchema = z.discriminatedUnion('type', [
  z.object({ key: KeySchema, type: z.literal('id'), value: SignalSchema }),
  z.object({
    key: KeySchema,
    type: z.literal('number'),
    value: z.int().min(INT32_MIN).max(INT32_MAX)
  })
])

/** The longest parameter name a variant sets. */
export const MAX_PARAMETER_NAME = 500

/** A parameter's own name in the variant (§ Renaming). */
const NameSchema = z.object({
  key: KeySchema,
  type: z.enum(['id', 'number']),
  name: z.string().min(1).max(MAX_PARAMETER_NAME)
})

/** The longest formula variable a variant sets. */
export const MAX_VARIABLE = 100
/** A formula variable: a name the formula parser reads, never a game variable (`p0_s`). */
const VARIABLE = /^[A-Za-z_]\w*$/
const GAME_VARIABLE = /^p\d+_(?:s|t|r|i[1-6])$/

/** Whether a formula reads `name` from the game data (`p0_s`), not from another entry. */
export const isGameVariable = (name: string): boolean => GAME_VARIABLE.test(name)

/** Whether `name` can be a number parameter's formula variable (10 § Renaming). */
export const isVariableName = (name: string): boolean =>
  name.length <= MAX_VARIABLE && VARIABLE.test(name) && !isGameVariable(name)

/** A number parameter's formula variable in the variant (§ Renaming). */
const VariableSchema = z.object({
  key: KeySchema,
  type: z.literal('number'),
  variable: z.string().min(1).max(MAX_VARIABLE).refine(isVariableName)
})

/** The longest formula a variant sets. */
export const MAX_FORMULA = 1_000

/** A number parameter's own formula in the variant (§ Formulas), in the base's names. */
const FormulaSchema = z.object({
  key: KeySchema,
  type: z.literal('number'),
  formula: z.string().min(1).max(MAX_FORMULA)
})

/**
 * What an id parameter depends on in the variant (§ Dependencies), in the
 * base's names; `null` makes it independent.
 */
const ParameterRelationSchema = z.object({
  key: KeySchema,
  type: z.literal('id'),
  relation: RelationSchema.nullable()
})

/** The longest label and description a definition keeps. */
export const MAX_VARIANT_LABEL = 10_000
export const MAX_VARIANT_DESCRIPTION = 50_000

/** How deep an own entity setting reaches; changes below that are stored whole. */
export const MAX_SETTING_DEPTH = 8
/** The most entities a variant has own settings for, and the most it excludes. */
export const MAX_VARIANT_ENTITIES = 1_000

/**
 * Entity keys a variant never sets (§ Entity settings): which entities there
 * are, and where, always comes from the base.
 */
export const FIXED_ENTITY_KEYS: ReadonlySet<string> = new Set([
  'entity_number',
  'name',
  'position',
  'direction',
  'orientation',
  'mirror'
])

/** How an entity's own settings find it again after the base changes (§ Entity settings). */
const EntityKeySchema = z.object({
  name: z.string().min(1).max(200),
  position: z.object({ x: z.number(), y: z.number() }),
  /** Hash of the entity's settings in the base. */
  hash: z.string().max(32),
  /** Another entity of this prototype had the same settings. */
  shared: z.literal(true).optional(),
  /** It was the only entity of its prototype. */
  only: z.literal(true).optional()
})

const EntitySettingSchema = z.object({
  /** Object keys from the entity down, e.g. `['control_behavior', 'circuit_enabled']`. */
  path: z
    .array(
      z
        .string()
        .max(200)
        .refine((key) => key !== '__proto__')
    )
    .min(1)
    .max(MAX_SETTING_DEPTH)
    .refine((path) => !FIXED_ENTITY_KEYS.has(path[0]!)),
  /** Absent: the variant removes the key. */
  value: z.json().optional()
})

/** The settings of one entity that the variant has its own value for (§ Entity settings). */
export const VariantEntitySchema = z.object({
  key: EntityKeySchema,
  settings: z.array(EntitySettingSchema).min(1).max(1_000)
})

export const VariantDefSchema = z.object({
  version: z.literal(VARIANT_VERSION),
  base: z.string().regex(/^[0-9a-f-]{36}$/),
  label: z.string().max(MAX_VARIANT_LABEL).optional(),
  description: z.string().max(MAX_VARIANT_DESCRIPTION).optional(),
  icons: z
    .array(z.object({ index: z.int().min(1).max(4), signal: SignalSchema }))
    .max(4)
    .nullable()
    .optional(),
  values: z.array(ValueSchema).max(1_000),
  names: z.array(NameSchema).max(1_000).optional(),
  variables: z.array(VariableSchema).max(1_000).optional(),
  formulas: z.array(FormulaSchema).max(1_000).optional(),
  relations: z.array(ParameterRelationSchema).max(1_000).optional(),
  entities: z.array(VariantEntitySchema).max(MAX_VARIANT_ENTITIES).optional(),
  /** Entities of the base the variant leaves out (§ Excluded entities). */
  excluded: z.array(EntityKeySchema).max(MAX_VARIANT_ENTITIES).optional()
})

/** How a parameter is found again (§ Matching); shared with sub-blueprint instances. */
export const ParameterKeySchema = KeySchema

/**
 * The parameter changes of a definition alone: what a sub-blueprint instance
 * can have of its own (docs/spec/11-sub-blueprints.md § Own parameters).
 */
export const ParameterChangesSchema = VariantDefSchema.pick({
  values: true,
  names: true,
  variables: true,
  formulas: true,
  relations: true
})
export type ParameterChanges = z.infer<typeof ParameterChangesSchema>

/**
 * How a value finds its parameter again after the base changes (§ Matching):
 * what the parameter looked like when the value was set.
 */
export type ParameterKey = z.infer<typeof KeySchema>
export type ParameterValue = z.infer<typeof ValueSchema>
export type VariantName = z.infer<typeof NameSchema>
export type VariantVariable = z.infer<typeof VariableSchema>
export type VariantFormula = z.infer<typeof FormulaSchema>
export type VariantRelation = z.infer<typeof ParameterRelationSchema>
export type VariantEntityKey = z.infer<typeof EntityKeySchema>
export type VariantEntitySetting = z.infer<typeof EntitySettingSchema>
export type VariantEntity = z.infer<typeof VariantEntitySchema>
export type VariantDef = z.infer<typeof VariantDefSchema>
/** A signal, item, fluid or recipe value: `type` absent means item, as the game writes it. */
export type VariantSignal = z.infer<typeof SignalSchema>

/** One entry of a blueprint's `parameters`, as read for variants. */
export interface BaseParameter {
  /** Position in the `parameters` list. */
  index: number
  type: 'id' | 'number'
  /** Id entries: `parameter-N`, or the real signal they name. */
  id?: string
  name?: string
  /** Id entries: the parameter it is an ingredient or a product of (§ Dependencies). */
  relation?: Relation
  /** Number entries: the value, as the game writes it (a string). */
  number?: string
  formula?: string
  /** Number entries: the name other formulas read this value by. */
  variable?: string
  /** A number computed from its formula. */
  dependent: boolean
  /**
   * `false` when the game lists the entry but does not ask for it:
   * `parameter: false` (id entries) or `not-parametrised: true` (number
   * entries, as 2.1 writes them).
   */
  asked: boolean
  /**
   * Not an entry of `parameters`: a signal, recipe or amount in the settings
   * that no entry covers (§ Settings values). Its `index` is past the list.
   */
  setting?: true
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** The id and number entries of a blueprint's `parameters`; anything else is skipped. */
export function parametersOf(blueprint: JsonObject): BaseParameter[] {
  const list = blueprint['parameters']
  if (!Array.isArray(list)) return []
  const out: BaseParameter[] = []
  list.forEach((entry, index) => {
    if (!isJsonObject(entry)) return
    const type = entry['type']
    if (type !== 'id' && type !== 'number') return
    const id = text(entry['id'])
    const name = text(entry['name'])
    const number = text(entry['number'])
    const formula = text(entry['formula'])
    const variable = text(entry['variable'])
    const relation = type === 'id' ? relationOf(entry) : undefined
    out.push({
      index,
      type,
      ...(type === 'id' && id !== undefined ? { id } : {}),
      ...(name === undefined ? {} : { name }),
      ...(type === 'number' && number !== undefined ? { number } : {}),
      ...(formula === undefined ? {} : { formula }),
      ...(type === 'number' && variable ? { variable } : {}),
      ...(relation ? { relation } : {}),
      dependent: entry['dependent'] === true,
      asked: entry['parameter'] !== false && entry['not-parametrised'] !== true
    })
  })
  return out
}

/** The key a value set on `parameter` gets (§ Matching). */
export function keyOf(parameter: BaseParameter, all: readonly BaseParameter[]): ParameterKey {
  if (parameter.setting)
    return {
      ...(parameter.id === undefined ? {} : { id: parameter.id }),
      index: parameter.index,
      ...(parameter.number === undefined ? {} : { number: parameter.number }),
      setting: true
    }
  return {
    ...(parameter.id === undefined ? {} : { id: parameter.id }),
    ...(parameter.name === undefined ? {} : { name: parameter.name }),
    index: parameter.index,
    count: all.filter((p) => p.type === parameter.type && !p.setting).length,
    ...(parameter.number === undefined ? {} : { number: parameter.number }),
    ...(parameter.formula === undefined ? {} : { formula: parameter.formula })
  }
}

/** A number entry's value as a whole number, or undefined (blank, fractional, not a number). */
export function wholeNumber(text: string | undefined): number | undefined {
  return text !== undefined && /^-?\d+$/.test(text) ? Number(text) : undefined
}

/** A variant definition read from untrusted JSON, or null when it does not parse. */
export function readVariantDef(value: unknown): VariantDef | null {
  const parsed = VariantDefSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
