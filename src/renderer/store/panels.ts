import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { panelWidths, type PanelSide, type PanelWidths } from '@core/panels'

/**
 * Side panel widths (docs/spec/04-visualization.md § Side panel widths).
 * Saved in settings.json through the bridge; a side never resized uses its
 * default. Drags change the width on every move and save once, on release.
 */
interface PanelsState {
  widths: PanelWidths
  /** Sets a width without saving it (during a drag). */
  resize(side: PanelSide, width: number): void
  /** Saves the current widths (end of a drag or a key press). */
  commit(): void
  /** Back to the default width, saved. */
  reset(side: PanelSide): void
}

export const usePanels = create<PanelsState>()((set, get) => ({
  widths: {},

  resize(side, width) {
    if (get().widths[side] === width) return
    set((s) => ({ widths: { ...s.widths, [side]: width } }))
  },

  commit() {
    void window.api.ui.setPanels(get().widths)
  },

  reset(side) {
    const widths = { ...get().widths }
    delete widths[side]
    set({ widths })
    void window.api.ui.setPanels(widths)
  }
}))

function onWindowResize(listener: () => void): () => void {
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}

/** The widths to draw now: the saved ones, fitted to the window (`panelWidths`). */
export function usePanelLayout(): Record<PanelSide, number> & { windowWidth: number } {
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth)
  const widths = usePanels((s) => s.widths)
  return { ...panelWidths(widths, windowWidth), windowWidth }
}

/** Loads the saved widths once at startup. A side resized before they arrive keeps its width. */
export async function loadPanels(): Promise<void> {
  const saved = await window.api.ui.getPanels()
  usePanels.setState((s) => ({ widths: { ...saved, ...s.widths } }))
}
