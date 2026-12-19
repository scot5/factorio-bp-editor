import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { boxCells, pasteLine } from '@core/edit'
import { boxesOverlap, type Box, type Position } from '@core/geometry'
import type { BlueprintLayout, EntityLayout } from '@core/model'
import type { WireSegment } from '@core/sprites'
import { fitBox, screenToWorld, visibleBox, zoomAt, type Camera } from './camera'
import { setCanvasCapture } from './capture'
import {
  Scene,
  type DiffOverlay,
  type Ghost,
  type IconSource,
  type PasteGhost,
  type SpriteSource,
  type WireDraft
} from './scene'
import type { SimView } from './sim-overlay'
import type { InstanceOutline } from './outlines'
import { LIBRARY_DRAG_TYPE } from '../library-drag'

/**
 * The circuit debugger's view (09 § Canvas in debug mode). The canvas
 * listens itself, so the frames of a run never re-render the app.
 */
export interface SimSource {
  view(): SimView | null
  subscribe(listener: () => void): () => void
}

/** The place tool (05 § Tools): the ghost for a cursor position, and placing it. */
export interface PlaceTool {
  ghostAt(world: Position): Ghost | null
  /**
   * Places the ghost. Placements in one press share a `stroke` id (one undo
   * step); `first` is the click that starts it, later ones come from dragging.
   */
  place(ghost: Ghost, stroke: number, first: boolean): void
  /** Escape: back to the select tool. */
  cancel(): void
}

/**
 * Paste (05 § Copy and paste): the clipboard in hand for a cursor position,
 * and a click that pastes it. Escape, R and F / G are the app's tool keys.
 */
export interface PasteTool {
  at(world: Position): PasteGhost
  /** Whole tiles between copies when dragging lays a line (`pasteLine`), or null when dragging only pastes once. */
  step: Position | null
  /** Pastes at the ghost. Pastes in one press share a `stroke` id (one undo step). */
  paste(ghost: PasteGhost, stroke?: number, shift?: boolean): void
}

/**
 * The wire tool (05 § Tools): the wire in hand for a cursor position and the
 * entity under it, and a click. Escape is handled by the app's tool keys.
 */
export interface WireTool {
  draft(world: Position, hit: EntityLayout | undefined): WireDraft | null
  click(world: Position, hit: EntityLayout | undefined, shift: boolean): void
}

/**
 * The tile brush (05 § Tiles): the square it covers at a cursor position, and
 * laying (or, with `erase`, removing) tiles on cells. The cells of one press
 * share a `stroke` (one undo step); `first` is the click that starts it.
 */
export interface TileTool {
  brushAt(world: Position): Box
  paint(cells: Position[], erase: boolean, stroke: number, first: boolean): void
}

export interface CanvasHover {
  entity: EntityLayout
  screen: Position
}

/** A circuit wire under the pointer (debug mode): its index in the blueprint's `wires`. */
export interface WireHover {
  wire: number
  screen: Position
}

/** How a click or box changes the selection: replace it, add to it (Shift) or toggle (Ctrl). */
type SelectMode = 'replace' | 'add' | 'toggle'

