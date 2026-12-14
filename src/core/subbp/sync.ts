import { current, isDraft } from 'immer'
import { collisionsWith } from '../analysis/collision'
import { alignmentOffset, jsonEqual, matchEntities } from '../analysis/match'
import { isJsonObject, type JsonObject, type JsonValue } from '../codec'
import { appendList, entityIndex, remapReferences } from '../edit/clipboard'
import { CommandRejected } from '../edit/command'
import { removeReferences } from '../edit/entities'
import { nextEntityNumber } from '../edit/grid'
import { copy } from '../edit/properties'
import {
  connectorTest,
  incomingWires,
  planReplacement,
  replaceWarnings,
  type EndEntity,
  type LockedMembers
} from '../edit/replace'
import { BLUEPRINT_ORDER, insertKey, wireConnectors, wireTuple } from '../edit/wires'
import type { Position } from '../geometry'
import {
  layoutBlueprint,
  layoutEntity,
  type Blueprint,
  type BlueprintEntity,
  type BlueprintTile,
  type EntityLayout
} from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import type { Materialised } from './materialise'
import {
  applyOverrides,
  askedNumbers,
  hasOverrides,
  prepareOverrides,
  TakenNames,
  type Overridden,
  type PreparedOverrides
} from './overrides'
import { instanceEntryKeys, mergeEntries, type InstanceEntries } from './parameters'
import { checkRailGrid, entryKeys, orient } from './place'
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
  /** Parent entries (`entryKey`) instances not in the update need: they are left alone. */
  otherEntries?: ReadonlySet<string>
  /**
   * Members of every instance in the parent, before the update: a new entity
   * that lands on one of another instance is left out (05 § Replacing).
   */
  locked?: LockedMembers
  /**
   * Keep each instance's placement as it is instead of aligning the source to
   * the old members: for re-adding an instance whose placement is known, when
   * members may have been changed (§ Replacing the parent).
   */
  keepPlacement?: boolean
  /**
   * Refuse, rather than replace, when a new entity lands on another entity
   * (the parent's own, or a member of another instance that it did not share
   * before): re-adding an instance never removes what stands in its way.
   */
  refuseBlocked?: boolean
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
  const updated = jobs.map((_, n) => writer.update(n))
  const warnings = writer.finish()
  // The parent's own entries are not the instances' (§ Parameters).
  const instances = updated.map((instance) =>
    instance.entries?.some((k) => writer.parentEntries.has(k))
      ? { ...instance, entries: instance.entries.filter((k) => !writer.parentEntries.has(k)) }
      : instance
  )
  const changed = new Map<number, Instance>()
  instances.forEach((instance, i) => {
    for (const n of writer.changed[i]!) changed.set(n, instance)
  })
  return { instances, changed, warnings }
}

