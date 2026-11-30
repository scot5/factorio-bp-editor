import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BlueprintLayout } from '@core/model'
import { TIMELINE_DEFAULT_HEIGHT, timelineHeight, PANEL_KEY_STEP } from '@core/panels'
import { displayName } from '@core/prototypes'
import type { Watch } from '@core/sim'
import { HIT_SERIES, TRAIN_SERIES, type SimFrame } from '../sim/protocol'
import {
  formatCount,
  pointAt,
  rangeOf,
  tickStep,
  valueAt,
  WATCH_COLORS,
  watchText
} from '../sim/view'
import { useAssets } from '../store/assets'
import { useDebug, watchesOf, type SeriesData } from '../store/debug'
import { usePanels } from '../store/panels'
import { RichText } from './RichText'

/**
 * The debugger's timeline strip below the canvas (docs/spec/09-circuit-debugger.md
 * § Watches and the timeline): one row per watch, a step line over the kept
 * history on a shared tick axis, breakpoint hits, train events and edits
 * marked on the axis, and the current tick. Click or drag to move to a tick; hover shows
 * every watch's value at the tick under the pointer.
 */

const GUTTER = 168 // px: row labels
const AXIS = 20 // px: tick labels and markers
const ROW_PAD = 4 // px above and below a line
const LINE = 2 // px
// Theme colours (styles.css): the panel surface, edge, inks and accent.
const SURFACE = '#232220'
const GRID = '#45423d'
const INK = '#e6e1d8'
const MUTED = '#9a958c'
const ACCENT = '#ffa200'
const NO_WATCHES: readonly Watch[] = []
/** Arrow keys on the resize handle. */
const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowUp: PANEL_KEY_STEP,
  ArrowDown: -PANEL_KEY_STEP
}
/** The fewest ticks the axis spans, so a fresh run is not stretched. */
const MIN_SPAN = 60

interface View {
  from: number
  to: number
  width: number
  height: number
}

const xOf = (v: View, tick: number): number => ((tick - v.from) / (v.to - v.from)) * v.width

function drawAxis(
  g: CanvasRenderingContext2D,
  v: View,
  frame: SimFrame,
  hits: SeriesData | undefined,
  trains: SeriesData | undefined
): void {
  const top = v.height - AXIS
  g.font = '10px system-ui, Segoe UI, sans-serif'
  g.textBaseline = 'middle'
  g.textAlign = 'center'
  const step = tickStep(v.to - v.from, v.width / 80)
  for (let t = Math.ceil(v.from / step) * step; t <= v.to; t += step) {
    const x = Math.round(xOf(v, t)) + 0.5
    g.fillStyle = GRID
    g.fillRect(x, 0, 1, top)
    g.fillStyle = MUTED
    g.fillText(t.toLocaleString('en'), Math.min(Math.max(x, 16), v.width - 16), top + AXIS / 2 + 2)
  }
  g.fillStyle = GRID
  g.fillRect(0, top, v.width, 1)
  // Edits: a muted bar on the axis; train events: a light one; breakpoint hits: an accent triangle.
  g.fillStyle = MUTED
  for (const t of frame.edits) if (t >= v.from) g.fillRect(Math.round(xOf(v, t)), top - 6, 2, 6)
  // A bar or triangle at the start of each run of ticks with a count, and a bar along the run.
  if (trains) {
    g.fillStyle = INK
    for (const [a, b] of markedRuns(trains, v.from, frame.head)) {
      const x0 = Math.round(xOf(v, a))
      g.fillRect(x0, top - 4, Math.max(2, Math.round(xOf(v, b + 1)) - x0), 4)
    }
  }
  if (hits) {
    g.fillStyle = ACCENT
    for (const [a, b] of markedRuns(hits, v.from, frame.head)) {
      const x = xOf(v, a)
      g.beginPath()
      g.moveTo(x - 4, top + 1)
      g.lineTo(x + 4, top + 1)
      g.lineTo(x, top + 7)
      g.fill()
      if (b > a) g.fillRect(Math.round(x), top + 1, Math.round(xOf(v, b + 1) - x), 2)
    }
  }
}

/**
 * The runs of ticks, within [from, head], where a count series is above 0.
 * The series holds change points, so a count that stays the same on the
 * next ticks is one run.
 */
function markedRuns(points: SeriesData, from: number, head: number): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < points.ticks.length; i++) {
    if (!points.values[i]) continue
    const start = Math.max(points.ticks[i]!, from)
    const end = Math.min((points.ticks[i + 1] ?? head + 1) - 1, head)
    if (end >= start) out.push([start, end])
  }
  return out
}

