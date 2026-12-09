import { wireLength, wireReach } from '../analysis/validation'
import type { BlueprintEnvelope, JsonObject, JsonValue } from '../codec'
import { SpatialIndex, type Position } from '../geometry'
import {
  getNode,
  layoutEntity,
  wireColor,
  WireConnectorId,
  type BlueprintEntity,
  type BookPath,
  type EntityLayout,
  type WireColor,
  type WireEnd
} from '../model'
import type { PrototypeDb, PrototypeLookup } from '../prototypes'
import { wireEndpoint, type WirePointContext } from '../sprites/wires'
import { CommandRejected, defineCommand } from './command'

/**
 * Wire commands: connect, disconnect, remove an entity's wires and connect
 * poles (docs/spec/05-editing.md § Wire commands). Wires are the top-level 2.x
 * `wires` tuples `[entity_number, connector, entity_number, connector]`
 * (02 § Wires); the lower `(entity_number, connector)` end comes first, as the
 * game writes them.
 */

const { CircuitRed, CircuitGreen, CombinatorOutputRed, CombinatorOutputGreen } = WireConnectorId
const { PoleCopper, PowerSwitchRightCopper } = WireConnectorId

/** Connector ids an entity has for each wire colour. */
export type WireConnectors = Readonly<Record<WireColor, readonly number[]>>

const NONE: WireConnectors = { red: [], green: [], copper: [] }
const CIRCUIT: WireConnectors = { red: [CircuitRed], green: [CircuitGreen], copper: [] }
const COMBINATOR: WireConnectors = {
  red: [CircuitRed, CombinatorOutputRed],
  green: [CircuitGreen, CombinatorOutputGreen],
  copper: []
}
const POLE: WireConnectors = { red: [CircuitRed], green: [CircuitGreen], copper: [PoleCopper] }
const POWER_SWITCH: WireConnectors = {
  red: [CircuitRed],
  green: [CircuitGreen],
  copper: [PoleCopper, PowerSwitchRightCopper]
}

/** Without game data: by type, and circuit wires on anything else (it cannot be told). */
const FALLBACK_BY_TYPE: Readonly<Record<string, WireConnectors>> = {
  'electric-pole': POLE,
  'power-switch': POWER_SWITCH,
  'arithmetic-combinator': COMBINATOR,
  'decider-combinator': COMBINATOR,
  'selector-combinator': COMBINATOR
}

/**
 * The connectors an entity has, from its wire connection points in the
 * PrototypeDb (03 § Wire connection points): red and green on connectors 1/2
 * (and 3/4 for a combinator's output), copper on 5 (and 6 for a power
 * switch's right side). A prototype without points takes no wires. Without
 * game data the type decides, and other entities take circuit wires.
 */
export function wireConnectors(
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  name: string
): WireConnectors {
  if (!db?.entities[name]) {
    const type = lookup(name)?.type ?? ''
    return FALLBACK_BY_TYPE[type] ?? CIRCUIT
  }
  const points = db.entities[name].wirePoints
  if (!points) return NONE
  const has = (list: typeof points.points | undefined, color: WireColor): boolean =>
    list?.some((p) => p[color] !== undefined) ?? false
  const pick = (color: WireColor, input: number, output: number): number[] => [
    ...(has(points.points, color) ? [input] : []),
    ...(has(points.output, color) ? [output] : [])
  ]
  return {
    red: pick('red', CircuitRed, CombinatorOutputRed),
    green: pick('green', CircuitGreen, CombinatorOutputGreen),
    copper: pick('copper', PoleCopper, PowerSwitchRightCopper)
  }
}

/**
 * The connector of `color` a click at `world` means: the one whose wire point
 * is nearest (a combinator's input or output, a power switch's left or right
 * side), or null when the entity has none of that colour.
 */
