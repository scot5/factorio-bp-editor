import { z } from 'zod'
import { decode, rootKind, rootPayload, type JsonObject } from '../codec'

/**
 * The replacement blueprint of a `propose_import` (docs/spec/07-agent-acp.md
 * § Write tools): from a blueprint string the user gave, or from plain
 * blueprint JSON the agent wrote, so the agent never has to encode a string.
 */

/** Most entities a JSON import takes. */
export const MAX_IMPORT_ENTITIES = 10_000

const position = z.object({ x: z.number(), y: z.number() })

/** One entity as the agent writes it: blueprint JSON, entity_number optional. */
const importEntity = z.looseObject({
  entity_number: z.int().positive().optional(),
  name: z.string().min(1),
  position,
  direction: z.int().min(0).max(15).optional()
})

/** A blueprint as the agent writes it: the game's blueprint JSON, with defaults. */
export const IMPORT_BLUEPRINT = z
  .looseObject({
    entities: z.array(importEntity).max(MAX_IMPORT_ENTITIES),
    version: z
      .int()
      .nonnegative()
      .optional()
      .describe('Packed game version; leave it out to keep the current one.'),
    tiles: z
      .array(z.looseObject({ name: z.string().min(1), position }))
      .optional()
      .describe('Tiles by their top-left corner, in whole tiles.'),
    wires: z
      .array(z.tuple([z.int(), z.int(), z.int(), z.int()]))
      .optional()
      .describe(
        '[entity_number, connector, entity_number, connector] per wire (connector 1 red, 2 green, 3 red, 4 green output side of combinators, 5 copper).'
      )
  })
  .describe(
    'Plain blueprint JSON, as in the game (the "blueprint" object without the outer wrapper): entities with name, position (centre, in tiles), direction (16-way) and any other entity keys (type for underground belts, input_priority, filters, control_behavior, …). entity_numbers may be left out (numbered in order). label, description, icons and other blueprint keys left out are kept from the current blueprint.'
  )

export type ImportBlueprint = z.infer<typeof IMPORT_BLUEPRINT>

/** Thrown for input the agent should fix; the tool turns it into `invalid-input`. */
export class ImportRefused extends Error {}

/** Blueprint keys that describe the old layout and are never kept from it. */
const LAYOUT_KEYS: ReadonlySet<string> = new Set([
  'entities',
  'tiles',
  'wires',
  'schedules',
  'stock_connections'
])

/** The blueprint payload a blueprint string holds; refuses a book or planner. */
export function blueprintFromString(text: string): JsonObject {
  let envelope
  try {
    envelope = decode(text)
  } catch (error) {
    throw new ImportRefused(error instanceof Error ? error.message : String(error))
  }
  if (rootKind(envelope) !== 'blueprint')
    throw new ImportRefused('propose_import takes a blueprint string, not a book or planner.')
  return rootPayload(envelope)
}

/**
 * The blueprint payload for plain blueprint JSON: the current blueprint's own
 * keys (label, icons, version, …) except its layout, then the given ones;
 * entity_numbers filled in order when none are given.
 */
export function blueprintFromJson(input: ImportBlueprint, current: JsonObject): JsonObject {
  const kept = Object.fromEntries(Object.entries(current).filter(([k]) => !LAYOUT_KEYS.has(k)))
  const entities = numbered(input.entities)
  if (input.wires?.length) checkWires(input.wires, entities)
  return { ...kept, ...(input as JsonObject), item: 'blueprint', entities }
}

function numbered(entities: ImportBlueprint['entities']): JsonObject[] {
  const given = entities.filter((e) => e.entity_number !== undefined).length
  if (given === 0)
    return entities.map((e, i) => ({ entity_number: i + 1, ...(e as JsonObject) }) as JsonObject)
  if (given < entities.length)
    throw new ImportRefused('Give entity_number on every entity, or on none (numbered in order).')
  const seen = new Set<number>()
  for (const e of entities) {
    if (seen.has(e.entity_number!))
      throw new ImportRefused(`entity_number ${e.entity_number} is used twice.`)
    seen.add(e.entity_number!)
  }
  return entities as JsonObject[]
}

function checkWires(wires: NonNullable<ImportBlueprint['wires']>, entities: JsonObject[]): void {
  const numbers = new Set(
    entities.map((e) => e['entity_number']).filter((n) => typeof n === 'number')
  )
  for (const [a, , b] of wires) {
    for (const n of [a, b]) {
      if (!numbers.has(n))
        throw new ImportRefused(`A wire names entity_number ${n}, which no entity has.`)
    }
  }
}