/** One watch's step line in its row, with its range at the left edge. */
function drawRow(
  g: CanvasRenderingContext2D,
  v: View,
  points: SeriesData,
  top: number,
  height: number,
  color: string,
  end: number
): void {
  const range = rangeOf(points, v.from, end)
  if (!range) return
  const [min, max] = range
  const span = max - min || 1
  const inner = Math.max(1, height - 2 * ROW_PAD - LINE)
  const yOf = (value: number): number =>
    top + ROW_PAD + LINE / 2 + (max === min ? inner / 2 : (1 - (value - min) / span) * inner)
  g.strokeStyle = color
  g.lineWidth = LINE
  g.lineJoin = 'round'
  g.beginPath()
  let pen = false
  const first = Math.max(0, pointAt(points, v.from))
  for (let i = first; i < points.ticks.length; i++) {
    const t = Math.max(points.ticks[i]!, v.from)
    if (t > end) break
    const value = points.values[i]
    const next = Math.min(points.ticks[i + 1] ?? end, end)
    if (value === null || value === undefined) {
      pen = false
      continue
    }
    const y = yOf(value)
    if (pen) g.lineTo(xOf(v, t), y)
    else g.moveTo(xOf(v, t), y)
    g.lineTo(xOf(v, next), y)
    pen = true
  }
  g.stroke()
  g.fillStyle = MUTED
  g.font = '10px system-ui, Segoe UI, sans-serif'
  g.textAlign = 'left'
  g.textBaseline = 'top'
  g.fillText(formatCount(max), 3, top + 2)
  if (max !== min) {
    g.textBaseline = 'bottom'
    g.fillText(formatCount(min), 3, top + height - 2)
  }
}

function draw(
  canvas: HTMLCanvasElement,
  v: View,
  frame: SimFrame,
  watches: readonly Watch[],
  series: ReadonlyMap<string, SeriesData>,
  hover: number | null
): void {
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.round(v.width * dpr)
  canvas.height = Math.round(v.height * dpr)
  const g = canvas.getContext('2d')
  if (!g) return
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.fillStyle = SURFACE
  g.fillRect(0, 0, v.width, v.height)
  const rows = Math.max(1, watches.length)
  const rowHeight = (v.height - AXIS) / rows
  drawAxis(g, v, frame, series.get(HIT_SERIES), series.get(TRAIN_SERIES))
  watches.forEach((w, i) => {
    const top = i * rowHeight
    if (i > 0) {
      g.fillStyle = GRID
      g.fillRect(0, Math.round(top), v.width, 1)
    }
    const points = series.get(w.id)
    if (points) drawRow(g, v, points, top, rowHeight, WATCH_COLORS[w.color] ?? INK, frame.head)
  })
  // The current tick, then the pointer's.
  g.fillStyle = ACCENT
  const now = Math.min(Math.max(Math.round(xOf(v, frame.tick)) - 1, 0), v.width - 2)
  g.fillRect(now, 0, 2, v.height - AXIS)
  if (hover !== null) {
    g.fillStyle = INK
    g.globalAlpha = 0.5
    g.fillRect(Math.round(xOf(v, hover)), 0, 1, v.height - AXIS)
    g.globalAlpha = 1
  }
}

