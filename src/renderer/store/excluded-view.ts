import { layoutBlueprint, type Blueprint } from '@core/model'
import type { PrototypeLookup } from '@core/prototypes'
import type { ExcludedEntity } from '@core/variants'
import type { Ghost } from '../canvas/scene'
import { spriteSourceFor, type SpriteResolver } from '../canvas/sprite-source'

/**
 * A variant's excluded entities as faded parts for the canvas
 * (docs/spec/10-variants.md § Excluded entities). Each part's `layout.index`
 * is its base index, which is what a click on it picks.
 */
export function excludedParts(
  entities: readonly ExcludedEntity[] | undefined,
  lookup: PrototypeLookup,
  resolver: SpriteResolver | null,
  icon: ((name: string) => string | null) | null
): Ghost[] {
  if (!entities?.length) return []
  const layout = layoutBlueprint({ entities: entities.map((e) => e.entity) } as Blueprint, lookup)
  const sprites = resolver ? spriteSourceFor(resolver, layout) : null
  return layout.entities.map((e) => ({
    layers: sprites?.entity(e) ?? null,
    icon: icon?.(e.entity.name) ?? null,
    layout: { ...e, index: entities[e.index]!.index },
    overlap: 'excluded'
  }))
}
