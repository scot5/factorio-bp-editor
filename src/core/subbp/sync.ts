import { current, isDraft } from 'immer'
import { collisionsWith } from '../analysis/collision'
import { alignmentOffset, jsonEqual, matchEntities } from '../analysis/match'
import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { appendList, entityIndex, remapReferences } from '../edit/clipboard'
import { CommandRejected } from '../edit/command'
import { removeReferences } from '../edit/entities'
import { nextEntityNumber } from '../edit/place'
import { copy } from '../edit/properties'
import { BLUEPRINT_ORDER, insertKey, wireConnectors } from '../edit/wires'
import type { Position } from '../geometry'
import { layoutBlueprint, type Blueprint, type BlueprintEntity, type BlueprintTile } from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import type { Materialised } from './materialise'
import { applyRenumbering, renumberPlaceholders, usedPlaceholders } from './parameters'
import { checkRailGrid, orient } from './place'
import type { Instance, Member, Placement } from './types'

/**
 * Bringing instances up to date with their source, or swapping them to
 * another (docs/spec/11-sub-blueprints.md § Updating an instance): align the
 * new source to the old members, match them with the diff's passes, and write
 * the difference into the parent, so unchanged entities keep their place,
 * their `entity_number` and their wires to the parent. Only what differs is
 * written, so an unchanged source changes nothing.
 *
 * Each instance is planned on plain data read once from the parent before the
 * update; wires, removals, train references and tiles are written in one pass
 * at the end (100 instances of a 200-entity source in well under a second).
 */

/** A source as an update needs it: materialised once, used for every instance of it. */
export interface SyncSource {
  title: string
  materialised: Materialised
}

export interface SyncContext {
  lookup: PrototypeLookup
  /** For the connectors an entity has (external wires); without it, the fallback by type. */
  db?: PrototypeDb | null
  /** Tile cells (`"x,y"`) of instances not in the update: their tiles are left alone. */
  takenCells?: ReadonlySet<string>
}

export interface SyncJob {
  instance: Instance
  /** The library entry id it gets: its own, or another for a swap or relink. */
  sourceId: string
  source: SyncSource
}

export interface SyncOutcome {
  /** The new records, in the order of the jobs. */
  instances: Instance[]
  /** Parent `entity_number` → its instance, for entities that are new or became another entity. */
  changed: Map<number, Instance>
  warnings: string[]
}

/** Updates instances in the parent blueprint (an Immer draft, or a plain object). */
export function syncInstancesIn(
  parent: JsonObject,
  jobs: readonly SyncJob[],
  ctx: SyncContext
): SyncOutcome {
  const writer = new ParentWriter(parent, jobs, ctx)
  const instances = jobs.map((_, n) => writer.update(n))
  const warnings = writer.finish()
  const changed = new Map<number, Instance>()
  instances.forEach((instance, i) => {
    for (const n of writer.changed[i]!) changed.set(n, instance)
  })
  return { instances, changed, warnings }
}

const wireKey = (w: readonly number[]): string => w.join(':')
const cellKey = (p: Position): string => `${p.x},${p.y}`

/** What happens to one old member, for the wires to outside entities. */
interface MemberFate {
  job: number
  oldName: string
  /** The new entity's name; undefined when the member is removed. */
  name?: string
}

class ParentWriter {
  /** The parent as it was before the update: plain data, read without proxies. */
  private readonly base: JsonObject
  private readonly baseEntities: readonly BlueprintEntity[]
  private readonly indexOf = new Map<number, number>()
  private next: number
  private usedByOthers: Set<string> | undefined
  /** Placeholders each job's instance holds: its old targets until it is updated, then its new ones. */
  private readonly held: Set<string>[]

  private readonly fates = new Map<number, MemberFate>()
  private readonly removed = new Set<number>()
  private readonly appended: JsonValue[] = []
  private readonly innerWires: number[][] = []
  private readonly schedules: JsonValue[] = []
  private readonly stock: JsonValue[] = []
  private readonly goneCells = new Set<string>()
  private readonly newTiles: BlueprintTile[] = []
  readonly changed: number[][] = []
  private readonly warnings: string[] = []

