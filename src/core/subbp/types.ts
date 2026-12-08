import { z } from 'zod'

/**
 * Sub-blueprint instances and the links file (docs/spec/11-sub-blueprints.md
 * § Instance, § Library).
 */

export const LINKS_VERSION = 1
/** The most instances one blueprint holds (11 § Library). */
export const MAX_INSTANCES = 10_000
/** The largest links file (11 § Library). */
export const MAX_LINKS_BYTES = 64 * 1024 * 1024

const PositionSchema = z.object({ x: z.number(), y: z.number() })

export const PlacementSchema = z.object({
  /** Quarter turns clockwise, applied after the mirror. */
  turns: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  /** Horizontal mirror (x → −x), applied first. */
  mirror: z.boolean(),
  /** Whole tiles added after mirroring and turning around the source's origin. */
  offset: z.object({ x: z.int(), y: z.int() })
})

export const MemberSchema = z.object({
  /** The parent's `entity_number`. */
  entity: z.int().positive(),
  /** The source's `entity_number` when last synced. */
  src: z.int().positive(),
  /** The source entity's name and position when last synced, to match it on update. */
  name: z.string().min(1).max(200),
  at: PositionSchema
})

export const InstanceSchema = z.object({
  id: z.string().min(1).max(100),
  /** The library entry id of a blueprint or a variant. */
  source: z.string().min(1).max(100),
  /** The source's title when last synced, shown when the source is missing. */
  title: z.string().max(500),
  placement: PlacementSchema,
  members: z.array(MemberSchema),
  /**
   * Source entities left out because a member of another instance stands
   * where they go, with that member's `entity_number` (05 § Replacing). Their
   * wires go to that member, and an update treats those wires as its own.
   */
  shared: z.array(z.object({ src: z.int().positive(), entity: z.int().positive() })).optional(),
  /** The parent tile cells it placed (their top-left corners). */
  tiles: z.array(PositionSchema),
  /**
   * Placeholder renumbering, `parameter-0` → `parameter-3`, from before build
   * step 7 (11 § Parameters): placeholders are no longer renumbered, so new
   * records have none. An old record's entries are the id entries of its
   * targets.
   */
  parameters: z.array(
    z.object({ from: z.string().min(1).max(100), to: z.string().min(1).max(100) })
  ),
  /** The parent entries it needs, by `entryKey` (11 § Parameters). */
  entries: z.array(z.string().min(1).max(1_000)).max(1_000).optional(),
  /** `sourceHash` of the materialised source when last synced (11 § Out of date). */
  hash: z.string().max(100)
})

export const LinksFileSchema = z.object({
  version: z.literal(LINKS_VERSION),
  /** By book path: `''` for a lone blueprint, `'0/2'` in a book. */
  instances: z.record(z.string().max(200), z.array(InstanceSchema).max(MAX_INSTANCES))
})

export type Placement = z.infer<typeof PlacementSchema>
export type Member = z.infer<typeof MemberSchema>
export type Instance = z.infer<typeof InstanceSchema>
export type LinksFile = z.infer<typeof LinksFileSchema>

/** A links file read from untrusted JSON, or null when it does not parse. */
export function readLinksFile(value: unknown): LinksFile | null {
  const parsed = LinksFileSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
