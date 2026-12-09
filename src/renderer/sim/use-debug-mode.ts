import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { boxesOverlap, type Box } from '@core/geometry'
import type { Blueprint, BlueprintLayout } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type { SignalId } from '@core/sim'
import type { CanvasHover, SimSource, WireHover } from '../canvas/BlueprintCanvas'
import type { SimView } from '../canvas/sim-overlay'
import { useAssets } from '../store/assets'
import { useDebug, type CanvasOverlays } from '../store/debug'
import { useDocuments, type OpenDocument } from '../store/documents'
import { usePanels } from '../store/panels'
import type { SimFrame } from './protocol'
import { simView } from './view'

/**
 * Debug mode's wiring into the app (docs/spec/09-circuit-debugger.md § Debug
 * session, § Controls, § Live edits): starting and stopping, hot reload on
 * edits, following the blueprint to a new book path, restarting on a game data
 * change, the canvas view and what frames carry, and the shortcuts.
 */

const ICON_KIND: Readonly<Record<string, string>> = { virtual: 'virtual-signal' }

/** Waits this long after the camera stops before changing what frames carry. */
const VIEW_DELAY_MS = 120

export interface DebugMode {
  active: boolean
  /** The document's id while it is in debug mode. */
  debugDoc: string | undefined
  sim: SimSource | null
  start(): void
  /** The toolbar's Debug button: starts or stops. */
  toggle(): void
  /** A click on the Debug stripe button: enters debug mode when opening it; false when it did nothing. */
  openWindow(open: boolean): boolean
  onView(box: Box): void
  /** Hovering a circuit wire shows its network (09 § Probe); undefined outside debug mode. */
  onWireHover: ((hover: WireHover | null) => void) | undefined
  /** The hovered circuit wire, in debug mode. */
  wireHover: WireHover | null
}

