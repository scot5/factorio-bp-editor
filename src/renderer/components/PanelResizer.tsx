import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import clsx from 'clsx'
import { PANEL_KEY_STEP, PANEL_KEY_STEP_LARGE, clampPanelWidth, type PanelSide } from '@core/panels'
import { usePanels } from '../store/panels'

interface Props {
  side: PanelSide
  /** The panel's drawn width. */
  width: number
  /** The other panel's drawn width; the canvas keeps its minimum between them. */
  otherWidth: number
  windowWidth: number
}

/**
 * The drag handle on a side panel's inner edge (docs/spec/04-visualization.md
 * § Side panel widths). Drag to resize, arrow keys step it (Shift for large
 * steps), double-click resets the default. The parent must be `relative`.
 */
export function PanelResizer({
  side,
  width,
  otherWidth,
  windowWidth
}: Readonly<Props>): React.JSX.Element {
  const resize = usePanels((s) => s.resize)
  const commit = usePanels((s) => s.commit)
  const reset = usePanels((s) => s.reset)
  const drag = useRef<{ x: number; width: number } | null>(null)
  // Moving right widens the left panel and narrows the right one.
  const sign = side === 'left' ? 1 : -1
  const set = (next: number): void =>
    resize(side, clampPanelWidth(side, next, windowWidth, otherWidth))

  const end = (): void => {
    if (!drag.current) return
    drag.current = null
    document.body.style.cursor = ''
    commit()
  }

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.button !== 0) return
    e.preventDefault() // no text selection while dragging
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, width }
    document.body.style.cursor = 'col-resize'
  }

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>): void => {
    if (drag.current) set(drag.current.width + sign * (e.clientX - drag.current.x))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const step = e.shiftKey ? PANEL_KEY_STEP_LARGE : PANEL_KEY_STEP
    set(width + (e.key === 'ArrowRight' ? 1 : -1) * sign * step)
    commit()
  }

  // A button rather than a focusable `role="separator"` div: natively interactive and
  // focusable. Without aria-valuenow, the label carries the current width.
  return (
    <button
      type="button"
      aria-label={`Resize the ${side} panel (${width} px)`}
      title="Drag or use the arrow keys to resize · double-click to reset"
      data-testid={`panel-resizer-${side}`}
      data-width={width}
      className={clsx(
        // Inside the panel's edge: overlapping the canvas would steal box-selects started there.
        'absolute inset-y-0 z-20 w-1 cursor-col-resize touch-none p-0 outline-none',
        'hover:bg-accent/40 focus-visible:bg-accent/60 active:bg-accent/60',
        side === 'left' ? 'right-0' : 'left-0'
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
      onDoubleClick={() => reset(side)}
    />
  )
}
