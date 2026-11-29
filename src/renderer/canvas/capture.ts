/**
 * The canvas snapshot for the agent's `render_snapshot` tool
 * (docs/spec/07-agent-acp.md): BlueprintCanvas registers its scene here, so
 * the tool host can take a PNG without holding Pixi objects.
 */
let capture: (() => string | null) | null = null

export function setCanvasCapture(fn: (() => string | null) | null): void {
  capture = fn
}

/** A PNG data URL of what the canvas shows now, or null without a canvas. */
export function captureCanvas(): string | null {
  return capture?.() ?? null
}
