import { z } from 'zod'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import {
  addableParameters,
  addParameter,
  clearVariantFormula,
  clearVariantName,
  clearVariantRelation,
  clearVariantValue,
  clearVariantVariable,
  CommandRejected,
  moveParameter,
  removeParameter,
  setParameter,
  VARIANT_READ_ONLY,
  type CommandOutcome,
  type EditState,
  type ParameterChange
} from '../edit'
import { rootBlueprint } from '../edit/item'
import type { PrototypeDb } from '../prototypes'
import {
  MAX_FORMULA,
  MAX_PARAMETER_NAME,
  MAX_VARIABLE,
  parametersOf,
  parameterTitle,
  type BaseParameter
} from '../variants'
import { RelationSchema } from '../variants/relations'

/**
 * Agent ops on a blueprint's parameters (docs/spec/07-agent-acp.md § Write
 * tools). Each runs a command of `src/core/edit/parameters.ts`, as the
 * Parameters section does (05 § Parameters). `runParameterOp` is the one
 * place that maps an op to its command on a blueprint; on a variant,
 * `variant-ops.ts` does (10 § Agent access).
 */

const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

const index = z
  .int()
  .nonnegative()
  .describe('The entry’s index, as get_parameters lists it (after the ops before this one)')

/** One thing to change; strict, so two changes in one op are refused and not half applied. */
const change = z
  .union([
    z.strictObject({
      value: z
        .strictObject({
          name: z.string().min(1).max(200).describe('Signal, item, fluid or recipe name'),
          type: z
            .string()
            .min(1)
            .max(100)
            .optional()
            .describe('item (default), fluid, virtual, recipe, …')
        })
        .describe(
          'Id entries: written wherever the parameter is used, and no longer asked for. Another placeholder (parameter-0 to parameter-9) renames it instead'
        )
    }),
    z.strictObject({
      number: z
        .int()
        .min(INT32_MIN)
        .max(INT32_MAX)
        .describe('Number entries: replaces the number in every setting that holds it')
    }),
    z.strictObject({ asked: z.boolean().describe('Whether the game asks for it') }),
    z.strictObject({
      name: z.string().max(MAX_PARAMETER_NAME).describe('The name the game shows; "" removes it')
    }),
    z.strictObject({
      variable: z
        .string()
        .max(MAX_VARIABLE)
        .describe('Number entries: the name formulas read it by; "" removes it')
    }),
    z.strictObject({
      formula: z.string().max(MAX_FORMULA).describe('Number entries; "" removes it')
    }),
    z.strictObject({
      relation: RelationSchema.nullable().describe(
        'Id entries: what it depends on, of: the id of an entry above it; null: independent'
      )
    })
  ])
  .describe('Exactly one of value, number, asked, name, variable, formula, relation')

export const PARAMETER_OPS = [
  z.object({ op: z.literal('set_parameter'), index, change }),
  z.object({
    op: z.literal('add_parameter'),
    target: z
      .union([z.string().min(1).max(200), z.int().min(INT32_MIN).max(INT32_MAX)])
      .describe('A signal name or an amount in the settings, from addable in get_parameters')
  }),
  z.object({ op: z.literal('remove_parameter'), index }),
  z.object({
    op: z.literal('move_parameter'),
    index,
    to: z.int().nonnegative().describe('Its new index in the list')
  }),
  z.object({
    op: z.literal('clear_parameter'),
    index,
    field: z
      .enum(['value', 'name', 'variable', 'formula', 'relation'])
      .describe('Variants only: what follows the base again (value: also a number)')
  })
] as const

export type ParameterOp = z.infer<(typeof PARAMETER_OPS)[number]>
/** A parameter op that names an entry of the list. */
export type ParameterEntryOp = Exclude<ParameterOp, { op: 'add_parameter' }>

const PARAMETER_OP_NAMES: ReadonlySet<string> = new Set(PARAMETER_OPS.map((s) => s.shape.op.value))

/** Whether an op works on the blueprint's parameters. */
export const isParameterOp = (op: { op: string }): op is ParameterOp =>
  PARAMETER_OP_NAMES.has(op.op)

export interface ParameterOpContext {
  db: PrototypeDb | null
  /**
   * The entry an op was proposed on: keeps `found` the first time it is asked
   * for an op, and returns what it kept from then on. An index alone would
   * name another entry when the user leaves out an earlier op of the proposal
   * or edits the list meanwhile. Absent: the index is taken as it is.
   */
  proposedOn?: (op: ParameterEntryOp, found: BaseParameter | undefined) => BaseParameter | undefined
}