  constructor(
    private readonly parent: JsonObject,
    private readonly jobs: readonly SyncJob[],
    private readonly ctx: SyncContext
  ) {
    // A snapshot of the parent as it is now (edits earlier in the draft included).
    this.base = isDraft(parent) ? current(parent) : parent
    this.baseEntities = (this.base['entities'] ?? []) as unknown as BlueprintEntity[]
    this.baseEntities.forEach((e, i) => this.indexOf.set(e.entity_number, i))
    this.next = nextEntityNumber(this.baseEntities)
    this.held = jobs.map((j) => new Set(j.instance.parameters.map((p) => p.to)))
  }

  update(n: number): Instance {
    const { instance, source, sourceId } = this.jobs[n]!
    const { materialised, title } = source
    const sourceEntities = materialised.blueprint.entities ?? []
    if (!sourceEntities.length && !materialised.blueprint.tiles?.length)
      throw new CommandRejected(`${title} is empty, so it cannot be placed.`)

    const map = this.renumbering(n)
    this.held[n] = new Set(map.values())
    const clip = copy(materialised.blueprint as unknown as JsonObject)
    const entries = copy(materialised.parameters as unknown as JsonValue[])
    const added = entries.filter((e) => isJsonObject(e) && map.has(e['id'] as string))
    applyRenumbering(clip, entries, map)
    const oriented = orient(clip as unknown as Blueprint, instance.placement, this.ctx.lookup)

    const old = instance.members.flatMap((m) => {
      const i = this.indexOf.get(m.entity)
      return i === undefined ? [] : [this.baseEntities[i]!]
    })
    const placement = this.aligned(instance.placement, old, oriented)
    const placed = (oriented.entities ?? []).map((e) => shifted(e, placement.offset))
    const pairs = matchEntities(old, placed, { x: 0, y: 0 }, this.ctx.lookup)

    // Source entity_number → parent entity_number.
    const numbers = new Map<number, number>()
    const changed: number[] = []
    this.changed.push(changed)
    for (const e of old) this.fates.set(e.entity_number, { job: n, oldName: e.name })
    for (const [i, j] of pairs) this.keep(old[i]!, placed[j]!, numbers, changed)
    for (const e of old)
      if (this.fates.get(e.entity_number)!.name === undefined) this.removed.add(e.entity_number)
    for (const e of placed) if (!numbers.has(e.entity_number)) this.add(e, numbers, changed)

    const refs = remapReferences(oriented, numbers)
    this.innerWires.push(...((refs['wires'] ?? []) as number[][]))
    this.schedules.push(...((refs['schedules'] ?? []) as JsonValue[]))
    this.stock.push(...((refs['stock_connections'] ?? []) as JsonValue[]))
    const tiles = this.planTiles(instance, title, oriented, placement.offset)
    this.writeParameters(instance, added as JsonObject[])

    const members: Member[] = sourceEntities.map((e) => ({
      entity: numbers.get(e.entity_number)!,
      src: e.entity_number,
      name: e.name,
      at: { x: e.position.x, y: e.position.y }
    }))
    return {
      ...(copy(instance as unknown as JsonObject) as unknown as Instance),
      source: sourceId,
      title,
      placement,
      members,
      tiles,
      parameters: [...map].map(([from, to]) => ({ from, to })),
      hash: materialised.hash
    }
  }

