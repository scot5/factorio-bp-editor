import { z } from 'zod'
import { ParameterChangesSchema, ParameterKeySchema } from '../variants/types'

/**
 * Sub-blueprint instances and the links file (docs/spec/11-sub-blueprints.md
 * § Instance, § Library). Version 1 files, from when documents were books,
 * kept a list per book path (`''` for a lone blueprint); `readLinksFile`
 * takes the root's, and converting an old book entry reads them all
 * (`readBookLinksFile`).
 */

export const LINKS_VERSION = 2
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

/** The longest name and formula variable a separate entry gets. */
export const MAX_OWN_NAME = 600
export const MAX_OWN_VARIABLE = 200

/**
 * The separate parent entry of a number parameter the instance changed (11
 * § Own parameters): the name, formula variable and literal picked for it,
 * kept so that an update picks the same ones.
 */
export const OwnEntrySchema = z.object({
  key: ParameterKeySchema,
  type: z.literal('number'),
  name: z.string().min(1).max(MAX_OWN_NAME).optional(),
  variable: z.string().min(1).max(MAX_OWN_VARIABLE).optional(),
  number: z.int().optional()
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
  hash: z.string().max(100),
  /** The instance's own parameter values, names, variables and formulas (11 § Own parameters). */
  overrides: ParameterChangesSchema.optional(),
  /** The separate parent entries the changed number parameters got. */
  own: z.array(OwnEntrySchema).max(1_000).optional()
})

export const LinksFileSchema = z.object({
  version: z.literal(LINKS_VERSION),
  instances: z.array(InstanceSchema).max(MAX_INSTANCES)
})

const BookLinksFileSchema = z.object({
  version: z.literal(1),
  /** By book path: `''` for a lone blueprint, `'0/2'` in a book. */
  instances: z.record(z.string().max(200), z.array(InstanceSchema).max(MAX_INSTANCES))
})

export type Placement = z.infer<typeof PlacementSchema>
export type Member = z.infer<typeof MemberSchema>
export type OwnEntry = z.infer<typeof OwnEntrySchema>
export type Instance = z.infer<typeof InstanceSchema>
export type LinksFile = z.infer<typeof LinksFileSchema>

/**
 * A links file read from untrusted JSON, or null when it does not parse. A
 * version 1 file gives its root blueprint's instances.
 */
export function readLinksFile(value: unknown): LinksFile | null {
  const old = BookLinksFileSchema.safeParse(value)
  if (old.success) return { version: LINKS_VERSION, instances: old.data.instances[''] ?? [] }
  const parsed = LinksFileSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * The instances of a version 1 links file by book path, for converting an
 * old book entry (08 § Folders and books); null when it is not one.
 */
export function readBookLinksFile(value: unknown): Record<string, Instance[]> | null {
  const parsed = BookLinksFileSchema.safeParse(value)
  return parsed.success ? parsed.data.instances : null
}