/** A wire's key with its lower end first, so a wire stored either way round matches. */
const wireKey = (w: readonly number[]): string =>
  wireTuple({ entity: w[0]!, connector: w[1]! }, { entity: w[2]!, connector: w[3]! }).join(':')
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
  /** Each job's parameter entries, merged into the parent's list at the end. */
  private readonly entries: InstanceEntries[] = []
  /** Entries that were the parent's own; the instances do not record them. */
  parentEntries: ReadonlySet<string> = new Set()

  private readonly fates = new Map<number, MemberFate>()
  private readonly removed = new Set<number>()
  /** The parent's own entities that new entities replace → the entity that takes their wires. */
  private readonly replacedBy = new Map<number, EndEntity>()
  /** Entities of other instances that stood in for a job's source entities before the update, by job. */
  private readonly oldShared = new Map<number, Set<number>>()
  /** The parent laid out before the update, for what new entities land on; made when first needed. */
  private layout: readonly EntityLayout[] | undefined
  private readonly has: (name: string, connector: number) => boolean
  private droppedByReplace = 0
  private readonly appended: JsonValue[] = []
  private readonly innerWires: number[][] = []
  private readonly schedules: JsonValue[] = []
  private readonly stock: JsonValue[] = []
  private readonly goneCells = new Set<string>()
  private readonly newTiles: BlueprintTile[] = []
  readonly changed: number[][] = []
  private readonly warnings: string[] = []
  /** Warnings of the materialised sources, shown first. */
  private readonly sourceWarnings: string[] = []
  /** Every job's own parameters, and the names and numbers in use; made when first needed. */
  private own: { prepared: (PreparedOverrides | undefined)[]; taken: TakenNames } | undefined
  /** Each job's check of its numbers against the parent's entries, once those are merged. */
  private readonly collisions: NonNullable<Overridden['collisions']>[] = []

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
    this.has = connectorTest(ctx)
  }

  update(n: number): Instance {
    const { instance, source, sourceId } = this.jobs[n]!
    const { title } = source
    const overridden = this.overridden(n)
    const { materialised } = overridden
    this.sourceWarnings.push(...materialised.warnings)
    if (overridden.collisions) this.collisions.push(overridden.collisions)
    const sourceEntities = materialised.blueprint.entities ?? []
    if (!sourceEntities.length && !materialised.blueprint.tiles?.length)
      throw new CommandRejected(`${title} is empty, so it cannot be placed.`)

    const clip = copy(materialised.blueprint as unknown as JsonObject)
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
    const shared = this.addNew(n, old, placed, numbers, changed)

    const kept = new Map(shared.map((k) => [k.src, k.end]))
    const own = new Map([...numbers].filter(([src]) => !kept.has(src)))
    const refs = remapReferences(oriented, own)
    const wires = incomingWires(oriented, numbers, kept, [], this.has)
    this.droppedByReplace += wires.dropped
    this.innerWires.push(...wires.wires)
    this.schedules.push(...((refs['schedules'] ?? []) as JsonValue[]))
    this.stock.push(...((refs['stock_connections'] ?? []) as JsonValue[]))
    const tiles = this.planTiles(instance, title, oriented, placement.offset)
    this.entries.push({
      title,
      entries: materialised.parameters,
      source: materialised.source['parameters'] ?? null
    })

    const members: Member[] = sourceEntities.flatMap((e) =>
      kept.has(e.entity_number)
        ? []
        : [
            {
              entity: numbers.get(e.entity_number)!,
              src: e.entity_number,
              name: e.name,
              at: { x: e.position.x, y: e.position.y }
            }
          ]
    )
    // `shared` keeps its place in the record, so an unchanged update compares equal.
    const record = copy(instance as unknown as JsonObject) as unknown as Instance
    if (shared.length) record.shared = shared.map((k) => ({ src: k.src, entity: k.end.entity }))
    else delete record.shared
    if (overridden.overrides) record.overrides = overridden.overrides
    else delete record.overrides
    if (overridden.own?.length) record.own = overridden.own
    else delete record.own
    return {
      ...record,
      source: sourceId,
      title,
      placement,
      members,
      tiles,
      parameters: [],
      entries: entryKeys(materialised.parameters),
      hash: materialised.hash
    }
  }

  /**
   * Adds the source entities no member matched, with the rules of placing
   * (05 § Replacing): they replace the parent's own entities they land on,
   * and one that lands on a member of another instance is left out, its
   * wires going to that member. Returns the entities left out.
   */
  private addNew(
    n: number,
    old: readonly BlueprintEntity[],
    placed: readonly BlueprintEntity[],
    numbers: Map<number, number>,
    changed: number[]
  ): { src: number; end: EndEntity & { instance: string } }[] {
    const { instance } = this.jobs[n]!
    const fresh = placed.filter((e) => !numbers.has(e.entity_number))
    for (const s of instance.shared ?? []) {
      const set = this.oldShared.get(s.entity) ?? new Set<number>()
      set.add(n)
      this.oldShared.set(s.entity, set)
    }
    if (!fresh.length) return []
    const locked = this.ctx.locked ?? new Map<number, never>()
    this.layout ??= layoutBlueprint(this.base as Blueprint, this.ctx.lookup).entities
    const mine = new Set(old.map((e) => e.entity_number))
    const near = this.layout.filter((e) => !mine.has(e.entity.entity_number))
    const incoming = fresh.map((e, i) => layoutEntity(e, i, this.ctx.lookup(e.name)))
    const plan = planReplacement(near, incoming, this.ctx.lookup, locked)
    if (this.ctx.refuseBlocked) this.refuseBlocked(n, fresh, plan)

    const before = new Set((instance.shared ?? []).map((k) => k.src))
    const shared: { src: number; end: EndEntity & { instance: string } }[] = []
    const newlyKept: { title: string }[] = []
    fresh.forEach((e, i) => {
      const member = plan.kept.get(i)
      if (member === undefined) return this.add(e, numbers, changed)
      const owner = locked.get(member)
      const name = this.baseEntities[this.indexOf.get(member)!]?.name ?? ''
      numbers.set(e.entity_number, member)
      shared.push({
        src: e.entity_number,
        end: { entity: member, name, instance: owner?.id ?? '' }
      })
      if (!before.has(e.entity_number)) newlyKept.push({ title: owner?.title ?? '' })
    })
    for (const [replaced, i] of plan.successors) {
      const e = fresh[i]!
      this.removed.add(replaced)
      this.replacedBy.set(replaced, { entity: numbers.get(e.entity_number)!, name: e.name })
    }
    this.warnings.push(...replaceWarnings(newlyKept, 0))
    return shared
  }

  /** What job `n` gets of its source: the source itself, or with its own parameters applied. */
  private overridden(n: number): Overridden {
    const { instance, source } = this.jobs[n]!
    if (!hasOverrides(instance.overrides)) return { materialised: source.materialised }
    const { prepared, taken } = (this.own ??= this.prepareOwn())
    return applyOverrides(source, instance, prepared[n]!, taken, this.ctx.db ?? undefined)
  }

  /**
   * Works out every job's own parameters and reserves what they and the
   * sources use, also those of later jobs, before anything is picked.
   */
  private prepareOwn(): NonNullable<ParentWriter['own']> {
    const taken = new TakenNames(this.base)
    const prepared = this.jobs.map(({ instance, source }) => {
      const blueprint = source.materialised.source
      const own = prepareOverrides(blueprint, instance.overrides, this.ctx.db ?? undefined)
      taken.reserve(blueprint, instance.own ?? [], own)
      return own
    })
    return { prepared, taken }
  }

  /** Refuses an entity the new ones would replace, or a member they would newly share. */
  private refuseBlocked(
    n: number,
    fresh: readonly BlueprintEntity[],
    plan: { kept: ReadonlyMap<number, number>; successors: ReadonlyMap<number, number> }
  ): void {
    const before = new Set((this.jobs[n]!.instance.shared ?? []).map((k) => k.src))
    const blocks: [number, number][] = [...plan.successors]
    for (const [i, member] of plan.kept)
      if (!before.has(fresh[i]!.entity_number)) blocks.push([member, i])
    if (!blocks.length) return
    blocks.sort((a, b) => a[0] - b[0])
    const [number, i] = blocks[0]!
    const blocker = this.baseEntities[this.indexOf.get(number)!]!
    const { x, y } = blocker.position
    const more = blocks.length > 1 ? ` (and ${blocks.length - 1} more)` : ''
    throw new CommandRejected(
      `${blocker.name} at ${x}, ${y} stands where ${this.jobs[n]!.source.title} builds ${fresh[i]!.name}${more}.`
    )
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
    const shift = this.ctx.keepPlacement ? { x: 0, y: 0 } : alignmentOffset(old, at)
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

  /**
   * The instances' entries in the parent's list (§ Parameters): those they
   * held and nobody else needs take the new contents, or go when no longer
   * needed; new ones are added; the parent's and other instances' stay.
   */
  private writeParameters(): void {
    const owned = new Set(this.jobs.flatMap((j) => instanceEntryKeys(j.instance)))
    const current = this.parent['parameters']
    const list: JsonValue[] = Array.isArray(current) ? current : []
    const merged = mergeEntries(list, this.entries, owned, this.ctx.otherEntries ?? new Set())
    this.parentEntries = merged.parents
    this.warnings.push(...merged.warnings)
    if (this.collisions.length) {
      const asked = askedNumbers({ parameters: merged.list })
      this.sourceWarnings.push(...this.collisions.flatMap((check) => check(asked)))
    }
    if (merged.list === list) return
    if (Array.isArray(current)) setList(this.parent, 'parameters', merged.list)
    else insertKey(this.parent, 'parameters', merged.list, BLUEPRINT_ORDER)
  }

  /** Writes the wires, train references, removals, new entities and tiles; returns the warnings. */
  finish(): string[] {
    const dropped = this.writeWires()
    this.writeTrains()
    this.writeParameters()
    if (this.appended.length) appendList(this.parent, 'entities', this.appended)
    if (this.removed.size) {
      const entities = this.parent['entities'] as unknown as BlueprintEntity[]
      const left = entities.filter((e) => !this.removed.has(e.entity_number))
      setList(this.parent, 'entities', left as unknown as JsonValue[])
      removeReferences(this.parent, this.removed)
    }
    this.writeTiles()
    const warnings = [...this.sourceWarnings, ...this.warnings]
    dropped.forEach((count, n) => {
      if (!count) return
      const wires = count === 1 ? '1 wire' : `${count} wires`
      warnings.push(`Dropped ${wires} to entities no longer in ${this.jobs[n]!.source.title}.`)
    })
    warnings.push(...replaceWarnings([], this.droppedByReplace))
    return [...new Set(warnings)]
  }

  /**
   * Replaces the wires among each instance's members with the source's. A
   * wire to an outside entity stays when its member was matched and still has
   * that connector. A wire between a member and an entity that stood in for
   * one of its source entities (`shared`) is the instance's own, so the
   * source's replaces it. A wire to a parent entity that a new entity
   * replaced moves to that entity (05 § Replacing). Returns the outside wires
   * dropped, per job.
   */
  private writeWires(): number[] {
    const dropped = this.jobs.map(() => 0)
    const current = (this.base['wires'] ?? []) as number[][]
    const kept: number[][] = []
    const old = new Set<string>()
    let moved = false
    for (const w of current) {
      const [a, ca, b, cb] = w as [number, number, number, number]
      if (this.replacedBy.has(a) || this.replacedBy.has(b)) {
        moved = true
        const tuple = this.movedWire(a, ca, b, cb)
        if (tuple) kept.push(tuple)
      } else this.sortWire(w, kept, old, dropped)
    }
    const same =
      !moved &&
      !dropped.some(Boolean) &&
      old.size === this.innerWires.length &&
      this.innerWires.every((w) => old.has(wireKey(w)))
    if (!same) setList(this.parent, 'wires', uniqueWires([...kept, ...this.innerWires]))
    return dropped
  }

  /**
   * Sorts a wire with no replaced end: among a job's own (`old`, replaced by
   * the source's), kept, or dropped and counted for the job whose member goes.
   */
  private sortWire(w: number[], kept: number[][], old: Set<string>, dropped: number[]): void {
    const [a, ca, b, cb] = w as [number, number, number, number]
    const fa = this.fates.get(a)
    const fb = this.fates.get(b)
    const keepA = this.keepsEnd(fa, ca)
    if (this.isInner(a, fa, b, fb)) old.add(wireKey(w))
    else if (keepA && this.keepsEnd(fb, cb)) kept.push(w)
    else dropped[(keepA ? fb : fa)!.job]!++
  }

  /** Whether a wire is among one job's members, or between one and an entity standing in for it. */
  private isInner(
    a: number,
    fa: MemberFate | undefined,
    b: number,
    fb: MemberFate | undefined
  ): boolean {
    if (fa !== undefined && fa.job === fb?.job) return true
    return (
      (fa !== undefined && (this.oldShared.get(b)?.has(fa.job) ?? false)) ||
      (fb !== undefined && (this.oldShared.get(a)?.has(fb.job) ?? false))
    )
  }

  /**
   * A wire with an end on a replaced parent entity, moved to the entity that
   * replaced it; null when both ends were replaced, when the new entity has
   * no such connector, or when the other end is a member that goes.
   */
  private movedWire(a: number, ca: number, b: number, cb: number): number[] | null {
    const end = (n: number, c: number): { entity: number; connector: number } | null => {
      const next = this.replacedBy.get(n)
      if (!next) return this.keepsEnd(this.fates.get(n), c) ? { entity: n, connector: c } : null
      const oldName = this.baseEntities[this.indexOf.get(n)!]?.name
      if (next.name !== oldName && !this.has(next.name, c)) {
        this.droppedByReplace++
        return null
      }
      return { entity: next.entity, connector: c }
    }
    if (this.replacedBy.has(a) && this.replacedBy.has(b)) return null
    const x = end(a, ca)
    const y = end(b, cb)
    return x && y ? wireTuple(x, y) : null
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

function shifted(e: BlueprintEntity, offset: Position): BlueprintEntity {
  return {
    ...e,
    position: { ...e.position, x: e.position.x + offset.x, y: e.position.y + offset.y }
  }
}

/** The wires once each, whichever way round they were stored; the first copy is kept. */
function uniqueWires(wires: readonly number[][]): JsonValue[] {
  const seen = new Set<string>()
  return wires.filter((w) => {
    const key = wireKey(w)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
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