interface Props {
  layout: BlueprintLayout | null
  selection: readonly number[]
  /** Changes when a different blueprint is shown; the view is re-fitted. */
  viewKey: string
  /** `single`: Alt+click, just the entity hit (a sub-blueprint member, not its whole instance). */
  onSelect(indexes: number[], mode: SelectMode, single?: boolean): void
  /** Dragging the selection: whole-tile offset, a multiple of `moveStep`. */
  onMove(dx: number, dy: number): void
  /** Tiles per move step (2 with rail-grid entities selected). */
  moveStep: number
  onHover(hover: CanvasHover | null): void
  /** With it, hovering a circuit wire off any entity reports the wire (09 § Probe). */
  onWireHover: ((hover: WireHover | null) => void) | undefined
  onCursor(tile: Position | null): void
  onZoom(scale: number): void
  /** Incremented by the toolbar to request "fit to blueprint". */
  fitRequest: number
  /** Entity icons from game data, or null for plain footprints. */
  iconSource: IconSource | null
  /** Entity sprites from game data, or null for footprints and icons only. */
  spriteSource: SpriteSource | null
  /** Wires to draw, with their world end points. */
  wires: readonly WireSegment[]
  /** Wires to highlight (indexes into the blueprint's `wires`). */
  wireHighlight: readonly number[]
  /** Diff overlay, or null when not comparing. */
  diff: DiffOverlay | null
  /** The place tool, or null in select mode. */
  placeTool: PlaceTool | null
  /** The wire tool, or null when no wire is held. */
  wireTool: WireTool | null
  /** Paste, or null when the clipboard is not in hand. */
  pasteTool: PasteTool | null
  /** The tile brush, or null when it is not held. */
  tileTool: TileTool | null
  /** Debug mode's overlays, or null outside debug mode. */
  sim?: SimSource | null
  /** Sub-blueprint outlines (11 § Canvas and UI), and whether they are shown. */
  outlines?: readonly InstanceOutline[]
  showOutlines?: boolean
  /** A library entry dropped on the canvas, with where it was dropped. */
  onDropEntry?(id: string, world: Position): void
  /** The world box in view, after each camera change. */
  onView?(box: Box): void
  /**
   * A variant's excluded entities, drawn faded (10 § Excluded entities); each
   * part's `layout.index` is its base index. A click on one picks it.
   */
  excluded?: readonly Ghost[]
  excludedPick?: readonly number[]
  onPickExcluded?(indexes: number[], mode: SelectMode): void
}

interface MoveDrag {
  start: Position
  startWorld: Position
  offset: Position
}

interface PlaceDrag {
  kind: 'place'
  stroke: number
  /** Footprints placed in this drag: a drag never places over its own entities. */
  placed: Box[]
}

interface PasteDrag {
  kind: 'paste'
  stroke: number
  /** The offset of the press's paste: the line starts there. */
  start: Position
  /** Offsets this press already pasted at. */
  done: Set<string>
}

interface TileDrag {
  kind: 'tiles'
  stroke: number
  erase: boolean
  last: Position
  /** Cells this press already painted. */
  done: Set<string>
}

/** Sampling step along a brush drag, in tiles, so a fast drag leaves no gaps. */
const BRUSH_STEP = 0.5

const NO_OUTLINES: readonly InstanceOutline[] = []
const NO_GHOSTS: readonly Ghost[] = []
const NO_INDEXES: readonly number[] = []

const DRAG_THRESHOLD = 4 // px before a press becomes a drag
const PAN_STEP = 0.15 // fraction of the view per arrow key press

/**
 * Canvas viewport: left-drag box select (Shift adds, Ctrl toggles), click
 * select, dragging a selected entity moves the selection, middle/right-drag or
 * Space+drag pan, wheel zoom at cursor, arrow keys pan, F fits (when nothing is
 * selected; F mirrors a selection). See docs/spec/04-visualization.md
 * § Interaction and 05 § Tools.
 */
