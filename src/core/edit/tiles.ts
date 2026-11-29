import type { JsonObject, JsonValue } from '../codec/json'
import type { Box, Position } from '../geometry'
import { getNode, type Blueprint, type BlueprintTile, type BookPath } from '../model'
import { CommandRejected, defineCommand } from './command'
import { BLUEPRINT_ORDER, insertKey } from './wires'

/**
 * Tile commands (docs/spec/05-editing.md § Tiles): the tile brush paints or
 * erases tiles, one cell or a rectangle at a time. A tile's `position` is its
 * top-left corner in whole tiles.
 */

/** The most tiles one edit may touch (a 316×316 rectangle), so a stray drag cannot hang the app. */
export const MAX_TILES_PER_EDIT = 100_000

export interface SetTilesArgs {
  path: BookPath
  /** Top-left corners of the cells, in whole tiles. Duplicates are ignored. */
  cells: readonly Position[]
  /** The tile to lay, or null to remove the tiles there. */
  name: string | null
  /** Cells painted in one drag share a stroke id and merge into one undo step. */
  stroke?: number
}

const count = (n: number): string => (n === 1 ? '1 tile' : `${n} tiles`)
const cellKey = (p: Position): string => `${p.x},${p.y}`

/**
 * Lays `name` on every cell (replacing another tile there), or removes the
 * tiles when `name` is null. A new tile is `{ position, name }`, the game's
 * key order; a replaced tile keeps its other keys. A `tiles` list that ends up
 * empty is removed, and a new one goes where the game puts it.
 */
export const setTiles = defineCommand<SetTilesArgs>({
  name: 'setTiles',
  // A stroke merges many edits into one step, so its label names no count.
  label: (args) => {
    const what = args.stroke === undefined ? count(args.cells.length) : 'tiles'
    return `${args.name === null ? 'Remove' : 'Place'} ${what}`
  },
  mergeKey: (args) =>
    args.stroke === undefined ? undefined : `tiles:${args.name ?? ''}:${args.stroke}`,
  run(draft, { path, cells, name }) {
    if (cells.length > MAX_TILES_PER_EDIT)
      throw new CommandRejected(`At most ${MAX_TILES_PER_EDIT.toLocaleString('en')} tiles at once.`)
    if (cells.some((c) => !Number.isInteger(c.x) || !Number.isInteger(c.y)))
      throw new CommandRejected('Tiles sit on whole-tile positions.')
    if (name === '') throw new CommandRejected('Pick a tile first.')
    const node = getNode(draft, path)
    if (node?.kind !== 'blueprint') throw new CommandRejected('That blueprint no longer exists.')
    const wanted = new Map(cells.map((c) => [cellKey(c), c]))
    if (name === null) removeTiles(node.payload, wanted)
    else layTiles(node.payload, wanted, name)
  }
})

function tileList(blueprint: JsonObject): BlueprintTile[] {
  const existing = blueprint['tiles']
  return (Array.isArray(existing) ? existing : []) as BlueprintTile[]
}

/** Removes the tiles on `cells`, and the list once it is empty. */
function removeTiles(blueprint: JsonObject, cells: ReadonlyMap<string, Position>): void {
  const list = tileList(blueprint)
  const kept = list.filter((t) => !cells.has(cellKey(t.position)))
  if (kept.length === list.length) return
  if (kept.length) blueprint['tiles'] = kept as unknown as JsonValue[]
  else delete blueprint['tiles']
}

/** Renames the tiles on `cells` and appends new ones where there is none. */
function layTiles(blueprint: JsonObject, cells: ReadonlyMap<string, Position>, name: string): void {
  const at = new Map(tileList(blueprint).map((t) => [cellKey(t.position), t]))
  const added: JsonValue[] = []
  for (const [key, cell] of cells) {
    const tile = at.get(key)
    if (!tile) added.push({ position: { x: cell.x, y: cell.y }, name })
    else if (tile.name !== name) tile.name = name
  }
  if (!added.length) return
  const existing = blueprint['tiles']
  if (Array.isArray(existing)) existing.push(...added)
  else insertKey(blueprint, 'tiles', added, BLUEPRINT_ORDER)
}

/**
 * The cells of the rectangle with corners `a` and `b` (any two opposite
 * corners, both included), or null when it has more than `MAX_TILES_PER_EDIT`.
 */
export function tileRect(a: Position, b: Position): Position[] | null {
  const left = Math.floor(Math.min(a.x, b.x))
  const right = Math.floor(Math.max(a.x, b.x))
  const top = Math.floor(Math.min(a.y, b.y))
  const bottom = Math.floor(Math.max(a.y, b.y))
  if ((right - left + 1) * (bottom - top + 1) > MAX_TILES_PER_EDIT) return null
  const cells: Position[] = []
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) cells.push({ x, y })
  return cells
}

/** The cell under a point in tile coordinates. */
export const tileAt = (p: Position): Position => ({ x: Math.floor(p.x), y: Math.floor(p.y) })

/**
 * The square of `size` × `size` cells a tile brush covers with its centre at
 * `world` (right and bottom exclusive). An odd size centres on the cell under
 * the point, an even one on the nearest cell corner.
 */
export function tileBrush(world: Position, size: number): Box {
  const left = Math.floor(world.x - size / 2 + 0.5)
  const top = Math.floor(world.y - size / 2 + 0.5)
  return { left, top, right: left + size, bottom: top + size }
}

/** The cells of a whole-tile box (right and bottom exclusive), in rows. */
export function boxCells(box: Box): Position[] {
  const cells: Position[] = []
  for (let y = box.top; y < box.bottom; y++)
    for (let x = box.left; x < box.right; x++) cells.push({ x, y })
  return cells
}

/** The tile the blueprint uses most (the first of equals), or undefined without tiles. */
export function mostUsedTile(blueprint: Blueprint): string | undefined {
  const counts = new Map<string, number>()
  for (const t of blueprint.tiles ?? []) counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  let best: string | undefined
  for (const [name, n] of counts) if (best === undefined || n > counts.get(best)!) best = name
  return best
}
