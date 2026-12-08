import { Container, Graphics, Text, TextStyle } from 'pixi.js'
import { boxesOverlap, type Box } from '@core/geometry'
import type { Camera } from './camera'

/**
 * Sub-blueprint outlines (docs/spec/11-sub-blueprints.md § Canvas and UI): a
 * dashed box around each instance, labelled with its source's title, orange
 * when out of date and red when the source is missing.
 */

export type InstanceState = 'current' | 'stale' | 'missing'

export interface InstanceOutline {
  id: string
  title: string
  /** The source is a variant: the label gets a badge. */
  variant: boolean
  state: InstanceState
  box: Box
}

const COLORS: Record<InstanceState, number> = {
  current: 0x7fb2ff,
  stale: 0xffa040,
  missing: 0xff5a5a
}
const DASH_PX = 6
const GAP_PX = 4
const LINE_PX = 1.5
/** Labels only on boxes at least this wide on screen, and at most this many. */
const LABEL_MIN_PX = 48
const MAX_LABELS = 200

export class OutlineLayer {
  /** Dashed boxes, in world units (a child of the world container). */
  readonly world = new Graphics()
  /** Titles, in screen pixels (a child of the stage). */
  readonly screen = new Container()
  private readonly pool: Text[] = []
  private readonly style = new TextStyle({
    fontFamily: 'system-ui, Segoe UI, sans-serif',
    fontSize: 11,
    fill: 0xffffff,
    stroke: { color: 0x000000, width: 3 }
  })

  /** Draws the outlines in view; returns how many were drawn. */
  draw(outlines: readonly InstanceOutline[], camera: Camera, view: Box, width: number): number {
    const g = this.world
    g.clear()
    let labels = 0
    let drawn = 0
    const { scale } = camera
    for (const state of ['current', 'stale', 'missing'] as const) {
      let any = false
      for (const o of outlines) {
        if (o.state !== state || !boxesOverlap(o.box, view)) continue
        dashedBox(g, o.box, view, scale)
        any = true
        drawn++
        const px = (o.box.right - o.box.left) * scale
        if (px >= LABEL_MIN_PX && labels < MAX_LABELS)
          this.label(labels++, o, camera, Math.min(px, width))
      }
      if (any) g.stroke({ color: COLORS[state], width: LINE_PX / scale })
    }
    for (let i = labels; i < this.pool.length; i++) this.pool[i]!.visible = false
    return drawn
  }

  private label(at: number, o: InstanceOutline, camera: Camera, maxWidth: number): void {
    const text = this.pool[at] ?? this.create()
    text.text = o.variant ? `${o.title} · variant` : o.title
    text.style.fill = COLORS[o.state]
    text.style.wordWrapWidth = maxWidth
    text.position.set(
      (o.box.left - camera.x) * camera.scale + 2,
      (o.box.top - camera.y) * camera.scale - 2
    )
    text.visible = true
  }

  private create(): Text {
    const text = new Text({ text: '', style: this.style.clone() })
    text.anchor.set(0, 1)
    this.screen.addChild(text)
    this.pool.push(text)
    return text
  }
}

/** A dashed rectangle, its edges clipped to the view so a deep zoom stays cheap. */
function dashedBox(g: Graphics, box: Box, view: Box, scale: number): void {
  const dash = DASH_PX / scale
  const step = (DASH_PX + GAP_PX) / scale
  const horizontal = (y: number): void => {
    if (y < view.top || y > view.bottom) return
    const from = Math.max(box.left, box.left + Math.floor((view.left - box.left) / step) * step)
    const to = Math.min(box.right, view.right)
    for (let x = from; x < to; x += step) g.moveTo(x, y).lineTo(Math.min(x + dash, box.right), y)
  }
  const vertical = (x: number): void => {
    if (x < view.left || x > view.right) return
    const from = Math.max(box.top, box.top + Math.floor((view.top - box.top) / step) * step)
    const to = Math.min(box.bottom, view.bottom)
    for (let y = from; y < to; y += step) g.moveTo(x, y).lineTo(x, Math.min(y + dash, box.bottom))
  }
  horizontal(box.top)
  horizontal(box.bottom)
  vertical(box.left)
  vertical(box.right)
}
