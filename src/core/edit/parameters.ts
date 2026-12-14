import { current, isDraft } from 'immer'
import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import type { PrototypeDb } from '../prototypes'
import { lockedMembers } from '../subbp/lock'
import { entryKey, instanceEntryKeys } from '../subbp/parameters'
import type { Instance } from '../subbp/types'
import { renameFormulaVariables, settingSignals } from '../variants/fields'
import type { Relation } from '../variants/relations'
import {
  renameFormulas,
  resolveVariant,
  writeEntryFlag,
  writeEntryText,
  writeRelation
} from '../variants/resolve'
import { parameterTitle } from '../variants/rows'
import { variantTargets } from '../variants/targets'
import {
  isPlaceholder,
  isVariableName,
  keyOf,
  MAX_FORMULA,
  MAX_PARAMETER_NAME,
  parametersOf,
  wholeNumber,
  type BaseParameter,
  type VariantSignal
} from '../variants/types'
import { ITEM_ORDER } from './book'
import { CommandRejected } from './command'
import { rootBlueprint } from './item'
import { copy, json } from './properties'
import { defineStateCommand, type EditState } from './state'
import { insertKey } from './wires'

/**
 * Edits of a blueprint's own parameters (docs/spec/05-editing.md
 * § Parameters). A value is written as a variant's is (10 § Resolving), but
 * into the blueprint itself: the settings that use the parameter change with
 * it. Entries a sub-blueprint instance holds belong to its source (11
 * § Parameters), and so do the settings of its entities.
 */

/** The game's placeholders: `parameter-0` … `parameter-9`. */
const PLACEHOLDERS = Array.from({ length: 10 }, (_, i) => `parameter-${i}`)

export type ParameterChange =
  /** An item, fluid, signal or recipe to fill in, or a placeholder to ask for it. */
  | { value: VariantSignal }
  | { number: number }
  /** Whether the game asks for it. An id that names a signal gets a free placeholder. */
  | { asked: boolean }
  /** Empty removes it. */
  | { name: string }
  | { variable: string }
  | { formula: string }
  | { relation: Relation | null }

export interface SetParameterArgs {
  /** Place in the `parameters` list. */
  index: number
  change: ParameterChange
  /** The parameter's title, for the undo label. */
  title: string
  /** For the warnings about a value of the wrong kind. */
  db?: PrototypeDb | null
}

const LABELS: Record<string, (title: string) => string> = {
  name: (title) => `Rename ${title}`,
  asked: (title) => `Set whether the game asks for ${title}`,
  variable: (title) => `Set the variable of ${title}`,
  formula: (title) => `Set the formula of ${title}`,
  relation: (title) => `Set what ${title} depends on`
}

/** Changes one thing about a parameter. */
export const setParameter = defineStateCommand<SetParameterArgs>({
  name: 'setParameter',
  label: ({ change, title }) =>
    (LABELS[Object.keys(change)[0]!] ?? ((t: string) => `Set ${t}`))(title),
  mergeKey: ({ change, index }) => ('number' in change ? `setParameter:${index}` : undefined),
  run(draft, { index, change, db }) {
    const edit = new ParameterEdit(draft)
    edit.change(index, change, db ?? undefined)
    return { warnings: edit.finish() }
  }
})

export interface AddParameterArgs {
  /** Place among `variantTargets`: a signal or an amount in the settings that is no parameter. */
  index: number
  title: string
}

/**
 * Makes a signal or an amount in the settings a parameter, as ticking it in
 * the game's dialog does: a signal becomes a free placeholder.
 */
export const addParameter = defineStateCommand<AddParameterArgs>({
  name: 'addParameter',
  label: ({ title }) => `Add parameter ${title}`,
  run(draft, { index }) {
    const edit = new ParameterEdit(draft)
    edit.add(index)
    return { warnings: edit.finish() }
  }
})

export interface RemoveParameterArgs {
  index: number
  title: string
}

/** Takes a parameter out of the list. The settings that use it stay as they are. */
export const removeParameter = defineStateCommand<RemoveParameterArgs>({
  name: 'removeParameter',
  label: ({ title }) => `Remove parameter ${title}`,
  run(draft, { index }) {
    const edit = new ParameterEdit(draft)
    edit.remove(index)
    return { warnings: edit.finish() }
  }
})

export interface MoveParameterArgs {
  index: number
  /** Its new place in the list. */
  to: number
  title: string
}

/** Moves a parameter in the list: the game reads it from top to bottom. */
export const moveParameter = defineStateCommand<MoveParameterArgs>({
  name: 'moveParameter',
  label: ({ title }) => `Move parameter ${title}`,
  run(draft, { index, to }) {
    const list = rootBlueprint(draft.envelope)['parameters']
    if (!Array.isArray(list) || !(index in list) || !(to in list))
      throw new CommandRejected('That parameter no longer exists.')
    if (index !== to) list.splice(to, 0, ...list.splice(index, 1))
  }
})