export function pickConnector(
  db: PrototypeDb | null,
  lookup: PrototypeLookup,
  e: EntityLayout,
  color: WireColor,
  world: Position,
  ctx: WirePointContext = {}
): number | null {
  let best: { connector: number; distance: number } | null = null
  for (const connector of wireConnectors(db, lookup, e.entity.name)[color]) {
    const [x, y] = wireEndpoint(db, e, connector, color, ctx)
    const distance = Math.hypot(x - world.x, y - world.y)
    if (!best || distance < best.distance) best = { connector, distance }
  }
  return best?.connector ?? null
}

type WireTuple = [number, number, number, number]

const sameEnd = (a: WireEnd, b: WireEnd): boolean =>
  a.entity === b.entity && a.connector === b.connector

/** The wire tuple in the game's order: the lower `(entity_number, connector)` end first. */
export function wireTuple(a: WireEnd, b: WireEnd): WireTuple {
  const aFirst = a.entity < b.entity || (a.entity === b.entity && a.connector <= b.connector)
  const [first, second] = aFirst ? [a, b] : [b, a]
  return [first.entity, first.connector, second.entity, second.connector]
}

function joins(tuple: unknown, a: WireEnd, b: WireEnd): boolean {
  if (!Array.isArray(tuple)) return false
  const [ea, ca, eb, cb] = tuple as unknown[]
  const x = { entity: ea as number, connector: ca as number }
  const y = { entity: eb as number, connector: cb as number }
  return (sameEnd(x, a) && sameEnd(y, b)) || (sameEnd(x, b) && sameEnd(y, a))
}

/** Whether the blueprint has a wire between these two ends (either way round). */
export function hasWire(
  blueprint: Readonly<Record<string, unknown>>,
  a: WireEnd,
  b: WireEnd
): boolean {
  const wires = blueprint['wires']
  return Array.isArray(wires) && wires.some((w) => joins(w, a, b))
}

// ---------------------------------------------------------------------------
// Commands

export interface WireArgs {
  /** Book path of the blueprint. */
  path: BookPath
  a: WireEnd
  b: WireEnd
  /** Reach and connectors; null without game data (no reach check). */
  db: PrototypeDb | null
  lookup: PrototypeLookup
}

export interface RemoveWiresArgs {
  path: BookPath
  /** entity_numbers whose wires go. */
  entities: readonly number[]
  /** Only wires of this colour; all colours when absent. */
  color?: WireColor
}

export interface ConnectPolesArgs {
  path: BookPath
  /** Indexes into the blueprint's `entities` (the canvas selection); only electric poles count. */
  indexes: readonly number[]
  db: PrototypeDb | null
  lookup: PrototypeLookup
}

function blueprintOf(draft: BlueprintEnvelope, path: BookPath): JsonObject {
  const node = getNode(draft, path)
  if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
  return node.payload
}

const entitiesOf = (blueprint: JsonObject): BlueprintEntity[] =>
  (blueprint['entities'] ?? []) as BlueprintEntity[]

/** Blueprint keys `wires` goes between, in the game's order (from the corpus). */
/** The order of a blueprint's keys, as the game writes them (read from the corpus). */
export const BLUEPRINT_ORDER = [
  'icons',
  'entities',
  'schedules',
  'stock_connections',
  'wires',
  'tiles',
  'parameters',
  'item',
  'label',
  'version'
]

/** Adds wire tuples, creating `wires` after `entities` (and `schedules`) when the blueprint has none. */
function addWires(blueprint: JsonObject, tuples: readonly WireTuple[]): void {
  const wires = blueprint['wires']
  if (Array.isArray(wires)) {
    wires.push(...tuples)
    return
  }
  insertKey(blueprint, 'wires', [...tuples], BLUEPRINT_ORDER)
}

/**
 * Sets a new key on a draft object after the last earlier key of `order`, else
 * before the first later one (the keys behind it are removed and added back,
 * which moves them after it).
 */
