import { z } from 'zod'
import type { JsonObject } from '../codec'
import type { PrototypeDb } from '../prototypes'

/**
 * What an id parameter can depend on (docs/spec/10-variants.md
 * § Dependencies): an ingredient or a product of the recipe another id
 * parameter names, written as one of these keys on the entry, with the other
 * entry's `id` (`'ingredient-of': 'parameter-0'`).
 */
export const RELATION_KINDS = [
  'ingredient-of',
  'item-ingredient-of',
  'fluid-ingredient-of',
  'product-of',
  'item-product-of',
  'fluid-product-of'
] as const

export type RelationKind = (typeof RELATION_KINDS)[number]

export const RelationSchema = z.object({
  kind: z.enum(RELATION_KINDS),
  /** The `id` of the entry it depends on. */
  of: z.string().min(1).max(200)
})
export type Relation = z.infer<typeof RelationSchema>

/** The dependency a parameter entry has. */
export function relationOf(entry: JsonObject): Relation | undefined {
  for (const kind of RELATION_KINDS) {
    const of = entry[kind]
    if (typeof of === 'string' && of) return { kind, of }
  }
  return undefined
}

/** "item ingredient of" */
export const relationKindText = (kind: RelationKind): string => kind.replaceAll('-', ' ')

/** "item ingredient of parameter-0", or "independent". */
export const relationText = (relation: Relation | null | undefined): string =>
  relation ? `${relationKindText(relation.kind)} ${relation.of}` : 'independent'

export const sameRelation = (
  a: Relation | null | undefined,
  b: Relation | null | undefined
): boolean => a?.kind === b?.kind && a?.of === b?.of

/** "a, b and c" */
export const listText = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : (names[0] ?? '')

/** An ingredient or product, as a signal: an item has no `type`. */
export interface RelatedSignal {
  type?: string
  name: string
}

/**
 * What the `nth` entry (from 0) with this kind of dependency on `id` stands
 * for: the game gives the first such entry the recipe's first ingredient, the
 * second its second. An item or fluid stands for the recipe with its name.
 * Undefined when the recipe is unknown or has no such ingredient.
 */
export function relatedSignal(
  db: PrototypeDb,
  kind: RelationKind,
  id: string,
  nth: number
): RelatedSignal | undefined {
  const recipe = db.recipes[id]
  if (!recipe) return undefined
  const list = kind.endsWith('ingredient-of') ? recipe.ingredients : recipe.results
  const only = /^(item|fluid)-/.exec(kind)?.[1]
  const found = list.filter((part) => only === undefined || part.type === only)[nth]
  if (!found) return undefined
  return found.type === 'item' ? { name: found.name } : { type: found.type, name: found.name }
}
