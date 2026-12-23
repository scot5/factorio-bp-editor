import { isJsonObject, type JsonObject } from '../codec'
import type { Blueprint } from '../model'
import type { PrototypeLookup } from '../prototypes'
import { addableParameters } from '../edit/parameters'
import { instanceBoxes, type Instance } from '../subbp'
import { amountUses, idUses, parametersOf, type BaseParameter, type ValueUses } from '../variants'

/**
 * What the editor knows about a blueprint beyond its entities, for the read
 * tools (docs/spec/07-agent-acp.md § Read tools): its sub-blueprint instances
 * (11) and its parameters (10 § Background).
 */

/** The instance an entity belongs to, by entity_number. */
export function memberIndex(instances: readonly Instance[]): Map<number, Instance> {
  const out = new Map<number, Instance>()
  for (const instance of instances) {
    for (const m of instance.members) out.set(m.entity, instance)
  }
  return out
}

/** For a page of entities: the instances among them with their entity_numbers there. */
export function instancesAmong(
  numbers: readonly number[],
  instances: readonly Instance[]
): { id: string; title: string; entities: number[] }[] | undefined {
  if (instances.length === 0) return undefined
  const byMember = memberIndex(instances)
  const found = new Map<Instance, number[]>()
  for (const n of numbers) {
    const instance = byMember.get(n)
    if (!instance) continue
    const list = found.get(instance) ?? []
    list.push(n)
    found.set(instance, list)
  }
  if (found.size === 0) return undefined
  return [...found].map(([i, entities]) => ({ id: i.id, title: i.title, entities }))
}

export interface InstanceRow {
  id: string
  title: string
  /** The library entry id of its source (a blueprint or a variant). */
  source: string
  placement: { offset: { x: number; y: number }; turns: number; mirror: boolean }
  /** Members' footprints and tile cells; absent when nothing is left of it. */
  box?: { left: number; top: number; right: number; bottom: number }
  entity_count: number
  tile_count: number
  own_parameters: boolean
  /** Only when one instance is asked for. */
  entity_numbers?: number[]
}

/** The blueprint's instances; with `id`, only that one, with its members' entity_numbers. */
export function instanceRows(
  blueprint: Blueprint,
  instances: readonly Instance[],
  lookup: PrototypeLookup,
  id?: string
): InstanceRow[] {
  const chosen = id === undefined ? instances : instances.filter((i) => i.id === id)
  const boxes = new Map(instanceBoxes(blueprint, chosen, lookup).map((b) => [b.instance, b.box]))
  return chosen.map((instance) => {
    const box = boxes.get(instance)
    const own = instance.overrides
    return {
      id: instance.id,
      title: instance.title,
      source: instance.source,
      placement: instance.placement,
      ...(box ? { box } : {}),
      entity_count: instance.members.length,
      tile_count: instance.tiles.length,
      own_parameters: own !== undefined && Object.values(own).some((list) => list.length > 0),
      ...(id === undefined ? {} : { entity_numbers: instance.members.map((m) => m.entity) })
    }
  })
}

export interface ParameterRow {
  index: number
  type: 'id' | 'number'
  id?: string
  name?: string
  number?: string
  formula?: string
  variable?: string
  dependent?: boolean
  /** false: the game lists it but does not ask for it. */
  asked: boolean
  depends_on?: { kind: string; of: string }
  /** entity_numbers whose settings use it. */
  used_by: number[]
  in_schedules?: boolean
  in_icons?: boolean
}

/** The blueprint's parameter entries, in order, with where each is used. */
export function parameterRows(blueprint: JsonObject): ParameterRow[] {
  return parametersOf(blueprint).map((p) => {
    const uses = usesOf(blueprint, p)
    return {
      index: p.index,
      type: p.type,
      ...(p.id === undefined ? {} : { id: p.id }),
      ...(p.name === undefined ? {} : { name: p.name }),
      ...(p.number === undefined ? {} : { number: p.number }),
      ...(p.formula === undefined ? {} : { formula: p.formula }),
      ...(p.variable === undefined ? {} : { variable: p.variable }),
      ...(p.dependent ? { dependent: true } : {}),
      asked: p.asked,
      ...(p.relation ? { depends_on: { kind: p.relation.kind, of: p.relation.of } } : {}),
      used_by: entityNumbers(blueprint, uses),
      ...(uses.schedules ? { in_schedules: true } : {}),
      ...(uses.icons ? { in_icons: true } : {})
    }
  })
}

/** entity_numbers whose settings use a parameter (or a value that could be one). */
export const usedBy = (blueprint: JsonObject, parameter: BaseParameter): number[] =>
  entityNumbers(blueprint, usesOf(blueprint, parameter))

/** The signals and amounts in the settings that `add_parameter` can make a parameter. */
export function addableRows(blueprint: JsonObject): { signals: string[]; amounts: number[] } {
  const addable = addableParameters(blueprint)
  return {
    signals: addable.flatMap((p) => (p.type === 'id' && p.id !== undefined ? [p.id] : [])),
    amounts: addable.flatMap((p) => (p.type === 'number' ? [Number(p.number)] : []))
  }
}

function entityNumbers(blueprint: JsonObject, uses: ValueUses): number[] {
  const list = blueprint['entities']
  const entities = Array.isArray(list) ? list : []
  return uses.entities.flatMap((i) => {
    const entity = entities[i]
    const n = isJsonObject(entity) ? entity['entity_number'] : undefined
    return typeof n === 'number' ? [n] : []
  })
}

function usesOf(blueprint: JsonObject, { type, id, number }: BaseParameter): ValueUses {
  if (type === 'id')
    return id ? idUses(blueprint, id) : { entities: [], schedules: false, icons: false }
  const amount = Number(number)
  return Number.isInteger(amount)
    ? amountUses(blueprint, amount)
    : { entities: [], schedules: false, icons: false }
}