export function useDebugMode(
  doc: OpenDocument | undefined,
  blueprint: Blueprint | null,
  layout: BlueprintLayout | null,
  db: PrototypeDb | null,
  selection: readonly number[],
  hovered: CanvasHover | null
): DebugMode {
  const hover = hovered?.entity.entity.entity_number ?? null
  const docId = doc?.id ?? null
  const active = useDebug((s) => (docId ? s.sessions[docId] !== undefined : false))
  const openIds = useDocuments((s) => s.documents.map((d) => d.id).join(' '))

  const start = useCallback(() => {
    if (!doc || !blueprint) return
    useDebug.getState().start(doc.id, doc.activePath, blueprint, db)
    usePanels.getState().show('right', 'debug')
  }, [doc, blueprint, db])
  const toggle = useCallback(() => {
    if (active && docId) useDebug.getState().stop(docId)
    else start()
  }, [active, docId, start])
  const openWindow = useCallback(
    (open: boolean) => {
      if (open || active || !blueprint) return false
      start()
      return true
    },
    [active, blueprint, start]
  )

  // Hot reload, or the session follows its blueprint (moved in the book), or ends.
  const path = doc?.activePath
  useEffect(() => {
    if (!docId) return
    const store = useDebug.getState()
    const s = store.sessions[docId]
    if (!s || !path) return
    const samePath = s.path.join('/') === path.join('/')
    if (!blueprint) store.stop(docId)
    else if (samePath) store.edit(docId, blueprint)
    else if (blueprint === s.blueprint) store.move(docId, path)
    else store.stop(docId)
  }, [docId, path, blueprint, active])

  // The worker compiles with the DB it had at the start: restart on a change.
  useEffect(() => {
    const store = useDebug.getState()
    for (const s of Object.values(store.sessions))
      if (s.db !== db) store.start(s.docId, s.path, s.blueprint, db)
  }, [db])

  // What frames carry besides the view: the selection (also the probe when one entity) and the hover.
  const numbers = useMemo(
    () =>
      selection.flatMap((i) => {
        const e = layout?.entities[i]
        return e ? [e.entity.entity_number] : []
      }),
    [selection, layout]
  )
  useEffect(() => {
    if (!docId || !active) return
    const store = useDebug.getState()
    store.setSelected(docId, numbers)
    if (numbers.length === 1) store.setProbe(docId, numbers[0]!)
  }, [docId, active, numbers])
  useEffect(() => {
    if (docId && active) useDebug.getState().setHover(docId, hover)
  }, [docId, active, hover])

  // The entities in view, after the camera settles.
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const viewBox = useRef<Box | null>(null)
  const sendView = useCallback(() => {
    const box = viewBox.current
    if (!docId || !box || !layout) return
    const numbersInView = layout.entities.flatMap((e) =>
      boxesOverlap(e.box, box) ? [e.entity.entity_number] : []
    )
    useDebug.getState().setView(docId, numbersInView)
  }, [docId, layout])
  const onView = useCallback(
    (box: Box) => {
      viewBox.current = box
      if (!active) return
      if (viewTimer.current) clearTimeout(viewTimer.current)
      viewTimer.current = setTimeout(sendView, VIEW_DELAY_MS)
    },
    [active, sendView]
  )
  useEffect(() => {
    if (active) sendView()
  }, [active, sendView])

  // The canvas view, rebuilt only when the frame, compile or toggles change.
  const icon = useAssets((s) => s.icon)
  const sim = useMemo<SimSource | null>(() => {
    if (!docId || !active) return null
    const signalIcon = (signal: SignalId): string | null =>
      db ? icon(ICON_KIND[signal.type] ?? signal.type, signal.name) : null
    let cache: {
      frame: SimFrame
      wireNets?: number[]
      overlays: CanvasOverlays
      view: SimView
    } | null = null
    return {
      subscribe: (listener) => useDebug.subscribe(listener),
      view: () => {
        const state = useDebug.getState()
        const s = state.sessions[docId]
        if (!s?.frame) return null
        const wireNets = s.compiled?.wireNets
        if (
          cache?.frame === s.frame &&
          cache.wireNets === wireNets &&
          cache.overlays === state.overlays
        )
          return cache.view
        const view = simView(s.frame, wireNets, state.overlays, signalIcon)
        cache = {
          frame: s.frame,
          ...(wireNets ? { wireNets } : {}),
          overlays: state.overlays,
          view
        }
        return view
      }
    }
  }, [docId, active, db, icon])

  // Closing a document ends its session.
  useEffect(() => {
    const open = new Set(openIds.split(' '))
    const store = useDebug.getState()
    for (const id of Object.keys(store.sessions)) if (!open.has(id)) store.stop(id)
  }, [openIds])

  // Shortcuts (09 § Controls): only in debug mode, except F5, which starts it.
  const startRef = useRef(start)
  useEffect(() => {
    startRef.current = start
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))
        return
      if (!docId || event.altKey || event.metaKey) return
      if (debugKey(event, docId, () => startRef.current())) event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [docId])

  const [wireHover, setWireHover] = useState<WireHover | null>(null)
  const onWireHover = useCallback(
    (hover: WireHover | null) => {
      setWireHover(hover)
      if (docId) useDebug.getState().setHoverWire(docId, hover?.wire ?? null)
    },
    [docId]
  )

  const debugDoc = active && docId ? docId : undefined
  return {
    active,
    debugDoc,
    sim,
    start,
    toggle,
    openWindow,
    onView,
    onWireHover: active ? onWireHover : undefined,
    wireHover: active ? wireHover : null
  }
}

/** F5: starts debug mode, or runs; Ctrl resets, Shift stops. */
function f5(event: KeyboardEvent, docId: string, start: () => void): void {
  const store = useDebug.getState()
  const s = store.sessions[docId]
  if (!s) {
    if (!event.ctrlKey && !event.shiftKey) start()
  } else if (event.ctrlKey) store.reset(docId)
  else if (event.shiftKey) store.stop(docId)
  else if (!s.frame?.running) store.run(docId)
}

/** Handles a debugger key; returns whether it was one. */
function debugKey(event: KeyboardEvent, docId: string, start: () => void): boolean {
  if (event.key === 'F5') {
    f5(event, docId, start)
    return true
  }
  const store = useDebug.getState()
  if (!store.sessions[docId]) return false
  const n = event.shiftKey ? store.stepN : 1
  switch (event.key) {
    case 'F6':
      store.pause(docId)
      return true
    case 'F10':
      store.step(docId, n)
      return true
    case 'F9':
      store.step(docId, -n)
      return true
    default:
      return false
  }
}