/** What tells entries apart. */
const IDENTITY = ['id', 'name', 'number', 'variable', 'formula'] as const

const shared = (a: BaseParameter, b: BaseParameter): number =>
  IDENTITY.filter((key) => a[key] !== undefined && a[key] === b[key]).length

/** The entry in the list that is `wanted`, which stood at `index`; undefined when it is gone. */
function sameEntry(
  list: readonly BaseParameter[],
  wanted: BaseParameter,
  index: number
): BaseParameter | undefined {
  const at = list.find((p) => p.index === index)
  if (at?.type === wanted.type && IDENTITY.every((key) => at[key] === wanted[key])) return at
  let best: BaseParameter | undefined
  let most = 0
  for (const p of list) {
    if (p.type !== wanted.type) continue
    // Elsewhere in the list, an entry with another name is another entry, whatever its value.
    if (p !== at && p.name !== wanted.name) continue
    const count = shared(p, wanted)
    if (count > most || (count === most && count > 0 && p === at)) {
      best = p
      most = count
    }
  }
  return best
}

/** The entry (or, for an add, the settings value) an op is about, as the blueprint is now. */
export function parameterTarget(
  blueprint: JsonObject,
  op: ParameterOp,
  ctx: ParameterOpContext
): BaseParameter | undefined {
  if (op.op === 'add_parameter') {
    const { target } = op
    return addableParameters(blueprint).find((p) =>
      typeof target === 'number'
        ? p.type === 'number' && Number(p.number) === target
        : p.type === 'id' && p.id === target
    )
  }
  const list = parametersOf(blueprint)
  const found = list.find((p) => p.index === op.index)
  const proposed = ctx.proposedOn?.(op, found)
  return proposed ? sameEntry(list, proposed, op.index) : found
}

/** Runs one parameter op on the edit state, with the command the Parameters section runs. */
export function runParameterOp(
  draft: EditState,
  op: ParameterOp,
  ctx: ParameterOpContext
): CommandOutcome | void {
  // A variant's ops run in `variant-ops.ts`, which has its base.
  if (draft.links.variant) throw new CommandRejected(VARIANT_READ_ONLY)
  if (op.op === 'clear_parameter')
    throw new CommandRejected('Only a variant has a base to follow: use set_parameter.')
  const target = parameterTarget(rootBlueprint(draft.envelope as BlueprintEnvelope), op, ctx)
  if (!target) throw new CommandRejected(missingParameter(op))
  const args = { index: target.index, title: parameterTitle(target) }
  switch (op.op) {
    case 'set_parameter':
      return setParameter.run(draft, { ...args, change: op.change as ParameterChange, db: ctx.db })
    case 'add_parameter':
      return addParameter.run(draft, args)
    case 'remove_parameter':
      return removeParameter.run(draft, args)
    case 'move_parameter':
      return moveParameter.run(draft, { ...args, to: op.to })
  }
}

/** Why an op names no entry. */
export function missingParameter(op: ParameterOp): string {
  return op.op === 'add_parameter'
    ? `${op.target} is not in the settings, or is a parameter already. Call get_parameters.`
    : `No parameter ${op.index}, or the list has changed. Call get_parameters.`
}

/** The index of the op's entry after the op; undefined when it was removed. */
export function parameterIndexAfter(
  op: ParameterOp,
  target: BaseParameter,
  after: JsonObject
): number | undefined {
  switch (op.op) {
    case 'set_parameter':
    case 'clear_parameter':
      return target.index
    case 'add_parameter':
      return parametersOf(after).at(-1)?.index
    case 'remove_parameter':
      return undefined
    case 'move_parameter':
      return op.to
  }
}

/** The command's label, with the title the entry had when the op ran ("Rename Stack"). */
export function describeParameterOp(op: ParameterOp, title?: string): string {
  if (op.op === 'add_parameter')
    return addParameter.label({ index: 0, title: title ?? String(op.target) })
  const args = { index: op.index, title: title ?? `#${op.index}` }
  switch (op.op) {
    case 'set_parameter':
      return setParameter.label({ ...args, change: op.change as ParameterChange })
    case 'remove_parameter':
      return removeParameter.label(args)
    case 'move_parameter':
      return moveParameter.label({ ...args, to: op.to })
    case 'clear_parameter':
      return CLEAR_LABELS[op.field]({ at: 0, title: args.title })
  }
}

const CLEAR_LABELS = {
  value: clearVariantValue.label,
  name: clearVariantName.label,
  variable: clearVariantVariable.label,
  formula: clearVariantFormula.label,
  relation: clearVariantRelation.label
} as const
