import { create } from 'zustand'
import type { Turn } from '@core/edit'
import type { Blueprint, WireColor, WireEnd } from '@core/model'
import type { Materialised, Placement } from '@core/subbp'

/**
 * The active editor tool (docs/spec/05-editing.md § Tools): select, place
 * with an entity from the palette held on the cursor, the wire tool, the tile
 * brush, or paste with the clipboard held on the cursor (05 § Copy and paste). The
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

export interface PasteState {
  /** The clipboard: a blueprint, turned and flipped while in hand. */
  clip: Blueprint
  /** A sub-blueprint in hand instead (11 § Canvas and UI): `clip` is its source, oriented. */
  instance?: InstanceInHand
}

/** A library entry held to place as sub-blueprint instances. */
export interface InstanceInHand {
  /** The source's library entry id. */
  source: string
  title: string
  materialised: Materialised
  /** How the source is turned and mirrored; the click adds the offset. */
  orientation: Pick<Placement, 'turns' | 'mirror'>
}

const WIRE_COLORS: readonly WireColor[] = ['red', 'green', 'copper']

/** Tile brush sizes, in tiles per side (the game's range). */
export const TILE_BRUSH_MIN = 1
export const TILE_BRUSH_MAX = 64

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
  paste: PasteState | null
  /** Takes the clipboard (or a sub-blueprint) in hand, dropping the other tools; null goes back to select. */
  setPaste(clip: Blueprint | null, instance?: InstanceInHand): void
  /** The tile brush: the tile it lays, or null when it is not held. */
  tile: string | null
  /** The tile T picks up again. */
  lastTile: string | null
  /** Brush size in tiles per side. */
  tileSize: number
  /** Takes the tile brush with a tile (dropping the other tools); null goes back to select. */
  setTile(name: string | null): void
  /** Grows or shrinks the brush by `delta` tiles per side, within its range. */
  resizeTile(delta: number): void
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
      wire: target ? null : s.wire,
      paste: target ? null : s.paste,
      tile: target ? null : s.tile
    }))
  },
  rotate(turn) {
    set((s) => ({ direction: (s.direction + (turn === 'cw' ? 4 : 12)) % 16 }))
  },
  setWire(color) {
    set((s) =>
      color
        ? { wire: { color, from: null }, wireColor: color, place: null, paste: null, tile: null }
        : { wire: null, wireColor: s.wireColor }
    )
  },
  cycleWire() {
    set((s) => {
      const color = s.wire
        ? WIRE_COLORS[(WIRE_COLORS.indexOf(s.wire.color) + 1) % WIRE_COLORS.length]!
        : s.wireColor
      return {
        wire: { color, from: null },
        wireColor: color,
        place: null,
        paste: null,
        tile: null
      }
    })
  },
  setWireFrom(from) {
    set((s) => (s.wire ? { wire: { ...s.wire, from } } : {}))
  },
  paste: null,
  setPaste(clip, instance) {
    set(
      clip
        ? {
            paste: instance ? { clip, instance } : { clip },
            place: null,
            wire: null,
            tile: null
          }
        : { paste: null }
    )
  },
  tile: null,
  lastTile: null,
  tileSize: 1,
  setTile(name) {
    set(
      name ? { tile: name, lastTile: name, place: null, wire: null, paste: null } : { tile: null }
    )
  },
  resizeTile(delta) {
    set((s) => ({
      tileSize: Math.min(TILE_BRUSH_MAX, Math.max(TILE_BRUSH_MIN, s.tileSize + delta))
    }))
  }
}))