/** The instance that holds each entry of a parent's list, by `entryKey` (11 § Parameters). */
export function heldEntries(instances: readonly Instance[] | undefined): Map<string, Instance> {
  const held = new Map<string, Instance>()
  for (const instance of instances ?? [])
    for (const key of instanceEntryKeys(instance)) if (!held.has(key)) held.set(key, instance)
  return held
}

/** One edit: worked out on plain data, and what differs written into the draft at the end. */
class ParameterEdit {
  private readonly target: JsonObject
  /** The blueprint before the edit. */
  private readonly before: JsonObject
  /** The blueprint after it; its parts that did not change are `before`'s. */
  private after: JsonObject
  private list: JsonValue[]
  private readonly instances: readonly Instance[]
  private readonly warnings: string[] = []

  constructor(draft: EditState) {
    this.target = rootBlueprint(draft.envelope)
    this.before = plain(this.target)
    this.after = this.before
    const list = this.before['parameters']
    this.list = Array.isArray(list) ? copy(list) : []
    this.instances = plain(draft.links.instances ?? [])
  }

  change(index: number, change: ParameterChange, db?: PrototypeDb): void {
    const { entry, parameter } = this.entryAt(index)
    if ('value' in change) this.setId(parameter, change.value, db)
    else if ('number' in change) this.setNumber(parameter, change.number)
    else if ('asked' in change) this.setAsked(entry, parameter, change.asked)
    else if ('name' in change) setText(entry, 'name', change.name, MAX_PARAMETER_NAME)
    else if ('relation' in change) {
      only(parameter, 'id')
      if (change.relation?.of === parameter.id)
        throw new CommandRejected('A parameter cannot depend on itself.')
      writeRelation(entry, change.relation)
    } else {
      only(parameter, 'number')
      if ('variable' in change) this.setVariable(entry, parameter, change.variable)
      else setFormula(entry, change.formula)
    }
    this.checkHeld()
  }

  add(index: number): void {
    const target = variantTargets(this.before).find((p) => p.index === index)
    if (!target?.setting) throw new CommandRejected('That value is no longer in the settings.')
    if (target.type === 'number') {
      this.list.push({ type: 'number', number: target.number! })
      return
    }
    // An entry for the signal first, which is then ticked like any other.
    this.list.push({ type: 'id', id: target.id!, parameter: false })
    this.after = { ...this.before, parameters: this.list }
    this.fill(parametersOf(this.after).at(-1)!, { name: this.freePlaceholder() })
  }

  remove(index: number): void {
    const { entry, parameter } = this.entryAt(index)
    const holder = heldEntries(this.instances).get(entryKey(entry) ?? '')
    if (holder) throw new CommandRejected(heldMessage(parameter, holder))
    this.list.splice(index, 1)
  }

  /** Writes what changed into the draft. */
  finish(): string[] {
    const list = this.target['parameters']
    if (json(list ?? null) !== json(this.list)) {
      if (!this.list.length) delete this.target['parameters']
      else if (Array.isArray(list)) this.writeList(list)
      else insertKey(this.target, 'parameters', this.list, ITEM_ORDER.blueprint)
    }
    for (const key of ['schedules', 'icons'])
      if (json(this.after[key] ?? null) !== json(this.before[key] ?? null))
        this.target[key] = this.after[key]!
    this.writeEntities()
    return this.warnings
  }

  /** Changed entries alone, so an undo step holds no more than it must. */
  private writeList(list: JsonValue[]): void {
    if (list.length !== this.list.length) {
      this.target['parameters'] = this.list
      return
    }
    this.list.forEach((entry, i) => {
      if (json(list[i]) !== json(entry)) list[i] = entry
    })
  }

  private writeEntities(): void {
    const old = this.before['entities']
    const now = this.after['entities']
    if (old === now || !Array.isArray(old) || !Array.isArray(now)) return
    const target = this.target['entities'] as JsonValue[]
    const members = lockedMembers(this.instances)
    const kept = new Set<string>()
    now.forEach((entity, i) => {
      if (json(entity) === json(old[i])) return
      const member = members.get((entity as JsonObject)['entity_number'] as number)
      if (member && !this.throughMembers) kept.add(member.title)
      else target[i] = entity
    })
    if (kept.size)
      this.warnings.push(
        `${[...kept].join(' and ')} also ${kept.size === 1 ? 'uses' : 'use'} the old value; the settings of a sub-blueprint stay as they are.`
      )
  }

  /**
   * Whether members of instances are written too, which the lock check then
   * refuses (11 § Locking): a placeholder they use would lose its entry.
   */
  private throughMembers = false

  private entryAt(index: number): { entry: JsonObject; parameter: BaseParameter } {
    const entry = this.list[index]
    const parameter = parametersOf(this.before).find((p) => p.index === index)
    if (!isJsonObject(entry) || !parameter)
      throw new CommandRejected('That parameter no longer exists.')
    return { entry, parameter }
  }