export function insertKey(
  object: JsonObject,
  key: string,
  value: JsonValue,
  order: readonly string[]
): void {
  const rank = order.indexOf(key)
  const keys = Object.keys(object)
  const ranks = keys.map((k) => order.indexOf(k))
  let at = ranks.findLastIndex((r) => r >= 0 && r < rank) + 1
  if (at === 0) at = ranks.findIndex((r) => r > rank)
  const moved = at < 0 ? [] : keys.slice(at).map((k) => [k, object[k]] as const)
  for (const [k] of moved) delete object[k]
  object[key] = value
  for (const [k, v] of moved) object[k] = v as JsonValue
}

/** Removes the wires `drop` picks; an emptied list is removed, as the game omits it. */
function removeWiresWhere(blueprint: JsonObject, drop: (tuple: unknown) => boolean): number {
  const wires = blueprint['wires']
  if (!Array.isArray(wires)) return 0
  const kept = wires.filter((w) => !drop(w))
  const removed = wires.length - kept.length
  if (!removed) return 0
  if (kept.length) blueprint['wires'] = kept
  else delete blueprint['wires']
  return removed
}

interface Wired {
  entity: BlueprintEntity
  layout: EntityLayout
}

function wiredEntity(blueprint: JsonObject, args: WireArgs, end: WireEnd): Wired {
  const entities = entitiesOf(blueprint)
  const index = entities.findIndex((e) => e.entity_number === end.entity)
  const entity = entities[index]
  if (!entity) throw new CommandRejected('A wired entity no longer exists.')
  return { entity, layout: layoutEntity(entity, index, args.lookup(entity.name)) }
}

/** Colour of a wire between two connectors; rejects ends of different colours. */
function colorOf(a: WireEnd, b: WireEnd): WireColor {
  const color = wireColor(a.connector)
  if (!color || color !== wireColor(b.connector))
    throw new CommandRejected('Both ends of a wire need connectors of the same colour.')
  return color
}

/** Wire reach check (06 § 6 `wire-out-of-reach`): a warning when too long, none without game data. */
function reachWarning(db: PrototypeDb | null, a: Wired, b: Wired): string | undefined {
  if (!db || a.entity === b.entity) return undefined
  const ra = wireReach(db, a.layout)
  const rb = wireReach(db, b.layout)
  if (ra === undefined || rb === undefined) return undefined
  const reach = Math.min(ra, rb)
  const length = wireLength(db, a.layout, b.layout)
  if (length <= reach + 1e-6) return undefined
  return `Wire ${a.entity.name} – ${b.entity.name} is ${round(length)} tiles long; reach is ${round(reach)}.`
}

const round = (n: number): string => String(Math.round(n * 10) / 10)

/**
 * Connects a wire between two ends. Rejects ends of different colours, a
 * connector the entity does not have, the same end twice, and a copper wire
 * from an entity to itself (a combinator's input to its own output is fine).
 * An existing wire changes nothing. Out of reach still connects, with a warning.
 */
export const connectWire = defineCommand<WireArgs>({
  name: 'connectWire',
  label: (args) => `Connect ${wireColor(args.a.connector) ?? 'circuit'} wire`,
  run(draft, args) {
    const { a, b } = args
    const blueprint = blueprintOf(draft, args.path)
    const color = colorOf(a, b)
    const ea = wiredEntity(blueprint, args, a)
    const eb = wiredEntity(blueprint, args, b)
    for (const [end, e] of [
      [a, ea],
      [b, eb]
    ] as const)
      if (!wireConnectors(args.db, args.lookup, e.entity.name)[color].includes(end.connector))
        throw new CommandRejected(`${e.entity.name} has no ${color} wire connector there.`)
    if (sameEnd(a, b)) throw new CommandRejected('A wire needs two different ends.')
    if (color === 'copper' && a.entity === b.entity)
      throw new CommandRejected('A copper wire cannot connect an entity to itself.')
    if (hasWire(blueprint, a, b)) return
    addWires(blueprint, [wireTuple(a, b)])
    const warning = reachWarning(args.db, ea, eb)
    return warning ? { warnings: [warning] } : undefined
  }
})