export function BlueprintCanvas(props: Props): React.JSX.Element {
  const {
    layout,
    selection,
    viewKey,
    fitRequest,
    iconSource,
    spriteSource,
    wires,
    wireHighlight,
    diff,
    placeTool,
    wireTool,
    pasteTool,
    tileTool,
    sim = null,
    outlines = NO_OUTLINES,
    showOutlines = true,
    excluded = NO_GHOSTS,
    excludedPick = NO_INDEXES
  } = props
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<Scene | null>(null)
  const cameraRef = useRef<Camera>({ x: 0, y: 0, scale: 32 })
  const propsRef = useRef(props)
  const clearHover = (): void => {
    propsRef.current.onHover(null)
    propsRef.current.onWireHover?.(null)
  }
  useLayoutEffect(() => {
    propsRef.current = props
  })
  const [ready, setReady] = useState(false)

  const setCamera = useCallback((camera: Camera) => {
    cameraRef.current = camera
    const scene = sceneRef.current
    scene?.setCamera(camera)
    propsRef.current.onZoom(camera.scale)
    if (scene) propsRef.current.onView?.(visibleBox(camera, scene.width, scene.height))
  }, [])

  const fit = useCallback(() => {
    const scene = sceneRef.current
    if (!scene) return
    setCamera(fitBox(propsRef.current.layout?.bounds ?? null, scene.width, scene.height))
  }, [setCamera])

  // Create / destroy the Pixi scene.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const scene = new Scene()
    sceneRef.current = scene
    void scene.init(host).then(() => {
      if (sceneRef.current === scene) setReady(true)
    })
    setCanvasCapture(() => scene.snapshot())
    return () => {
      setCanvasCapture(null)
      sceneRef.current = null
      scene.destroy()
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    sceneRef.current?.setLayout(layout)
  }, [ready, layout])

  // Re-fit when a different blueprint is shown or the toolbar asks for it.
  useEffect(() => {
    if (ready) fit()
  }, [ready, viewKey, fitRequest, fit])

  useEffect(() => {
    if (ready) sceneRef.current?.setSelection(selection)
  }, [ready, selection])

  useEffect(() => {
    if (ready) sceneRef.current?.setExcluded(excluded, excludedPick)
  }, [ready, excluded, excludedPick])

  useEffect(() => {
    if (ready) sceneRef.current?.setIconSource(iconSource)
  }, [ready, iconSource])

  useEffect(() => {
    if (ready) sceneRef.current?.setSpriteSource(spriteSource)
  }, [ready, spriteSource])

  useEffect(() => {
    if (ready) sceneRef.current?.setWires(wires)
  }, [ready, wires])

  useEffect(() => {
    if (ready) sceneRef.current?.setWireHighlight(wireHighlight)
  }, [ready, wireHighlight])

  useEffect(() => {
    if (ready) sceneRef.current?.setDiff(diff)
  }, [ready, diff])

  useEffect(() => {
    if (ready) sceneRef.current?.setOutlines(outlines, showOutlines)
  }, [ready, outlines, showOutlines])

  useEffect(() => {
    const scene = sceneRef.current
    if (!ready || !scene) return
    let last = sim?.view() ?? null
    scene.setSimView(last)
    if (!sim) return
    const unsubscribe = sim.subscribe(() => {
      const next = sim.view()
      if (next === last) return
      last = next
      scene.setSimView(next)
    })
    return () => {
      unsubscribe()
      scene.setSimView(null)
    }
  }, [ready, sim])

  // The ghost follows the cursor; it is rebuilt when the tool, its direction or the blueprint change.
  const cursorWorld = useRef<Position | null>(null)
  useEffect(() => {
    if (!ready) return
    const world = cursorWorld.current
    sceneRef.current?.setGhost(placeTool && world ? placeTool.ghostAt(world) : null)
  }, [ready, placeTool])

  // The clipboard in hand follows the cursor; rebuilt when it turns or the blueprint changes.
  useEffect(() => {
    if (!ready) return
    const world = cursorWorld.current
    sceneRef.current?.setPaste(pasteTool && world ? pasteTool.at(world) : null)
  }, [ready, pasteTool])

  // The tile brush follows the cursor; redrawn when it is taken, dropped or resized.
  useEffect(() => {
    if (!ready) return
    const world = cursorWorld.current
    sceneRef.current?.setTileBrush(tileTool && world ? tileTool.brushAt(world) : null)
  }, [ready, tileTool])

  // Holding the wire tool shows wires at every zoom.
  useEffect(() => {
    if (ready) sceneRef.current?.setWireTool(wireTool !== null)
  }, [ready, wireTool])

  // The wire in hand follows the cursor; rebuilt when the tool, its first end or the blueprint change.
  useEffect(() => {
    const scene = sceneRef.current
    if (!ready || !scene) return
    const world = cursorWorld.current
    const draft = wireTool && world ? wireTool.draft(world, scene.hitTest(world)) : null
    scene.setWireDraft(draft)
    if (wireTool && world) scene.setHover(draft?.target ?? null)
  }, [ready, wireTool])

  // ---------------------------------------------------------------------------
  // Pointer input

  const drag = useRef<
    | {
        kind: 'pending' | 'box'
        start: Position
        startWorld: Position
        mode: SelectMode
      }
    | { kind: 'pan'; last: Position }
    | (MoveDrag & { kind: 'pending-move' })
    | (MoveDrag & { kind: 'move' })
    | PlaceDrag
    | PasteDrag
    | TileDrag
    | null
  >(null)
  const spaceDown = useRef(false)

  const local = (event: { clientX: number; clientY: number }): Position => {
    const rect = hostRef.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const onPointerDown = (event: React.PointerEvent): void => {
    hostRef.current?.focus()
    const p = local(event)
    event.currentTarget.setPointerCapture(event.pointerId)
    if (event.button === 1 || event.button === 2 || (event.button === 0 && spaceDown.current)) {
      drag.current = { kind: 'pan', last: p }
      return
    }
    if (event.button !== 0) return
    const wireTool = propsRef.current.wireTool
    if (wireTool) {
      const world = screenToWorld(cameraRef.current, p.x, p.y)
      wireTool.click(world, sceneRef.current?.hitTest(world), event.shiftKey)
      return
    }
    const paste = propsRef.current.pasteTool
    if (paste) {
      const ghost = paste.at(screenToWorld(cameraRef.current, p.x, p.y))
      const stroke = Date.now()
      paste.paste(ghost, stroke, event.shiftKey)
      const { x, y } = ghost.offset
      if (paste.step) drag.current = { kind: 'paste', stroke, start: { x, y }, done: new Set() }
      return
    }
    const tiles = propsRef.current.tileTool
    if (tiles) {
      drag.current = pressTileTool(
        sceneRef.current,
        tiles,
        screenToWorld(cameraRef.current, p.x, p.y),
        event.shiftKey,
        Date.now()
      )
      return
    }
    const tool = propsRef.current.placeTool
    if (tool) {
      const ghost = tool.ghostAt(screenToWorld(cameraRef.current, p.x, p.y))
      const stroke = Date.now()
      drag.current = { kind: 'place', stroke, placed: ghost ? [ghost.layout.box] : [] }
      if (ghost) tool.place(ghost, stroke, true)
      return
    }
    const mode = selectMode(event)
    const startWorld = screenToWorld(cameraRef.current, p.x, p.y)
    const hit = sceneRef.current?.hitTest(startWorld)
    if (mode === 'replace' && hit && propsRef.current.selection.includes(hit.index)) {
      drag.current = { kind: 'pending-move', start: p, startWorld, offset: { x: 0, y: 0 } }
      return
    }
    drag.current = {
      kind: 'pending',
      start: p,
      startWorld: screenToWorld(cameraRef.current, p.x, p.y),
      mode
    }
  }

  /** The ghost follows the cursor; while the button is down, dragging lays a line. */
  const movePlaceTool = (
    scene: Scene,
    tool: PlaceTool,
    world: Position,
    d: PlaceDrag | null
  ): void => {
    const ghost = tool.ghostAt(world)
    scene.setGhost(ghost)
    scene.setHover(null)
    clearHover()
    if (!d || ghost?.overlap !== 'none') return
    // Skip spots that would overlap, including this drag's own entities (as the game does).
    const box = ghost.layout.box
    if (d.placed.some((b) => boxesOverlap(b, box))) return
    d.placed.push(box)
    tool.place(ghost, d.stroke, false)
  }

  /** The wire in hand follows the cursor and snaps to the hovered connector. */
  const moveWireTool = (scene: Scene, tool: WireTool, world: Position, p: Position): void => {
    const hit = scene.hitTest(world)
    const draft = tool.draft(world, hit)
    scene.setWireDraft(draft)
    scene.setHover(draft?.target ?? null)
    propsRef.current.onHover(hit ? { entity: hit, screen: p } : null)
  }

  /** The brush follows the cursor; while the button is down, it paints every cell it passes. */
  const moveTileTool = (
    scene: Scene,
    tool: TileTool,
    world: Position,
    shift: boolean,
    d: TileDrag | null
  ): void => {
    scene.setTileBrush(tool.brushAt(world), d?.erase ?? shift)
    scene.setHover(null)
    clearHover()
    if (!d) return
    const steps = Math.ceil(Math.hypot(world.x - d.last.x, world.y - d.last.y) / BRUSH_STEP)
    const boxes: Box[] = []
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      boxes.push(
        tool.brushAt({
          x: d.last.x + (world.x - d.last.x) * t,
          y: d.last.y + (world.y - d.last.y) * t
        })
      )
    }
    d.last = world
    const cells = newCells(d, boxes)
    if (cells.length) tool.paint(cells, d.erase, d.stroke, false)
  }

  /** The wire, paste, tile or place tool follows the cursor; returns whether one is held. */
  const moveTool = (
    scene: Scene,
    world: Position,
    p: Position,
    shift: boolean,
    d: PlaceDrag | PasteDrag | TileDrag | null
  ): boolean => {
    const { wireTool, placeTool, pasteTool, tileTool } = propsRef.current
    if (wireTool) moveWireTool(scene, wireTool, world, p)
    else if (pasteTool) movePasteTool(scene, pasteTool, world, d?.kind === 'paste' ? d : null)
    else if (tileTool) moveTileTool(scene, tileTool, world, shift, d?.kind === 'tiles' ? d : null)
    else if (placeTool) movePlaceTool(scene, placeTool, world, d?.kind === 'place' ? d : null)
    return wireTool !== null || placeTool !== null || pasteTool !== null || tileTool !== null
  }

  /** The clipboard follows the cursor; while the button is down, dragging lays copies along a line. */
  const movePasteTool = (
    scene: Scene,
    tool: PasteTool,
    world: Position,
    d: PasteDrag | null
  ): void => {
    const ghost = tool.at(world)
    scene.setPaste(ghost)
    scene.setHover(null)
    clearHover()
    if (!d || !tool.step) return
    for (const offset of pasteLine(d.start, ghost.offset, tool.step)) {
      const key = `${offset.x},${offset.y}`
      if (d.done.has(key)) continue
      d.done.add(key)
      tool.paste({ ...ghost, offset }, d.stroke)
    }
  }

  const onPointerMove = (event: React.PointerEvent): void => {
    const scene = sceneRef.current
    if (!scene) return
    const p = local(event)
    const world = screenToWorld(cameraRef.current, p.x, p.y)
    propsRef.current.onCursor({ x: Math.floor(world.x), y: Math.floor(world.y) })
    cursorWorld.current = world

    const d = drag.current
    const toolDrag = d?.kind === 'place' || d?.kind === 'paste' || d?.kind === 'tiles' ? d : null
    if (d?.kind !== 'pan' && moveTool(scene, world, p, event.shiftKey, toolDrag)) return
    if (d?.kind === 'place' || d?.kind === 'paste' || d?.kind === 'tiles') return // the tool was dropped mid-drag
    if (d?.kind === 'pan') {
      const c = cameraRef.current
      setCamera({ ...c, x: c.x - (p.x - d.last.x) / c.scale, y: c.y - (p.y - d.last.y) / c.scale })
      d.last = p
      return
    }
    if (d?.kind === 'pending-move' || d?.kind === 'move') {
      if (
        d.kind === 'pending-move' &&
        Math.hypot(p.x - d.start.x, p.y - d.start.y) <= DRAG_THRESHOLD
      )
        return
      d.kind = 'move'
      const step = propsRef.current.moveStep
      const snap = (v: number): number => Math.round(v / step) * step + 0
      d.offset = { x: snap(world.x - d.startWorld.x), y: snap(world.y - d.startWorld.y) }
      scene.setMoveOffset(d.offset)
      scene.setHover(null)
      clearHover()
      return
    }
    if (d && (d.kind === 'box' || Math.hypot(p.x - d.start.x, p.y - d.start.y) > DRAG_THRESHOLD)) {
      d.kind = 'box'
      scene.setBoxSelect(boxOf(d.startWorld, world))
      scene.setHover(null)
      clearHover()
      return
    }
    hoverAt(scene, world, p)
  }

  /** The entity under the pointer, else (in debug mode) the circuit wire. */
  const hoverAt = (scene: Scene, world: Position, p: Position): void => {
    const hit = scene.hitTest(world)
    scene.setHover(hit?.index ?? null)
    propsRef.current.onHover(hit ? { entity: hit, screen: p } : null)
    const onWire = propsRef.current.onWireHover
    if (!onWire) return
    const wire = hit ? undefined : scene.hitWire(world)
    onWire(wire ? { wire: wire.wire.index, screen: p } : null)
  }

  // A wire hover handler that goes away (debug mode ends, a preview starts) clears its hover.
  const { onWireHover } = props
  useEffect(() => () => onWireHover?.(null), [onWireHover])

  const onPointerUp = (event: React.PointerEvent): void => {
    const scene = sceneRef.current
    const d = drag.current
    drag.current = null
    if (!scene || !d || d.kind === 'pan' || d.kind === 'place' || d.kind === 'paste') return
    if (d.kind === 'tiles') {
      releaseTileTool(
        scene,
        propsRef.current.tileTool,
        cursorWorld.current ?? d.last,
        event.shiftKey
      )
      return
    }
    const p = local(event)
    const world = screenToWorld(cameraRef.current, p.x, p.y)
    if (d.kind === 'move') {
      scene.setMoveOffset(null)
      if (d.offset.x !== 0 || d.offset.y !== 0) propsRef.current.onMove(d.offset.x, d.offset.y)
      return
    }
    if (d.kind === 'pending-move') {
      // A click on a selected entity selects just that one.
      const hit = scene.hitTest(world)
      propsRef.current.onSelect(hit ? [hit.index] : [], 'replace', event.altKey)
      return
    }
    if (d.kind === 'box') {
      scene.setBoxSelect(null)
      const hits = scene.queryBox(boxOf(d.startWorld, world)).map((e) => e.index)
      propsRef.current.onSelect(hits, d.mode)
    } else clickAt(scene, world, d.mode, event.altKey)
  }

  /** A click: selects the entity hit, else picks an excluded one under it (10 § Excluded entities). */
  const clickAt = (scene: Scene, world: Position, mode: SelectMode, alt: boolean): void => {
    const hit = scene.hitTest(world)
    const excludedHit = hit ? undefined : scene.hitExcluded(world)
    const pick = propsRef.current.onPickExcluded
    if (excludedHit !== undefined && pick) pick([excludedHit], mode)
    else propsRef.current.onSelect(hit ? [hit.index] : [], hit ? mode : 'replace', alt)
  }

  const onPointerLeave = (): void => {
    cursorWorld.current = null
    sceneRef.current?.setGhost(null)
    sceneRef.current?.setPaste(null)
    sceneRef.current?.setWireDraft(null)
    sceneRef.current?.setTileBrush(null)
    sceneRef.current?.setHover(null)
    clearHover()
    propsRef.current.onCursor(null)
  }

  // Wheel needs a non-passive listener to prevent page zoom/scroll.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = host.getBoundingClientRect()
      const factor = Math.pow(1.0015, -event.deltaY)
      setCamera(
        zoomAt(cameraRef.current, factor, event.clientX - rect.left, event.clientY - rect.top)
      )
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [setCamera])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const scene = sceneRef.current
    if (!scene) return
    const c = cameraRef.current
    const dx = (scene.width / c.scale) * PAN_STEP
    const dy = (scene.height / c.scale) * PAN_STEP
    switch (event.key) {
      case ' ':
        spaceDown.current = true
        break
      case 'ArrowLeft':
        setCamera({ ...c, x: c.x - dx })
        break
      case 'ArrowRight':
        setCamera({ ...c, x: c.x + dx })
        break
      case 'ArrowUp':
        setCamera({ ...c, y: c.y - dy })
        break
      case 'ArrowDown':
        setCamera({ ...c, y: c.y + dy })
        break
      case 'f':
      case 'F':
        // Mirrors the selection or the clipboard in hand (App).
        if (propsRef.current.selection.length > 0 || propsRef.current.pasteTool) return
        fit()
        break
      case 'Escape':
        // The app's tool keys drop the wire's end, then the tool, and the clipboard.
        if (propsRef.current.wireTool || propsRef.current.pasteTool || propsRef.current.tileTool)
          return
        if (propsRef.current.placeTool) {
          drag.current = null
          propsRef.current.placeTool.cancel()
        } else if (drag.current?.kind === 'move' || drag.current?.kind === 'pending-move') {
          drag.current = null
          scene.setMoveOffset(null)
        } else {
          propsRef.current.onSelect([], 'replace')
        }
        break
      default:
        return
    }
    event.preventDefault()
  }

  const onDragOver = (event: React.DragEvent): void => {
    if (propsRef.current.onDropEntry && event.dataTransfer.types.includes(LIBRARY_DRAG_TYPE))
      event.preventDefault()
  }
  const onDrop = (event: React.DragEvent): void => {
    const drop = propsRef.current.onDropEntry
    const raw = event.dataTransfer.getData(LIBRARY_DRAG_TYPE)
    if (!drop || !raw) return
    event.preventDefault()
    const item = JSON.parse(raw) as { kind?: unknown; id?: unknown }
    if (item.kind !== 'entry' || typeof item.id !== 'string') return
    const rect = event.currentTarget.getBoundingClientRect()
    const world = screenToWorld(
      cameraRef.current,
      event.clientX - rect.left,
      event.clientY - rect.top
    )
    drop(item.id, world)
  }

  return (
    <div
      ref={hostRef}
      data-testid="blueprint-canvas"
      className="absolute inset-0 overflow-hidden outline-none"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        if (e.key === ' ') spaceDown.current = false
      }}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={onDragOver}
      onDrop={onDrop}
    />
  )
}

