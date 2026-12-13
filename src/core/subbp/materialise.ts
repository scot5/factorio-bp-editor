import { isJsonObject, type JsonObject } from '../codec'
import { copy } from '../edit/properties'
import type { Blueprint } from '../model'
import type { PrototypeDb } from '../prototypes'
import {
  isPlaceholder,
  parameterTitle,
  parametersOf,
  resolveVariant,
  type VariantChanges
} from '../variants'
import { parseFormula, variablesOf } from './formula'
import { sourceHash } from './hash'

/**
 * What a parent gets of a source (docs/spec/11-sub-blueprints.md
 * § Materialising): the variant resolved, and only the parts that are placed,
 * with the parameter entries the parent shares.
 */

export interface SubSource {
  /** The entry's title, used in warnings. */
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
   * The entries the parent's list gets (11 § Parameters), as the source has
   * them: id entries of placeholders, and every number entry, with their
   * names, variables and formulas.
   */
  parameters: JsonObject[]
  /** The whole resolved source, which an instance's own parameters change (§ Own parameters). */
  source: JsonObject
  /** `sourceHash` of the resolved source (11 § Out of date). */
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

/** A formula's game variables (`p0_s`): their placeholder's number. */
const GAME_VARIABLE = /^p(\d+)_(?:s|t|r|i[1-6])$/

export function materialise(source: SubSource, db?: PrototypeDb): Materialised {
  const resolved = source.variant
    ? resolveVariant(source.blueprint, source.variant, db).blueprint
    : copy(source.blueprint)
  return materialiseResolved(source.title, resolved, sourceHash(resolved))
}

/**
 * The parts of a resolved source a parent gets. `skip` leaves out the entries
 * at those places of its parameter list.
 */
export function materialiseResolved(
  title: string,
  resolved: JsonObject,
  hash: string,
  skip: ReadonlySet<number> = new Set()
): Materialised {
  const blueprint: JsonObject = {}
  for (const key of Object.keys(resolved)) if (PLACED_KEYS.has(key)) blueprint[key] = resolved[key]!
  blueprint['item'] = 'blueprint'

  const list = Array.isArray(resolved['parameters']) ? resolved['parameters'] : []
  const parameters = list
    .filter((_, index) => !skip.has(index))
    .filter(isJsonObject)
    .filter(
      (entry) =>
        entry['type'] === 'number' || (entry['type'] === 'id' && isPlaceholder(entry['id']))
    )
  return {
    blueprint: blueprint as Blueprint,
    parameters,
    source: resolved,
    hash,
    warnings: filledReads(title, parameters)
  }
}

/**
 * Formulas that read a placeholder the source no longer has (a variant
 * filled it in): in the parent, `pN` reads the parent's `parameter-N`.
 */
function filledReads(title: string, entries: readonly JsonObject[]): string[] {
  const placeholders = new Set(
    entries.flatMap((e) => (e['type'] === 'id' && typeof e['id'] === 'string' ? [e['id']] : []))
  )
  return parametersOf({ parameters: [...entries] }).flatMap((p) => {
    const formula = p.formula === undefined ? null : parseFormula(p.formula)
    if (!formula) return []
    const missing = variablesOf(formula).flatMap((name) => {
      const m = GAME_VARIABLE.exec(name)
      return m && !placeholders.has(`parameter-${m[1]}`) ? [`parameter-${m[1]}`] : []
    })
    return [...new Set(missing)].map(
      (placeholder) =>
        `${title}: ${parameterTitle(p)} reads ${placeholder}, which it fills in; in the parent the game reads the parent's ${placeholder}.`
    )
  })
}