/** Removes the wire between two ends (either way round); changes nothing when there is none. */
export const disconnectWire = defineCommand<Omit<WireArgs, 'db' | 'lookup'>>({
  name: 'disconnectWire',
  label: (args) => `Disconnect ${wireColor(args.a.connector) ?? 'circuit'} wire`,
  run(draft, args) {
    removeWiresWhere(blueprintOf(draft, args.path), (w) => joins(w, args.a, args.b))
  }
})

/** Removes every wire (of one colour, or all) that touches the given entities. */
export const removeWires = defineCommand<RemoveWiresArgs>({
  name: 'removeWires',
  label: (args) => (args.color ? `Remove ${args.color} wires` : 'Remove wires'),
  run(draft, args) {
    const entities = new Set(args.entities)
    removeWiresWhere(blueprintOf(draft, args.path), (w) => {
      if (!Array.isArray(w)) return false
      const [ea, ca, eb, cb] = w as number[]
      if (!entities.has(ea!) && !entities.has(eb!)) return false
      return !args.color || wireColor(ca!) === args.color || wireColor(cb!) === args.color
    })
  }
})

/**
 * Connects the selected electric poles with copper wires: the fewest and
 * shortest wires that join every pole in reach of another into one network
 * (a minimum spanning forest by centre distance, ties by entity_number).
 * Poles already joined by copper wires, also through poles outside the
 * selection, get no new wire between them. Needs game data for the reach.
 */
export const connectPoles = defineCommand<ConnectPolesArgs>({
  name: 'connectPoles',
  label: () => 'Connect poles',
  run(draft, args) {
    const { db } = args
    if (!db) throw new CommandRejected('Connecting poles needs game data for the wire reach.')
    const blueprint = blueprintOf(draft, args.path)
    const poles = selectedPoles(db, entitiesOf(blueprint), args)
    if (poles.length < 2) throw new CommandRejected('Select at least two electric poles.')
    const networks = copperNetworks(blueprint)
    const added: WireTuple[] = []
    for (const edge of edgesInReach(db, poles)) {
      const a = { entity: edge.a.entity.entity_number, connector: PoleCopper }
      const b = { entity: edge.b.entity.entity_number, connector: PoleCopper }
      if (!networks.union(endKey(a), endKey(b))) continue
      added.push(wireTuple(a, b))
    }
    if (!added.length) return { warnings: ['The selected poles are already connected.'] }
    addWires(blueprint, added)
    return undefined
  }
})

/** The entity as a pole (a wire reach and a copper connector), or null. */
function asPole(
  db: PrototypeDb,
  lookup: PrototypeLookup,
  entity: BlueprintEntity,
  index: number
): Wired | null {
  if (db.entities[entity.name]?.stats?.maxWireDistance === undefined) return null
  if (!wireConnectors(db, lookup, entity.name).copper.includes(PoleCopper)) return null
  return { entity, layout: layoutEntity(entity, index, lookup(entity.name)) }
}

/** The selected electric poles (entities with a wire reach and a copper connector). */
function selectedPoles(
  db: PrototypeDb,
  entities: readonly BlueprintEntity[],
  args: ConnectPolesArgs
): Wired[] {
  const poles: Wired[] = []
  for (const i of new Set(args.indexes)) {
    const entity = entities[i]
    if (!entity) throw new CommandRejected('A selected entity no longer exists.')
    const pole = asPole(db, args.lookup, entity, i)
    if (pole) poles.push(pole)
  }
  return poles
}

/**
 * Wires a newly placed pole (docs/spec/05-editing.md § Wire commands): copper
 * to the nearest pole of each copper network in reach, so it joins every
 * network it can reach once and makes no triangle (verify against the game's
 * build-time rule). Returns how many wires it added; none for an entity that
 * is no pole.
 */