  /**
   * Free placeholders of the parent for the source's. Taken are those of the
   * parent's own settings and entries, and those other instances hold. A
   * placeholder keeps what it had when that is still free.
   */
  private renumbering(n: number): Map<string, string> {
    const { instance, source } = this.jobs[n]!
    const map = new Map<string, string>()
    if (!source.materialised.placeholders.length) return map
    const taken = new Set(this.othersUsed())
    this.held.forEach((set, i) => {
      if (i !== n) for (const p of set) taken.add(p)
    })
    const before = new Map(instance.parameters.map((p) => [p.from, p.to]))
    const rest = new Set<string>()
    for (const from of source.materialised.placeholders) {
      const to = before.get(from)
      if (to !== undefined && !taken.has(to)) {
        map.set(from, to)
        taken.add(to)
      } else rest.add(from)
    }
    const { map: renamed, clashing } = renumberPlaceholders(rest, taken)
    for (const [from, to] of renamed) map.set(from, to)
    if (clashing.length)
      this.warnings.push(
        `${source.title}: no free parameter left for ${clashing.join(', ')}; the game will treat ${
          clashing.length === 1 ? 'it' : 'them'
        } as the parent's own.`
      )
    return map
  }

  /**
   * Placeholders of the parent (settings, icons, schedules, entries) without
   * what the updated instances bring: their members and their own entries.
   */
  private othersUsed(): Set<string> {
    if (this.usedByOthers) return this.usedByOthers
    const members = new Set(this.jobs.flatMap((j) => j.instance.members.map((m) => m.entity)))
    const own = new Set(this.jobs.flatMap((j) => j.instance.parameters.map((p) => p.to)))
    const list = this.base['parameters']
    this.usedByOthers = usedPlaceholders({
      ...this.base,
      entities: this.baseEntities.filter((e) => !members.has(e.entity_number)),
      parameters: (Array.isArray(list) ? list : []).filter((e) => !isOwnEntry(e, own))
    } as unknown as JsonObject)
    return this.usedByOthers
  }

  /**
   * The placement with its offset moved so the new source lines up with the
   * old members. A shift that is not whole tiles, or puts rails off the rail
   * grid, is not taken.
   */
  private aligned(
    placement: Placement,
    old: readonly BlueprintEntity[],
    oriented: Blueprint
  ): Placement {
    const at = (oriented.entities ?? []).map((e) => shifted(e, placement.offset))
    const shift = alignmentOffset(old, at)
    const kept = copy(placement as unknown as JsonObject) as unknown as Placement
    const whole = Number.isInteger(shift.x) && Number.isInteger(shift.y)
    if (whole && (shift.x !== 0 || shift.y !== 0)) {
      const moved: Placement = {
        ...kept,
        offset: { x: placement.offset.x - shift.x + 0, y: placement.offset.y - shift.y + 0 }
      }
      try {
        checkRailGrid(this.base as Blueprint, oriented, moved, this.ctx.lookup)
        return moved
      } catch {
        // Off the rail grid: the placement stays as it was.
      }
    }
    checkRailGrid(this.base as Blueprint, oriented, kept, this.ctx.lookup)
    return kept
  }

  /** A matched member takes the new entity's contents, keeping its number and its place in the list. */
  private keep(
    current: BlueprintEntity,
    next: BlueprintEntity,
    numbers: Map<number, number>,
    changed: number[]
  ): void {
    numbers.set(next.entity_number, current.entity_number)
    this.fates.get(current.entity_number)!.name = next.name
    const desired = { ...next, entity_number: current.entity_number }
    if (jsonEqual(current, desired)) return
    changed.push(current.entity_number)
    const entities = this.parent['entities'] as unknown as BlueprintEntity[]
    entities[this.indexOf.get(current.entity_number)!] = desired
  }

  /** A new entity that matched no member, numbered on from the largest. */
  private add(e: BlueprintEntity, numbers: Map<number, number>, changed: number[]): void {
    const number = this.next++
    numbers.set(e.entity_number, number)
    changed.push(number)
    this.appended.push({ ...e, entity_number: number } as unknown as JsonValue)
  }

