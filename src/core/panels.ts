/**
 * Widths of the resizable side panels (docs/spec/04-visualization.md § Side
 * panel widths). Pure rules shared by the renderer (drag, window resize) and
 * main (sanitising what is saved in settings.json).
 */

export type PanelSide = 'left' | 'right'

/** Saved widths in CSS pixels; a missing side uses its default. */
export type PanelWidths = Partial<Record<PanelSide, number>>

export const PANEL_DEFAULT_WIDTH: Readonly<Record<PanelSide, number>> = { left: 256, right: 320 }
export const PANEL_MIN_WIDTH: Readonly<Record<PanelSide, number>> = { left: 200, right: 280 }

/** The canvas never gets narrower than this while a panel is dragged or the window shrinks. */
export const CANVAS_MIN_WIDTH = 320

/** Upper bound for a saved width, so a bad renderer cannot store nonsense. */
export const MAX_PANEL_WIDTH = 4000

/** Arrow-key step on a focused resize handle; Shift takes the large step. */
export const PANEL_KEY_STEP = 16
export const PANEL_KEY_STEP_LARGE = 64

const SIDES: readonly PanelSide[] = ['left', 'right']

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** Keeps the valid entries of untrusted saved widths (finite, within limits, rounded). */
export function sanitizePanelWidths(value: unknown): PanelWidths {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const out: PanelWidths = {}
  for (const side of SIDES) {
    const width = record[side]
    if (typeof width === 'number' && Number.isFinite(width))
      out[side] = Math.round(clamp(width, PANEL_MIN_WIDTH[side], MAX_PANEL_WIDTH))
  }
  return out
}

/**
 * The width a drag or key press asks for, limited so the panel stays at least
 * its minimum and the canvas keeps `CANVAS_MIN_WIDTH` next to the other panel.
 */
export function clampPanelWidth(
  side: PanelSide,
  width: number,
  windowWidth: number,
  otherWidth: number
): number {
  const max = Math.min(MAX_PANEL_WIDTH, windowWidth - otherWidth - CANVAS_MIN_WIDTH)
  return Math.round(clamp(width, PANEL_MIN_WIDTH[side], max))
}

/**
 * The widths to draw for a window width. Saved widths win while they fit; on a
 * window too narrow for both, the panel with more room above its minimum gives
 * way first. The saved widths are not changed, so a wider window restores them.
 */
export function panelWidths(saved: PanelWidths, windowWidth: number): Record<PanelSide, number> {
  const out = {
    left: clamp(saved.left ?? PANEL_DEFAULT_WIDTH.left, PANEL_MIN_WIDTH.left, MAX_PANEL_WIDTH),
    right: clamp(saved.right ?? PANEL_DEFAULT_WIDTH.right, PANEL_MIN_WIDTH.right, MAX_PANEL_WIDTH)
  }
  let over = out.left + out.right + CANVAS_MIN_WIDTH - windowWidth
  const slack = (side: PanelSide): number => out[side] - PANEL_MIN_WIDTH[side]
  const order: PanelSide[] = slack('right') >= slack('left') ? ['right', 'left'] : ['left', 'right']
  for (const side of order) {
    if (over <= 0) break
    const take = Math.min(over, slack(side))
    out[side] -= take
    over -= take
  }
  return { left: Math.round(out.left), right: Math.round(out.right) }
}