export function autoConnectPole(
  blueprint: JsonObject,
  entityNumber: number,
  db: PrototypeDb,
  lookup: PrototypeLookup
): number {
  const entities = entitiesOf(blueprint)
  const index = entities.findIndex((e) => e.entity_number === entityNumber)
  const self = index < 0 ? null : asPole(db, lookup, entities[index]!, index)
  if (!self) return 0
  const reach = wireReach(db, self.layout)!
  const near = (e: BlueprintEntity): boolean =>
    Math.abs(e.position.x - self.entity.position.x) <= reach + 2 &&
    Math.abs(e.position.y - self.entity.position.y) <= reach + 2
  const poles = [self]
  entities.forEach((e, i) => {
    if (i === index || !near(e)) return
    const pole = asPole(db, lookup, e, i)
    if (pole) poles.push(pole)
  })
  const networks = copperNetworks(blueprint)
  const added: WireTuple[] = []
  for (const edge of edgesInReach(db, poles)) {
    if (edge.a !== self && edge.b !== self) continue
    const a = { entity: edge.a.entity.entity_number, connector: PoleCopper }
    const b = { entity: edge.b.entity.entity_number, connector: PoleCopper }
    if (networks.union(endKey(a), endKey(b))) added.push(wireTuple(a, b))
  }
  if (added.length) addWires(blueprint, added)
  return added.length
}

interface Edge {
  a: Wired
  b: Wired
  length: number
  /** The two entity_numbers, lower first (tie-break). */
  numbers: [number, number]
}

/**
 * Pole pairs within the shorter reach, shortest first, ties by entity_number.
 * Each pole only meets the poles within its own reach of its centre (a
 * spatial index of the centres), so a large selection is not O(n²).
 */
function edgesInReach(db: PrototypeDb, poles: readonly Wired[]): Edge[] {
  const centres = new SpatialIndex<number>()
  poles.forEach(({ entity: { position: p } }, i) => {
    centres.insert({ left: p.x, top: p.y, right: p.x, bottom: p.y }, i)
  })
  const edges: Edge[] = []
  for (let i = 0; i < poles.length; i++) {
    const a = poles[i]!
    const { x, y } = a.entity.position
    const reach = wireReach(db, a.layout)! + 1e-6
    const near = centres.query({
      left: x - reach,
      top: y - reach,
      right: x + reach,
      bottom: y + reach
    })
    for (const j of near) {
      if (j <= i) continue
      const b = poles[j]!
      const length = wireLength(db, a.layout, b.layout)
      if (length > Math.min(wireReach(db, a.layout)!, wireReach(db, b.layout)!) + 1e-6) continue
      const m = a.entity.entity_number
      const n = b.entity.entity_number
      edges.push({ a, b, length, numbers: m < n ? [m, n] : [n, m] })
    }
  }
  return edges.sort(
    (p, q) => p.length - q.length || p.numbers[0] - q.numbers[0] || p.numbers[1] - q.numbers[1]
  )
}

const endKey = (end: WireEnd): string => `${end.entity}:${end.connector}`

/** Union-find over wire ends, seeded with the blueprint's copper wires. */
function copperNetworks(blueprint: JsonObject): { union(a: string, b: string): boolean } {
  const parent = new Map<string, string>()
  const find = (k: string): string => {
    let root = k
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!
    parent.set(k, root)
    return root
  }
  const union = (a: string, b: string): boolean => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return false
    parent.set(ra, rb)
    return true
  }
  const wires = blueprint['wires']
  if (Array.isArray(wires))
    for (const w of wires) {
      if (!Array.isArray(w)) continue
      const [ea, ca, eb, cb] = w as number[]
      if (wireColor(ca!) === 'copper' && wireColor(cb!) === 'copper')
        union(endKey({ entity: ea!, connector: ca! }), endKey({ entity: eb!, connector: cb! }))
    }
  return { union }
}