  /**
   * The instance's new parent cells; cells it no longer covers are cleared at
   * the end. Cells of other instances are left to them.
   */
  private planTiles(
    instance: Instance,
    title: string,
    oriented: Blueprint,
    offset: Position
  ): Position[] {
    const moved = (oriented.tiles ?? []).map((t) => ({
      ...t,
      position: { ...t.position, x: t.position.x + offset.x, y: t.position.y + offset.y }
    }))
    const taken = this.ctx.takenCells
    const fresh = taken ? moved.filter((t) => !taken.has(cellKey(t.position))) : moved
    const skipped = moved.length - fresh.length
    if (skipped) {
      const count = skipped === 1 ? '1 tile' : `${skipped} tiles`
      this.warnings.push(`${title}: ${count} left to other sub-blueprints.`)
    }
    this.newTiles.push(...fresh)
    const cells = fresh.map((t) => ({ x: t.position.x, y: t.position.y }))
    const keep = new Set(cells.map(cellKey))
    for (const cell of instance.tiles)
      if (!keep.has(cellKey(cell))) this.goneCells.add(cellKey(cell))
    return cells
  }

  /** The instance's entries in the parent's list are replaced by the new ones. */
  private writeParameters(instance: Instance, added: readonly JsonObject[]): void {
    const own = new Set(instance.parameters.map((p) => p.to))
    const current = this.parent['parameters']
    const list = Array.isArray(current) ? current : []
    if (
      jsonEqual(
        list.filter((e) => isOwnEntry(e, own)),
        added
      )
    )
      return
    const next = [...list.filter((e) => !isOwnEntry(e, own)), ...added]
    if (Array.isArray(current)) setList(this.parent, 'parameters', next)
    else insertKey(this.parent, 'parameters', next, BLUEPRINT_ORDER)
  }

  /** Writes the wires, train references, removals, new entities and tiles; returns the warnings. */
  finish(): string[] {
    const dropped = this.writeWires()
    this.writeTrains()
    if (this.appended.length) appendList(this.parent, 'entities', this.appended)
    if (this.removed.size) {
      const entities = this.parent['entities'] as unknown as BlueprintEntity[]
      const left = entities.filter((e) => !this.removed.has(e.entity_number))
      setList(this.parent, 'entities', left as unknown as JsonValue[])
      removeReferences(this.parent, this.removed)
    }
    this.writeTiles()
    const warnings = [...this.jobs.flatMap((j) => j.source.materialised.warnings), ...this.warnings]
    dropped.forEach((count, n) => {
      if (!count) return
      const wires = count === 1 ? '1 wire' : `${count} wires`
      warnings.push(`Dropped ${wires} to entities no longer in ${this.jobs[n]!.source.title}.`)
    })
    return [...new Set(warnings)]
  }

  /**
   * Replaces the wires among each instance's members with the source's. A
   * wire to an outside entity stays when its member was matched and still has
   * that connector. Returns the outside wires dropped, per job.
   */
  private writeWires(): number[] {
    const dropped = this.jobs.map(() => 0)
    const current = (this.base['wires'] ?? []) as number[][]
    const kept: number[][] = []
    const old = new Set<string>()
    for (const w of current) {
      const [a, ca, b, cb] = w as [number, number, number, number]
      const fa = this.fates.get(a)
      const fb = this.fates.get(b)
      const keepA = this.keepsEnd(fa, ca)
      if (fa !== undefined && fa.job === fb?.job) old.add(wireKey(w))
      else if (keepA && this.keepsEnd(fb, cb)) kept.push(w)
      else dropped[(keepA ? fb : fa)!.job]!++
    }
    const same =
      !dropped.some(Boolean) &&
      old.size === this.innerWires.length &&
      this.innerWires.every((w) => old.has(wireKey(w)))
    if (!same)
      setList(this.parent, 'wires', [...kept, ...this.innerWires] as unknown as JsonValue[])
    return dropped
  }

  private keepsEnd(fate: MemberFate | undefined, connector: number): boolean {
    if (!fate) return true
    if (fate.name === undefined) return false
    if (fate.name === fate.oldName) return true
    const { red, green, copper } = wireConnectors(this.ctx.db ?? null, this.ctx.lookup, fate.name)
    return [...red, ...green, ...copper].includes(connector)
  }

