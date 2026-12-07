import { isJsonObject, type JsonObject } from '../codec'
import { copy } from '../edit/properties'
import type { Blueprint } from '../model'
import type { PrototypeDb } from '../prototypes'
import {
  isPlaceholder,
  parameterTitle,
  replaceNumbers,
  resolveVariant,
  type VariantChanges
} from '../variants'
import { sourceHash } from './hash'
import { computeDependents, placeholderOrder, usedPlaceholders } from './parameters'

/**
 * What a parent gets of a source (docs/spec/11-sub-blueprints.md
 * § Materialising): the variant resolved, dependent formulas worked out, and
 * only the parts that are placed.
 */

export interface SubSource {
  /** The entry's title, used in parameter names and warnings. */
  title: string
  /** The entry's blueprint, or a variant's base. */
  blueprint: JsonObject
  /** A variant's changes, resolved against `blueprint`. */
  variant?: VariantChanges
}

export interface Materialised {
  /** `entities`, `wires`, `schedules`, `stock_connections` and `tiles`, plus `item` and `version`. */
  blueprint: Blueprint
  /**
   * The parameter entries of placeholders left unset, for the parent's list:
   * named "<title>: <name>", ids still the source's (renumbered by `place`).
   */
  parameters: JsonObject[]
  /** Every placeholder the placed parts use, in order. */
  placeholders: string[]
  /** `sourceHash` of the resolved source and the formula inputs (11 § Out of date). */
  hash: string
  warnings: string[]
}

/** The source keys a parent gets; label, description, icons, snapping and parameters are left out. */
const PLACED_KEYS = new Set([
  'entities',
  'wires',
  'schedules',
  'stock_connections',
  'tiles',
  'item',
  'version'
])

export function materialise(source: SubSource, db?: PrototypeDb): Materialised {
  const resolved = source.variant
    ? resolveVariant(source.blueprint, source.variant, db).blueprint
    : copy(source.blueprint)
  const dependents = computeDependents(resolved, db)
  const hash = sourceHash(resolved, dependents.inputs)
  replaceNumbers(resolved, dependents.values)

  const blueprint: JsonObject = {}
  for (const key of Object.keys(resolved)) if (PLACED_KEYS.has(key)) blueprint[key] = resolved[key]!
  blueprint['item'] = 'blueprint'

  const placeholders = usedPlaceholders({ ...blueprint, parameters: resolved['parameters'] ?? [] })
  const list = Array.isArray(resolved['parameters']) ? resolved['parameters'] : []
  const parameters = list.filter(isJsonObject).flatMap((entry): JsonObject[] => {
    if (entry['type'] !== 'id' || !isPlaceholder(entry['id'])) return []
    const name = typeof entry['name'] === 'string' && entry['name'] ? entry['name'] : undefined
    return [renamed(entry, name ? `${source.title}: ${name}` : source.title)]
  })

  const warnings = dependents.kept.map(
    ({ parameter, reason }) =>
      `${source.title}: ${parameterTitle(parameter)} ${reason}, kept at ${parameter.number ?? '?'}.`
  )
  return {
    blueprint: blueprint as Blueprint,
    parameters,
    placeholders: [...placeholders].sort(placeholderOrder),
    hash,
    warnings
  }
}

/** A copy of a parameter entry with a new `name`, where the game puts it (after `type`). */
function renamed(entry: JsonObject, name: string): JsonObject {
  const out: JsonObject = {}
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'name') continue
    out[key] = value
    if (key === 'type') out['name'] = name
  }
  if (!('name' in out)) return { name, ...out }
  return out
}
