import { directionVector, isCardinal, type Direction } from '../geometry'
import type { BlueprintLayout, EntityLayout } from '../model/layout'
import { undergroundLines } from './undergrounds'

/**
 * Item flow between belts, underground belts and splitters
 * (docs/spec/06-analysis.md § 8 Belt checks): which belt entity feeds which,
 * at the level of whole belts. Lanes are not modelled: a side-load counts as
 * a merge. Splitter priorities and filters are read but not applied here.
 */

export type BeltKind = 'belt' | 'underground-input' | 'underground-output' | 'splitter'

export interface BeltNode {
  /** Index in the layout. */
  index: number
  entity: EntityLayout
  kind: BeltKind
  /** Flow direction (cardinal). */
  direction: Direction
  /** Nodes it feeds (splitter: both outputs). */
  next: number[]
  /** Nodes that feed it. */
  prev: number[]
  /**
   * Splitters only: each half, left then right seen facing the flow, with the
   * tile in front of it and the node it feeds there (null: nothing takes it).
   */
  halves?: { front: { x: number; y: number }; target: number | null; blocked: boolean }[]
  /** The tile in front holds a belt entity that does not take items from this one. */
  blocked: boolean
  /** Some tile behind it (both, for a splitter) holds no belt entity: items can come in from outside. */
  openBehind: boolean
  /** For a belt fed from a side: the side-loading nodes, and which lane they feed. */
  sideLoads: { from: number; lane: 'left' | 'right' }[]
}

export interface BeltGraph {
  nodes: Map<number, BeltNode>
}

const KINDS: Record<string, true> = {
  'transport-belt': true,
  'underground-belt': true,
  splitter: true
}

const key = (x: number, y: number): string => `${Math.floor(x)},${Math.floor(y)}`

function kindOf(e: EntityLayout, type: string): BeltKind {
  if (type === 'splitter') return 'splitter'
  if (type === 'underground-belt') {
    return e.entity['type'] === 'output' ? 'underground-output' : 'underground-input'
  }
  return 'belt'
}

/** Tiles a node occupies: a splitter covers two across its flow. */
function tilesOf(n: BeltNode): { x: number; y: number }[] {
  const { x, y } = n.entity.entity.position
  if (n.kind !== 'splitter') return [{ x, y }]
  const v = directionVector(n.direction)
  // Across the flow: (−v.y, v.x) points to the right of the flow.
  const ax = -v.y * 0.5
  const ay = v.x * 0.5
  return [
    { x: x - ax, y: y - ay },
    { x: x + ax, y: y + ay }
  ]
}

const opposite = (a: Direction, b: Direction): boolean => (a - b + 16) % 16 === 8
const perpendicular = (a: Direction, b: Direction): boolean => (a - b + 16) % 8 === 4

/** Whether `target` takes items from a tile that flows `d` into it. */
function accepts(target: BeltNode, d: Direction): boolean {
  switch (target.kind) {
    case 'belt':
      return !opposite(target.direction, d)
    case 'underground-input':
      return target.direction === d || perpendicular(target.direction, d)
    case 'underground-output':
      return perpendicular(target.direction, d)
    case 'splitter':
      return target.direction === d
  }
}

/**
 * The lane of `target` that a perpendicular feed from `from` reaches: the
 * near lane, seen facing the target's flow.
 */
function nearLane(target: BeltNode, from: { x: number; y: number }): 'left' | 'right' {
  const v = directionVector(target.direction)
  const { x, y } = target.entity.entity.position
  // Cross product sign: positive when `from` is to the right of the flow.
  const cross = v.x * (from.y - y) - v.y * (from.x - x)
  return cross > 0 ? 'right' : 'left'
}

function collectNodes(
  layout: BlueprintLayout,
  typeOf: (name: string) => string | undefined,
  include?: (e: EntityLayout) => boolean
): { nodes: Map<number, BeltNode>; at: Map<string, BeltNode> } {
  const nodes = new Map<number, BeltNode>()
  const at = new Map<string, BeltNode>()
  for (const e of layout.entities) {
    const type = typeOf(e.entity.name)
    if (!type || !KINDS[type] || !isCardinal(e.direction) || (include && !include(e))) continue
    const node: BeltNode = {
      index: e.index,
      entity: e,
      kind: kindOf(e, type),
      direction: e.direction,
      next: [],
      prev: [],
      sideLoads: [],
      blocked: false,
      openBehind: false
    }
    nodes.set(e.index, node)
    for (const t of tilesOf(node)) at.set(key(t.x, t.y), node)
  }
  return { nodes, at }
}

function link(from: BeltNode, to: BeltNode): void {
  if (!from.next.includes(to.index)) from.next.push(to.index)
  if (!to.prev.includes(from.index)) to.prev.push(from.index)
}

/** Links a node to what its front tiles feed, and records its open back and blocked front. */
function linkFront(node: BeltNode, at: Map<string, BeltNode>): void {
  const v = directionVector(node.direction)
  node.openBehind = tilesOf(node).some((t) => !at.has(key(t.x - v.x, t.y - v.y)))
  if (node.kind === 'underground-input') return
  const halves = tilesOf(node).map((t) => {
    const tile = { x: t.x + v.x, y: t.y + v.y }
    const front = at.get(key(tile.x, tile.y))
    const other = front !== undefined && front !== node
    if (!other || !accepts(front, node.direction)) {
      return { front: tile, target: null, blocked: other }
    }
    link(node, front)
    return { front: tile, target: front.index, blocked: false }
  })
  if (node.kind === 'splitter') node.halves = halves
  else node.blocked = halves[0]!.blocked
}

export function beltGraph(
  layout: BlueprintLayout,
  typeOf: (name: string) => string | undefined,
  include?: (e: EntityLayout) => boolean
): BeltGraph {
  const { nodes, at } = collectNodes(layout, typeOf, include)
  for (const node of nodes.values()) linkFront(node, at)
  for (const line of undergroundLines(layout, typeOf)) {
    if (line.type !== 'underground-belt') continue
    for (const pair of line.pairs) {
      const a = nodes.get(pair.start.index)
      const b = nodes.get(pair.end.index)
      if (a && b) link(a, b)
    }
  }
  markSideLoads(nodes)
  return { nodes }
}

/**
 * A belt fed from a side side-loads (rather than turning) when it is also
 * fed from behind or from the other side (07 belts guide; 04 `beltShape`).
 * Underground belts never turn, so a feed into their side always side-loads.
 */
function markSideLoads(nodes: Map<number, BeltNode>): void {
  for (const node of nodes.values()) {
    if (node.kind === 'splitter') continue
    const feeders = node.prev
      .map((i) => nodes.get(i)!)
      .filter((f) => f.kind !== 'underground-input')
    const side = feeders.filter((f) => perpendicular(f.direction, node.direction))
    const behind = feeders.some((f) => f.direction === node.direction)
    const straight = node.kind !== 'belt' || behind || side.length > 1
    if (!straight) continue
    for (const f of side) {
      node.sideLoads.push({ from: f.index, lane: nearLane(node, f.entity.entity.position) })
    }
  }
}
