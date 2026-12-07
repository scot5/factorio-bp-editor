import type { RootKind } from '@core/codec'

/** The kinds a badge shows: the root kinds, and library variants (10 § Library). */
export type BadgeKind = RootKind | 'variant'

export const KIND_STYLES: Record<BadgeKind, { letter: string; className: string; label: string }> =
  {
    blueprint: { letter: 'B', className: 'bg-[#3d6fb6]', label: 'Blueprint' },
    blueprint_book: { letter: 'Bk', className: 'bg-[#8a5a2b]', label: 'Blueprint book' },
    deconstruction_planner: {
      letter: 'D',
      className: 'bg-[#b23b3b]',
      label: 'Deconstruction planner'
    },
    upgrade_planner: { letter: 'U', className: 'bg-[#3f8f4f]', label: 'Upgrade planner' },
    variant: { letter: 'V', className: 'bg-[#6b4fa3]', label: 'Variant' }
  }

export function kindLabel(kind: RootKind): string {
  return KIND_STYLES[kind].label
}
