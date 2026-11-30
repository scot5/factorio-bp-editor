/**
 * The side panels (docs/spec/04-visualization.md § Side panels): which tool
 * window each side shows, and their widths. Pure rules shared by the renderer
 * (drag, window resize) and main (sanitising what is saved in settings.json).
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

/** The tool windows of each side, in stripe order (IntelliJ-style). */
export const PANEL_TOOLS = {
  left: ['library', 'blueprint'],
  right: ['inspector', 'analysis', 'agent', 'debug']
} as const

export type LeftTool = (typeof PANEL_TOOLS.left)[number]
export type RightTool = (typeof PANEL_TOOLS.right)[number]

/** The tool window open on each side; null collapses the side to its stripe. */
export interface OpenTools {
  left: LeftTool | null
  right: RightTool | null
}

export const DEFAULT_TOOLS: Readonly<OpenTools> = { left: 'blueprint', right: 'inspector' }

/** Width of the icon stripe on the outer edge of each side, in CSS pixels. */
export const STRIPE_WIDTH = 32

/** The debugger's timeline strip below the canvas (09 § Watches and the timeline), in CSS pixels. */
export const TIMELINE_DEFAULT_HEIGHT = 160
export const TIMELINE_MIN_HEIGHT = 80
export const TIMELINE_MAX_HEIGHT = 2000
/** The canvas keeps at least this height above the timeline. */
export const CANVAS_MIN_HEIGHT = 160

/** What settings.json keeps: the widths, the open tool per side once changed, and the timeline height. */
export type SavedPanels = PanelWidths & { open?: Partial<OpenTools>; timeline?: number }

/** The timeline height to draw: the saved one, within its limits and the room. */
export function timelineHeight(saved: number | undefined, room: number): number {
  const max = Math.max(TIMELINE_MIN_HEIGHT, room - CANVAS_MIN_HEIGHT)
  return Math.round(clamp(saved ?? TIMELINE_DEFAULT_HEIGHT, TIMELINE_MIN_HEIGHT, max))
}

/** The open tools, with the defaults for a side never changed. */
export function openTools(saved: SavedPanels): OpenTools {
  return { ...DEFAULT_TOOLS, ...saved.open }
}

/**
 * Keeps the valid entries of untrusted saved panels: widths as
 * `sanitizePanelWidths`, and per side a known tool id or null (collapsed).
 */
export function sanitizePanels(value: unknown): SavedPanels {
  const out: SavedPanels = sanitizePanelWidths(value)
  const timeline = (value as Record<string, unknown> | null | undefined)?.['timeline']
  if (typeof timeline === 'number' && Number.isFinite(timeline))
    out.timeline = Math.round(clamp(timeline, TIMELINE_MIN_HEIGHT, TIMELINE_MAX_HEIGHT))
  const open = (value as Record<string, unknown> | null | undefined)?.['open']
  if (!open || typeof open !== 'object' || Array.isArray(open)) return out
  const tools: Partial<OpenTools> = {}
  for (const side of SIDES) {
    const tool = (open as Record<string, unknown>)[side]
    if (tool === null || (PANEL_TOOLS[side] as readonly unknown[]).includes(tool))
      (tools as Record<PanelSide, unknown>)[side] = tool
  }
  if (Object.keys(tools).length) out.open = tools
  return out
}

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
 * The widths to draw for the room between the stripes. Saved widths win while
 * they fit; on a window too narrow for both, the panel with more room above its
 * minimum gives way first. A collapsed side is 0 wide. The saved widths are not
 * changed, so a wider window (or reopening a side) restores them.
 */
export function panelWidths(
  saved: PanelWidths,
  windowWidth: number,
  collapsed: Partial<Record<PanelSide, boolean>> = {}
): Record<PanelSide, number> {
  const width = (side: PanelSide): number =>
    collapsed[side]
      ? 0
      : clamp(saved[side] ?? PANEL_DEFAULT_WIDTH[side], PANEL_MIN_WIDTH[side], MAX_PANEL_WIDTH)
  const out = { left: width('left'), right: width('right') }
  let over = out.left + out.right + CANVAS_MIN_WIDTH - windowWidth
  const slack = (side: PanelSide): number =>
    collapsed[side] ? 0 : out[side] - PANEL_MIN_WIDTH[side]
  const order: PanelSide[] = slack('right') >= slack('left') ? ['right', 'left'] : ['left', 'right']
  for (const side of order) {
    if (over <= 0) break
    const take = Math.min(over, slack(side))
    out[side] -= take
    over -= take
  }
  return { left: Math.round(out.left), right: Math.round(out.right) }
}