/** Shift adds to the selection, Ctrl (Cmd) toggles, a plain click replaces it. */
function selectMode(event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): SelectMode {
  if (event.shiftKey) return 'add'
  if (event.ctrlKey || event.metaKey) return 'toggle'
  return 'replace'
}

/** A press with the tile brush paints its square and starts a stroke. */
function pressTileTool(
  scene: Scene | null,
  tool: TileTool,
  world: Position,
  erase: boolean,
  stroke: number
): TileDrag {
  const d: TileDrag = { kind: 'tiles', stroke, erase, last: world, done: new Set() }
  scene?.setTileBrush(tool.brushAt(world), erase)
  tool.paint(newCells(d, [tool.brushAt(world)]), erase, d.stroke, true)
  return d
}

/** On release, the brush takes the colour for the Shift key now held. */
function releaseTileTool(scene: Scene, tool: TileTool | null, at: Position, shift: boolean): void {
  if (tool) scene.setTileBrush(tool.brushAt(at), shift)
}

/** The cells of `boxes` that the drag has not painted yet; marks them painted. */
function newCells(d: TileDrag, boxes: readonly Box[]): Position[] {
  const cells: Position[] = []
  for (const box of boxes)
    for (const cell of boxCells(box)) {
      const key = `${cell.x},${cell.y}`
      if (d.done.has(key)) continue
      d.done.add(key)
      cells.push(cell)
    }
  return cells
}

function boxOf(a: Position, b: Position): Box {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    right: Math.max(a.x, b.x),
    bottom: Math.max(a.y, b.y)
  }
}
