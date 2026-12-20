import { rotateDirection, type Direction } from '../geometry'
import type { PrototypeDb } from '../prototypes'
import { parseGrid, type ParsedGrid, type TemplateRole } from './grid'
import { BALANCER_TEMPLATES, type BalancerTemplate } from './templates'

/**
 * Picks and places a balancer template (docs/spec/06-analysis.md § 9
 * Balancer generation): the smallest one that fits the request and the belt
 * tier's underground reach, turned to the flow direction and moved to the origin.
 */

export interface BalancerRequest {
  inputs: number
  outputs: number
  /** true: only throughput-unlimited templates. */
  tu?: boolean
  /** Most tiles across the flow. */
  maxWidth?: number
  /** Most tiles along the flow. */
  maxLength?: number
}

/** The prototypes a template's roles become. */
export interface BeltTier {
  belt: string
  underground: string
  splitter: string
  /** The underground's max_distance; unknown without game data. */
  maxDistance?: number
}

export interface TemplateSize {
  id: string
  inputs: number
  outputs: number
  tu: boolean
  width: number
  length: number
}

export interface PlacedEntity {
  name: string
  position: { x: number; y: number }
  direction: Direction
  type?: 'input' | 'output'
}

const PARSED = new Map<string, ParsedGrid>()

export function parsedTemplate(t: BalancerTemplate): ParsedGrid {
  let parsed = PARSED.get(t.id)
  if (!parsed) {
    parsed = parseGrid(t.grid)
    PARSED.set(t.id, parsed)
  }
  return parsed
}

export function templateSize(t: BalancerTemplate): TemplateSize {
  const { width, length } = parsedTemplate(t)
  return { id: t.id, inputs: t.inputs, outputs: t.outputs, tu: t.tu, width, length }
}

/** Every template, smallest first. */
export function templateSizes(): TemplateSize[] {
  return BALANCER_TEMPLATES.map(templateSize).sort(bySize)
}

const bySize = (a: TemplateSize, b: TemplateSize): number =>
  a.width * a.length - b.width * b.length || Number(b.tu) - Number(a.tu) || a.length - b.length

/**
 * The smallest template that fits; among equal areas a TU one first. A
 * template whose longest underground is beyond the tier's reach does not fit.
 */
export function pickTemplate(
  request: BalancerRequest,
  tier: BeltTier
): BalancerTemplate | undefined {
  const fits = BALANCER_TEMPLATES.filter((t) => {
    const { width, length, longestUnderground } = parsedTemplate(t)
    return (
      t.inputs === request.inputs &&
      t.outputs === request.outputs &&
      (!request.tu || t.tu) &&
      (request.maxWidth === undefined || width <= request.maxWidth) &&
      (request.maxLength === undefined || length <= request.maxLength) &&
      (tier.maxDistance === undefined || longestUnderground <= tier.maxDistance)
    )
  })
  return fits.toSorted((a, b) => bySize(templateSize(a), templateSize(b)))[0]
}

/**
 * The template's entities with tier names, turned so items flow in
 * `direction` (0, 4, 8 or 12) and moved so the top-left corner of its
 * bounding box is the tile `origin`.
 */
export function placeTemplate(
  t: BalancerTemplate,
  tier: BeltTier,
  origin: { x: number; y: number },
  direction: Direction
): { entities: PlacedEntity[]; width: number; height: number } {
  const { width, length, entities } = parsedTemplate(t)
  const turns = direction / 4
  let w = width
  let h = length
  let points = entities.map((e) => ({ ...e.position }))
  for (let i = 0; i < turns; i++) {
    // A clockwise quarter turn inside a w × h box: (x, y) → (h − y, x).
    points = points.map((p) => ({ x: h - p.y, y: p.x }))
    ;[w, h] = [h, w]
  }
  const names: Record<TemplateRole, string> = {
    belt: tier.belt,
    underground: tier.underground,
    splitter: tier.splitter
  }
  return {
    width: w,
    height: h,
    entities: entities.map((e, i) => ({
      name: names[e.role],
      position: { x: origin.x + points[i]!.x, y: origin.y + points[i]!.y },
      direction: rotateDirection(e.direction, turns),
      ...(e.type ? { type: e.type } : {})
    }))
  }
}

/** Why a belt tier cannot be resolved; the message says what to do. */
export class TierRefused extends Error {}

const BELT_SUFFIX = 'transport-belt'

/**
 * The underground belt and splitter that go with a transport belt. With game
 * data: the ones with the same belt speed, preferring the same name prefix
 * ("fast-"). Without: the prefix of the vanilla names.
 */
export function resolveTier(db: PrototypeDb | null, belt: string = BELT_SUFFIX): BeltTier {
  const prefix = belt.endsWith(BELT_SUFFIX) ? belt.slice(0, -BELT_SUFFIX.length) : undefined
  if (!db) {
    if (prefix === undefined) {
      throw new TierRefused(
        `Without game data the belt must be a transport belt name ending in "${BELT_SUFFIX}".`
      )
    }
    return { belt, underground: `${prefix}underground-belt`, splitter: `${prefix}splitter` }
  }
  const proto = db.entities[belt]
  if (proto?.type !== 'transport-belt') {
    throw new TierRefused(`${belt} is not a transport belt in the loaded game data.`)
  }
  const speed = proto.stats?.beltSpeed
  const match = (type: string): string => {
    const names = Object.keys(db.entities).filter(
      (n) => db.entities[n]!.type === type && db.entities[n]!.stats?.beltSpeed === speed
    )
    const named = names.find((n) => prefix !== undefined && n === `${prefix}${type}`)
    const found = named ?? names.toSorted((a, b) => a.localeCompare(b))[0]
    if (!found) throw new TierRefused(`No ${type} has the speed of ${belt}.`)
    return found
  }
  const underground = match('underground-belt')
  const maxDistance = db.entities[underground]!.stats?.maxDistance
  return {
    belt,
    underground,
    splitter: match('splitter'),
    ...(maxDistance === undefined ? {} : { maxDistance })
  }
}
