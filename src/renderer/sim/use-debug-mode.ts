import { useCallback, useEffect, useMemo, useRef } from 'react'
import { boxesOverlap, type Box } from '@core/geometry'
import type { Blueprint, BlueprintLayout } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type { SignalId } from '@core/sim'
import type { SimSource } from '../canvas/BlueprintCanvas'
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
  sim: SimSource | null
  start(): void
  onView(box: Box): void
}

export function useDebugMode(
  doc: OpenDocument | undefined,
  blueprint: Blueprint | null,
  layout: BlueprintLayout | null,
  db: PrototypeDb | null,
  selection: readonly number[],
  hover: number | null
): DebugMode {
  const docId = doc?.id ?? null
  const active = useDebug((s) => (docId ? s.sessions[docId] !== undefined : false))
  const openIds = useDocuments((s) => s.documents.map((d) => d.id).join(' '))

  const start = useCallback(() => {
    if (!doc || !blueprint) return
    useDebug.getState().start(doc.id, doc.activePath, blueprint, db)
    usePanels.getState().show('right', 'debug')
  }, [doc, blueprint, db])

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

  return { active, sim, start, onView }
}

/** Handles a debugger key; returns whether it was one. */
function debugKey(event: KeyboardEvent, docId: string, start: () => void): boolean {
  const store = useDebug.getState()
  const s = store.sessions[docId]
  const n = event.shiftKey ? store.stepN : 1
  switch (event.key) {
    case 'F5':
      if (event.ctrlKey) {
        if (s) store.reset(docId)
      } else if (event.shiftKey) {
        if (s) store.stop(docId)
      } else if (!s) start()
      else if (!s.frame?.running) store.run(docId)
      return true
    case 'F6':
      if (s) store.pause(docId)
      return s !== undefined
    case 'F10':
      if (s) store.step(docId, n)
      return s !== undefined
    case 'F9':
      if (s) store.step(docId, -n)
      return s !== undefined
    default:
      return false
  }
}
