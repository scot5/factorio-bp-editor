import { jsonEqual } from '../analysis/match'
import type { BlueprintEnvelope, JsonObject } from '../codec'
import type { BlueprintEntity, BlueprintTile } from '../model'
import { getNode } from '../model/book'
import type { Instance } from './types'

/**
 * Locking (docs/spec/11-sub-blueprints.md § Locking): an instance's entities,
 * the wires among them and its tiles change only through the sub-blueprint
 * commands. `execute` checks every other edit with `lockProblem`, so property
 * edits, Raw JSON, agent ops and later commands are refused alike.
 */

/** Instances by book path, as `DocumentLinks.instances` holds them. */
export type InstancesByPath = Readonly<Record<string, readonly Instance[]>>

/** The message an edit to the inside of an instance is refused with. */
export const lockMessage = (instance: Pick<Instance, 'title'>): string =>
  `Part of sub-blueprint ${instance.title || 'without a title'}. Edit the source, or detach it.`

/** The instance each member entity belongs to, by the parent's `entity_number`. */
export function lockedMembers(instances: readonly Instance[]): Map<number, Instance> {
  const members = new Map<number, Instance>()
  for (const instance of instances)
    for (const m of instance.members) members.set(m.entity, instance)
  return members
}

const cellKey = (x: number, y: number): string => `${x},${y}`

/** The instance each placed tile cell belongs to, by `"x,y"` of its top-left corner. */
export function lockedCells(instances: readonly Instance[]): Map<string, Instance> {
  const cells = new Map<string, Instance>()
  for (const instance of instances)
    for (const t of instance.tiles) cells.set(cellKey(t.x, t.y), instance)
  return cells
}

/**
 * The book path a links key stands for: every key `pathKey` writes, whatever
 * the slot indexes and depth (the sim file's `pathOfKey` bounds them).
 */
function pathOf(key: string): number[] | undefined {
  if (key === '') return []
  const path = key.split('/').map(Number)
  return path.every((n) => Number.isSafeInteger(n) && n >= 0) ? path : undefined
}

/**
 * The lock message for the first instance an edit changed the inside of, or
 * `undefined`. Blueprints the edit did not touch are skipped by identity
 * (Immer keeps untouched objects). A blueprint that moved or went away (book
 * edits) is left to the book commands, which keep links with their blueprint.
 */
export function lockProblem(
  before: BlueprintEnvelope,
  after: BlueprintEnvelope,
  instances: InstancesByPath | undefined
): string | undefined {
  for (const [key, list] of Object.entries(instances ?? {})) {
    if (!list.length) continue
    const path = pathOf(key)
    if (!path) continue
    const old = getNode(before, path)
    const now = getNode(after, path)
    if (old?.kind !== 'blueprint' || now?.kind !== 'blueprint' || old.payload === now.payload)
      continue
    const problem = changedInside(old.payload, now.payload, list)
    if (problem) return lockMessage(problem)
  }
  return undefined
}

/** The first instance whose members, inner wires or tiles differ between two versions of a blueprint. */
function changedInside(
  before: JsonObject,
  after: JsonObject,
  instances: readonly Instance[]
): Instance | undefined {
  const members = lockedMembers(instances)
  return (
    changedMember(before, after, members) ??
    changedWire(before, after, members) ??
    changedTile(before, after, instances)
  )
}

function membersOf(
  blueprint: JsonObject,
  members: ReadonlyMap<number, Instance>
): Map<number, BlueprintEntity> {
  const found = new Map<number, BlueprintEntity>()
  const entities = blueprint['entities']
  if (!Array.isArray(entities)) return found
  for (const e of entities as unknown as BlueprintEntity[])
    if (members.has(e.entity_number)) found.set(e.entity_number, e)
  return found
}

function changedMember(
  before: JsonObject,
  after: JsonObject,
  members: ReadonlyMap<number, Instance>
): Instance | undefined {
  if (before['entities'] === after['entities']) return undefined
  const old = membersOf(before, members)
  const now = membersOf(after, members)
  for (const [number, instance] of members) {
    const a = old.get(number)
    const b = now.get(number)
    if (a !== b && !jsonEqual(a, b)) return instance
  }
  return undefined
}

/** Wires with both ends in one instance, as `"<instance id>|<wire>"`. */
function innerWires(blueprint: JsonObject, members: ReadonlyMap<number, Instance>): Set<string> {
  const keys = new Set<string>()
  const wires = blueprint['wires']
  if (!Array.isArray(wires)) return keys
  for (const w of wires) {
    if (!Array.isArray(w)) continue
    const [a, ca, b, cb] = w as number[]
    const instance = members.get(a!)
    if (!instance || members.get(b!) !== instance) continue
    const [first, second] =
      a! < b! || (a === b && ca! <= cb!)
        ? [`${a}:${ca}`, `${b}:${cb}`]
        : [`${b}:${cb}`, `${a}:${ca}`]
    keys.add(`${instance.id}|${first}-${second}`)
  }
  return keys
}

function changedWire(
  before: JsonObject,
  after: JsonObject,
  members: ReadonlyMap<number, Instance>
): Instance | undefined {
  if (before['wires'] === after['wires']) return undefined
  const old = innerWires(before, members)
  const now = innerWires(after, members)
  const byId = new Map([...members.values()].map((i) => [i.id, i]))
  const differs = (key: string, other: ReadonlySet<string>): boolean => !other.has(key)
  const key = [...old].find((k) => differs(k, now)) ?? [...now].find((k) => differs(k, old))
  return key === undefined ? undefined : byId.get(key.slice(0, key.lastIndexOf('|')))
}

function tileNames(blueprint: JsonObject): Map<string, string> {
  const names = new Map<string, string>()
  const tiles = blueprint['tiles']
  if (!Array.isArray(tiles)) return names
  for (const t of tiles as unknown as BlueprintTile[])
    names.set(cellKey(t.position.x, t.position.y), t.name)
  return names
}

function changedTile(
  before: JsonObject,
  after: JsonObject,
  instances: readonly Instance[]
): Instance | undefined {
  if (before['tiles'] === after['tiles']) return undefined
  const old = tileNames(before)
  const now = tileNames(after)
  for (const [cell, instance] of lockedCells(instances))
    if (old.get(cell) !== now.get(cell)) return instance
  return undefined
}