  private setId(parameter: BaseParameter, value: VariantSignal, db?: PrototypeDb): void {
    only(parameter, 'id')
    this.throughMembers = isPlaceholder(parameter.id)
    this.fill(parameter, value, db)
  }

  /** Writes an id or a number as a variant's value is, into the list and the settings. */
  private fill(parameter: BaseParameter, value: VariantSignal | number, db?: PrototypeDb): void {
    const base = this.after
    const key = keyOf(parameter, variantTargets(base))
    const result = resolveVariant(
      base,
      {
        values: [
          typeof value === 'number' ? { key, type: 'number', value } : { key, type: 'id', value }
        ]
      },
      db
    )
    this.after = result.blueprint
    this.list = result.blueprint['parameters'] as JsonValue[]
    this.warnings.push(
      ...result.warnings.map((w) =>
        w.message
          .replaceAll('in the base', 'here')
          .replaceAll('which this variant fills in', 'which is filled in')
      )
    )
  }

  private setNumber(parameter: BaseParameter, value: number): void {
    only(parameter, 'number')
    if (wholeNumber(parameter.number) !== undefined) this.fill(parameter, value)
    // A blank or fractional number stands for no setting.
    else (this.list[parameter.index] as JsonObject)['number'] = String(value)
  }

  private setAsked(entry: JsonObject, parameter: BaseParameter, asked: boolean): void {
    if (parameter.type === 'number') {
      writeEntryFlag(entry, 'not-parametrised', asked ? undefined : true)
      return
    }
    if (isPlaceholder(parameter.id)) {
      if (!asked)
        throw new CommandRejected(
          'Pick an item, fluid, signal or recipe to fill in, so the game need not ask for it.'
        )
      writeEntryFlag(entry, 'parameter', undefined)
    } else if (asked) this.fill(parameter, { name: this.freePlaceholder() })
    else writeEntryFlag(entry, 'parameter', false)
  }

  private setVariable(entry: JsonObject, parameter: BaseParameter, text: string): void {
    const variable = text.trim()
    if (!variable) {
      delete entry['variable']
      return
    }
    if (!isVariableName(variable))
      throw new CommandRejected(
        'A variable is a letter or _ followed by letters, digits or _ (at most 100), and not a game variable such as p0_s.'
      )
    writeEntryText(entry, 'variable', variable)
    // The formulas that read it follow.
    if (parameter.variable === undefined) return
    const renamed = new Map([[parameter.variable, variable]])
    renameFormulas(this.list, (formula) => renameFormulaVariables(formula, renamed))
  }

  /** The first placeholder neither the list nor the settings use. */
  private freePlaceholder(): string {
    const used = new Set<string | undefined>([
      ...parametersOf(this.before).map((p) => p.id),
      ...settingSignals(this.before).keys()
    ])
    const free = PLACEHOLDERS.find((name) => !used.has(name))
    if (!free)
      throw new CommandRejected(
        'All ten placeholders (parameter-0 to parameter-9) are in use, so the game could not ask for another one.'
      )
    return free
  }

  /** An entry an instance holds takes its source's contents on every update, so it is changed there. */
  private checkHeld(): void {
    if (!this.instances.length) return
    const held = heldEntries(this.instances)
    for (const parameter of parametersOf(this.before)) {
      const old = (this.before['parameters'] as JsonValue[])[parameter.index]!
      const holder = held.get(entryKey(old) ?? '')
      if (holder && json(old) !== json(this.list[parameter.index]))
        throw new CommandRejected(heldMessage(parameter, holder))
    }
  }
}

const heldMessage = (parameter: BaseParameter, holder: Instance): string =>
  `${parameterTitle(parameter)} comes from sub-blueprint ${holder.title || 'without a title'}. Change it in that sub-blueprint's own parameters, or in its source.`

const plain = <T extends object>(value: T): T =>
  isDraft(value) ? (current(value as never) as T) : value

function only(parameter: BaseParameter, type: BaseParameter['type']): void {
  if (parameter.type !== type) throw new CommandRejected('That parameter is of another type.')
}

/** Writes a text, or removes it when it is empty. */
function setText(entry: JsonObject, key: 'name' | 'formula', text: string, max: number): void {
  const value = text.trim()
  if (value.length > max)
    throw new CommandRejected(`The ${key} is too long: at most ${max} characters.`)
  if (value) writeEntryText(entry, key, value)
  else delete entry[key]
}

/** A number with a formula is worked out by the game; without one it is a plain number again. */
function setFormula(entry: JsonObject, text: string): void {
  setText(entry, 'formula', text, MAX_FORMULA)
  writeEntryFlag(entry, 'dependent', 'formula' in entry ? true : undefined)
}

/** The signals and amounts in the settings that are no parameter yet (`addParameter`). */
export const addableParameters = (blueprint: JsonObject): BaseParameter[] =>
  variantTargets(blueprint).filter((p) => p.setting)