  /** Train schedules and stock connections among members are replaced by the sources'. */
  private writeTrains(): void {
    const isMember = (n: unknown): boolean => this.fates.has(n as number)
    this.replaceInner('schedules', this.schedules, (s) => {
      const locomotives = isJsonObject(s) ? s['locomotives'] : undefined
      return Array.isArray(locomotives) && locomotives.length > 0 && locomotives.every(isMember)
    })
    this.replaceInner(
      'stock_connections',
      this.stock,
      (c) => isJsonObject(c) && isMember(c['stock'])
    )
  }

  private replaceInner(
    key: string,
    wanted: JsonValue[],
    inner: (item: JsonValue) => boolean
  ): void {
    const value = this.base[key]
    const list = Array.isArray(value) ? value : []
    // The same entries in another order (jobs in another order) are no change.
    const sorted = (items: JsonValue[]): string[] =>
      items.map((i) => JSON.stringify(i)).sort((a, b) => a.localeCompare(b))
    if (jsonEqual(sorted(list.filter(inner)), sorted(wanted))) return
    setList(this.parent, key, [...list.filter((item) => !inner(item)), ...wanted])
  }

  private writeTiles(): void {
    const tiles = this.parent['tiles']
    if (this.goneCells.size && Array.isArray(tiles)) {
      const left = (tiles as unknown as BlueprintTile[]).filter(
        (t) => !this.goneCells.has(cellKey(t.position))
      )
      if (left.length !== tiles.length)
        setList(this.parent, 'tiles', left as unknown as JsonValue[])
    }
    if (this.newTiles.length) this.putTiles()
  }

  /** New tiles replace the tile at their cell when it differs in anything; equal ones are left. */
  private putTiles(): void {
    const value = this.parent['tiles']
    const list = (Array.isArray(value) ? value : []) as unknown as BlueprintTile[]
    const at = new Map(list.map((t, i) => [cellKey(t.position), i]))
    const added: JsonValue[] = []
    for (const tile of this.newTiles) {
      const i = at.get(cellKey(tile.position))
      if (i === undefined) added.push(tile as unknown as JsonValue)
      else if (!jsonEqual(list[i], tile)) list[i] = tile
    }
    if (added.length) appendList(this.parent, 'tiles', added)
  }
}

/** A parameter entry an instance added: an id entry naming one of its placeholders. */
function isOwnEntry(entry: JsonValue, own: ReadonlySet<string>): boolean {
  return isJsonObject(entry) && entry['type'] === 'id' && own.has(entry['id'] as string)
}

function shifted(e: BlueprintEntity, offset: Position): BlueprintEntity {
  return {
    ...e,
    position: { ...e.position, x: e.position.x + offset.x, y: e.position.y + offset.y }
  }
}

/** Sets a list of the blueprint, or removes the key when it is empty (as the game writes it). */
function setList(blueprint: JsonObject, key: string, list: JsonValue[]): void {
  if (list.length) blueprint[key] = list
  else delete blueprint[key]
}

/**
 * How many of the `changed` entities overlap an entity that is not of their
 * own instance, checked once for the whole update.
 */
export function syncOverlaps(
  parent: Blueprint,
  changed: ReadonlyMap<number, Instance>,
  members: ReadonlyMap<number, Instance>,
  lookup: PrototypeLookup
): number {
  if (!changed.size) return 0
  const layout = layoutBlueprint(parent, lookup)
  const index = entityIndex(layout.entities)
  let overlaps = 0
  for (const e of layout.entities) {
    const instance = changed.get(e.entity.entity_number)
    if (!instance) continue
    const near = index
      .query(e.box)
      .filter((o) => o !== e && members.get(o.entity.entity_number) !== instance)
    if (collisionsWith(e, near, lookup).length) overlaps++
  }
  return overlaps
}
