import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import {
  STRIPE_WIDTH,
  openTools,
  panelWidths,
  type LeftTool,
  type OpenTools,
  type PanelSide,
  type PanelWidths,
  type RightTool,
  type SavedPanels
} from '@core/panels'

/**
 * Side panels (docs/spec/04-visualization.md § Side panels): the tool window
 * open on each side (or none: collapsed to its stripe) and the widths. Saved
 * in settings.json through the bridge; a side never changed uses its default.
 * Drags change the width on every move and save once, on release.
 */
interface PanelsState {
  widths: PanelWidths
  /** The open tool of each side the user changed; other sides use the default. */
  open: Partial<OpenTools>
  /** The debugger's timeline height, once changed. */
  timeline?: number
  /** Sets the timeline height without saving it (during a drag). */
  resizeTimeline(height: number): void
  /** Sets a width without saving it (during a drag). */
  resize(side: PanelSide, width: number): void
  /** Saves the current layout (end of a drag or a key press). */
  commit(): void
  /** Back to the default width, saved. */
  reset(side: PanelSide): void
  /** Opens a tool window, or collapses the side when it is the one open. Saved. */
  toggle<S extends PanelSide>(side: S, tool: ToolOf<S>): void
  /** Opens a tool window (never collapses). Saved when it changes. */
  show<S extends PanelSide>(side: S, tool: ToolOf<S>): void
}

export type ToolOf<S extends PanelSide> = S extends 'left' ? LeftTool : RightTool

const saved = (s: Pick<PanelsState, 'widths' | 'open' | 'timeline'>): SavedPanels => ({
  ...s.widths,
  ...(Object.keys(s.open).length ? { open: s.open } : {}),
  ...(s.timeline === undefined ? {} : { timeline: s.timeline })
})

export const usePanels = create<PanelsState>()((set, get) => ({
  widths: {},
  open: {},

  resize(side, width) {
    if (get().widths[side] === width) return
    set((s) => ({ widths: { ...s.widths, [side]: width } }))
  },

  resizeTimeline(height) {
    if (get().timeline !== height) set({ timeline: height })
  },

  commit() {
    void window.api.ui.setPanels(saved(get()))
  },

  reset(side) {
    const widths = { ...get().widths }
    delete widths[side]
    set({ widths })
    get().commit()
  },

  toggle(side, tool) {
    const current = openTools(get())[side]
    set((s) => ({ open: { ...s.open, [side]: current === tool ? null : tool } }))
    get().commit()
  },

  show(side, tool) {
    if (openTools(get())[side] === tool) return
    set((s) => ({ open: { ...s.open, [side]: tool } }))
    get().commit()
  }
}))

/** The open tool of each side. */
export function useOpenTools(): OpenTools {
  const open = usePanels((s) => s.open)
  return openTools({ open })
}

function onWindowResize(listener: () => void): () => void {
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}

/**
 * The widths to draw now: the saved ones, fitted to the room between the two
 * stripes (`panelWidths`); a collapsed side is 0. `windowWidth` is that room.
 */
export function usePanelLayout(): Record<PanelSide, number> & { windowWidth: number } {
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth)
  const widths = usePanels((s) => s.widths)
  const tools = useOpenTools()
  const room = windowWidth - 2 * STRIPE_WIDTH
  const collapsed = { left: tools.left === null, right: tools.right === null }
  return { ...panelWidths(widths, room, collapsed), windowWidth: room }
}

/** Loads the saved layout once at startup. A side changed before it arrives keeps its change. */
export async function loadPanels(): Promise<void> {
  const { open, timeline, ...widths } = await window.api.ui.getPanels()
  usePanels.setState((s) => ({
    widths: { ...widths, ...s.widths },
    open: { ...open, ...s.open },
    ...(s.timeline === undefined && timeline !== undefined ? { timeline } : {})
  }))
}
