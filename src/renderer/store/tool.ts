import { create } from 'zustand'
import type { Turn } from '@core/edit'

/**
 * The active editor tool (docs/spec/05-editing.md § Tools): select, or place
 * with an entity from the palette held on the cursor. The ghost direction is
 * kept between placements, as the game keeps the cursor item's direction.
 */

export interface PlaceTarget {
  /** The item picked in the palette (its icon), or the entity name without game data. */
  item: string
  entity: string
}

interface ToolState {
  place: PlaceTarget | null
  /** 16-way direction of the ghost. */
  direction: number
  /** Picks an entity for the place tool; null goes back to select. */
  setPlace(target: PlaceTarget | null, direction?: number): void
  rotate(turn: Turn): void
}

export const useTool = create<ToolState>()((set) => ({
  place: null,
  direction: 0,
  setPlace(target, direction) {
    set((s) => ({ place: target, direction: direction ?? s.direction }))
  },
  rotate(turn) {
    set((s) => ({ direction: (s.direction + (turn === 'cw' ? 4 : 12)) % 16 }))
  }
}))
