import { create } from 'zustand'
import type { Turn } from '@core/edit'
import type { WireColor, WireEnd } from '@core/model'

/**
 * The active editor tool (docs/spec/05-editing.md § Tools): select, place
 * with an entity from the palette held on the cursor, or the wire tool. The
 * ghost direction and the wire colour are kept between uses, as the game
 * keeps the cursor item's direction.
 */

export interface PlaceTarget {
  /** The item picked in the palette (its icon), or the entity name without game data. */
  item: string
  entity: string
}

export interface WireToolState {
  color: WireColor
  /** The end the wire in hand starts from, or null before the first click. */
  from: WireEnd | null
}

const WIRE_COLORS: readonly WireColor[] = ['red', 'green', 'copper']

interface ToolState {
  place: PlaceTarget | null
  /** 16-way direction of the ghost. */
  direction: number
  wire: WireToolState | null
  /** The colour W picks up next. */
  wireColor: WireColor
  /** Picks an entity for the place tool; null goes back to select. */
  setPlace(target: PlaceTarget | null, direction?: number): void
  rotate(turn: Turn): void
  /** Takes a wire of a colour (dropping the place tool); null goes back to select. */
  setWire(color: WireColor | null): void
  /** W: takes the last wire colour, or the next colour when a wire is already held. */
  cycleWire(): void
  setWireFrom(from: WireEnd | null): void
}

export const useTool = create<ToolState>()((set) => ({
  place: null,
  direction: 0,
  wire: null,
  wireColor: 'red',
  setPlace(target, direction) {
    set((s) => ({
      place: target,
      direction: direction ?? s.direction,
      wire: target ? null : s.wire
    }))
  },
  rotate(turn) {
    set((s) => ({ direction: (s.direction + (turn === 'cw' ? 4 : 12)) % 16 }))
  },
  setWire(color) {
    set((s) =>
      color
        ? { wire: { color, from: null }, wireColor: color, place: null }
        : { wire: null, wireColor: s.wireColor }
    )
  },
  cycleWire() {
    set((s) => {
      const color = s.wire
        ? WIRE_COLORS[(WIRE_COLORS.indexOf(s.wire.color) + 1) % WIRE_COLORS.length]!
        : s.wireColor
      return { wire: { color, from: null }, wireColor: color, place: null }
    })
  },
  setWireFrom(from) {
    set((s) => (s.wire ? { wire: { ...s.wire, from } } : {}))
  }
}))