export function Timeline({
  docId,
  layout
}: Readonly<{ docId: string; layout: BlueprintLayout | null }>): React.JSX.Element | null {
  const session = useDebug((s) => s.sessions[docId])
  const watches = useDebug((s) => (session ? watchesOf(s, docId, session.path) : NO_WATCHES))
  const saved = usePanels((s) => s.timeline)
  const db = useAssets((s) => s.db)
  const rootRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [room, setRoom] = useState(800)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hover, setHover] = useState<number | null>(null)
  const dragging = useRef(false)

  // The room the canvas and the strip share, and the plot's size (once the strip shows).
  const shows = session?.frame !== null && session !== undefined
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    const plot = plotRef.current
    if (!parent || !plot) return
    const observer = new ResizeObserver(() => {
      setRoom(parent.clientHeight)
      setSize({ width: plot.clientWidth, height: plot.clientHeight })
    })
    observer.observe(parent)
    observer.observe(plot)
    return () => observer.disconnect()
  }, [shows])

  const frame = session?.frame ?? null
  const view: View | null = frame
    ? {
        from: frame.historyStart,
        to: Math.max(frame.head, frame.historyStart + MIN_SPAN),
        ...size
      }
    : null

  useEffect(() => {
    if (canvasRef.current && view && frame && view.width > 0)
      draw(canvasRef.current, view, frame, watches, session?.series ?? new Map(), hover)
  })

  const tickAt = (clientX: number): number | null => {
    const plot = plotRef.current
    if (!plot || !view) return null
    const x = clientX - plot.getBoundingClientRect().left
    const t = Math.round(view.from + (x / view.width) * (view.to - view.from))
    return Math.min(Math.max(t, view.from), frame?.head ?? t)
  }
  const seek = (clientX: number): void => {
    const t = tickAt(clientX)
    if (t !== null && t !== frame?.tick) useDebug.getState().seek(docId, t)
  }

  if (!session || !frame || !view) return null
  const height = timelineHeight(saved, room)
  const names = (entity: number): string | undefined => {
    const e = layout?.entities.find((x) => x.entity.entity_number === entity)
    return e ? displayName(db, 'entity', e.entity.name) : undefined
  }
  const shown = hover ?? frame.tick
  const trainPoints = session.series.get(TRAIN_SERIES)
  const trainEvents = (trainPoints && valueAt(trainPoints, shown)) || 0
  const rowHeight = (height - AXIS) / Math.max(1, watches.length)

  return (
    <div
      ref={rootRef}
      className="relative flex shrink-0 border-t border-edge bg-panel-2 text-[11px]"
      style={{ height }}
      data-testid="timeline"
      data-from={view.from}
      data-to={view.to}
      data-rows={watches.length}
    >
      <ResizeHandle height={height} room={room} />
      <div
        className="flex shrink-0 flex-col border-r border-edge"
        style={{ width: GUTTER, maxWidth: '40%' }}
      >
        {watches.length === 0 && (
          <p className="m-0 p-2 text-ink-muted">Watch signals to plot them here.</p>
        )}
        {watches.map((w) => {
          const points = session.series.get(w.id)
          const value = points ? valueAt(points, shown) : undefined
          return (
            <div
              key={w.id}
              className="flex min-h-0 items-center gap-1.5 overflow-hidden px-2"
              style={{ height: rowHeight }}
              data-testid="timeline-row"
            >
              <span
                className="size-2.5 shrink-0 rounded-sm"
                style={{ background: WATCH_COLORS[w.color] }}
                aria-hidden
              />
              <RichText text={watchText(w, names)} className="min-w-0 flex-1 truncate" />
              <span className="tabular-nums text-ink" data-testid="timeline-value">
                {value === null || value === undefined ? '–' : formatCount(value)}
              </span>
            </div>
          )
        })}
      </div>
      <div
        ref={plotRef}
        className="relative min-w-0 flex-1 cursor-crosshair"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          seek(e.clientX)
        }}
        onPointerMove={(e) => {
          setHover(tickAt(e.clientX))
          if (dragging.current) seek(e.clientX)
        }}
        onPointerUp={() => {
          dragging.current = false
        }}
        onPointerLeave={() => setHover(null)}
        data-testid="timeline-plot"
      >
        <canvas ref={canvasRef} className="absolute inset-0 size-full" />
        <span className="pointer-events-none absolute top-1 right-2 font-mono text-ink-muted tabular-nums">
          tick {shown.toLocaleString('en')}
          {trainEvents > 0 && ` · ${trainEvents} train ${trainEvents === 1 ? 'event' : 'events'}`}
        </span>
      </div>
    </div>
  )
}

/** The strip's top edge: drag or arrow keys to resize, double-click for the default. */
function ResizeHandle({
  height,
  room
}: Readonly<{ height: number; room: number }>): React.JSX.Element {
  const start = useRef<{ y: number; height: number } | null>(null)
  const panels = usePanels.getState()
  const resize = (h: number): void => panels.resizeTimeline(timelineHeight(h, room))
  return (
    // A button, as PanelResizer: natively focusable; the label carries the height.
    <button
      type="button"
      aria-label={`Resize the timeline (${height} px)`}
      title="Drag or use the arrow keys to resize · double-click to reset"
      className="absolute inset-x-0 -top-0.5 z-10 h-1.5 cursor-row-resize touch-none p-0 hover:bg-accent/40 focus-visible:bg-accent/60 focus-visible:outline-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { y: e.clientY, height }
      }}
      onPointerMove={(e) => {
        if (start.current) resize(start.current.height + start.current.y - e.clientY)
      }}
      onPointerUp={() => {
        if (!start.current) return
        start.current = null
        panels.commit()
      }}
      onDoubleClick={() => {
        resize(TIMELINE_DEFAULT_HEIGHT)
        panels.commit()
      }}
      onKeyDown={(e) => {
        const step = KEY_STEPS[e.key]
        if (!step) return
        e.preventDefault()
        resize(height + step)
        panels.commit()
      }}
      data-testid="timeline-resizer"
    />
  )
}
