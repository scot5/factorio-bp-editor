import { directionVector, type Direction } from '../geometry'

/**
 * Balancer templates as text grids (docs/spec/06-analysis.md § 9 Balancer
 * generation). Each row is space-separated two-character cells, top row first,
 * with items flowing north: inputs at the bottom, outputs at the top.
 *
 * - `..` empty
 * - `b^` `b>` `bv` `b<` transport belt facing that way
 * - `i^` … underground belt entrance, `o^` … exit (the direction is the flow)
 * - `s^` … splitter: two cells side by side across the flow (`s^ s^`), read
 *   left to right (north and south) or top to bottom (east and west)
 */

export type TemplateRole = 'belt' | 'underground' | 'splitter'

export interface TemplateEntity {
  role: TemplateRole
  /** Centre in tiles, from the grid's top-left corner. */
  position: { x: number; y: number }
  direction: Direction
  /** Underground belts: entrance or exit. */
  type?: 'input' | 'output'
}

export interface ParsedGrid {
  /** Tiles across the flow. */
  width: number
  /** Tiles along the flow. */
  length: number
  entities: TemplateEntity[]
  /** Largest distance from an entrance to its exit, in tiles (0 without undergrounds). */
  longestUnderground: number
}

const DIRECTIONS: Record<string, Direction> = { '^': 0, '>': 4, v: 8, '<': 12 }
const ROLES: Record<string, TemplateRole> = {
  b: 'belt',
  i: 'underground',
  o: 'underground',
  s: 'splitter'
}

export function parseGrid(rows: readonly string[]): ParsedGrid {
  const cells = rows.map((row) => row.trim().split(/\s+/))
  const width = Math.max(...cells.map((r) => r.length))
  const entities: TemplateEntity[] = []
  const taken = new Set<string>()
  const cell = (x: number, y: number): string => cells[y]?.[x] ?? '..'
  for (let y = 0; y < cells.length; y++) {
    for (let x = 0; x < width; x++) {
      const token = cell(x, y)
      if (token !== '..' && !taken.has(`${x},${y}`))
        entities.push(parseCell(token, x, y, cell, taken))
    }
  }
  return { width, length: cells.length, entities, longestUnderground: longestPair(entities) }
}

/** One grid token at x,y; a splitter also takes its second half, which it marks in `taken`. */
function parseCell(
  token: string,
  x: number,
  y: number,
  cell: (x: number, y: number) => string,
  taken: Set<string>
): TemplateEntity {
  const role = ROLES[token[0]!]
  const direction = DIRECTIONS[token[1]!]
  if (!role || direction === undefined || token.length !== 2) {
    throw new Error(`Bad cell "${token}" at ${x},${y}`)
  }
  if (role !== 'splitter') {
    return {
      role,
      position: { x: x + 0.5, y: y + 0.5 },
      direction,
      ...(role === 'underground' ? { type: token.startsWith('i') ? 'input' : 'output' } : {})
    } as TemplateEntity
  }
  const across = direction % 8 === 0
  const [ox, oy] = across ? [x + 1, y] : [x, y + 1]
  if (cell(ox, oy) !== token) throw new Error(`Splitter at ${x},${y} has no second half`)
  taken.add(`${ox},${oy}`)
  return {
    role,
    position: across ? { x: x + 1, y: y + 0.5 } : { x: x + 0.5, y: y + 1 },
    direction
  }
}

/** Pairs each entrance with the nearest exit ahead of it facing the same way. */
function longestPair(entities: readonly TemplateEntity[]): number {
  let longest = 0
  const exits = entities.filter((e) => e.type === 'output')
  for (const start of entities) {
    if (start.type !== 'input') continue
    const { x: dx, y: dy } = directionVector(start.direction)
    let best = Infinity
    for (const end of exits) {
      if (end.direction !== start.direction) continue
      const along =
        (end.position.x - start.position.x) * dx + (end.position.y - start.position.y) * dy
      const aside =
        (end.position.x - start.position.x) * dy - (end.position.y - start.position.y) * dx
      if (along > 0 && aside === 0) best = Math.min(best, along)
    }
    if (best === Infinity)
      throw new Error(`Underground entrance at ${start.position.x},${start.position.y} has no exit`)
    longest = Math.max(longest, best)
  }
  return longest
}
