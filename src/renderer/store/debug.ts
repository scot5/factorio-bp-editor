import { create } from 'zustand'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type { NoSource, NotSimulated, Unbound } from '@core/sim'
import { openSimSession, type SimSessionHandle } from '../sim/client'
import type { EntityFrame, NetworkSummary, SimFrame, SimResponse, Speed } from '../sim/protocol'

/**
 * Debug mode (docs/spec/09-circuit-debugger.md § Debug session, § UI): one
 * circuit debugger session per open document, bound to the book path it
 * started on. The worker does the work; this store keeps what the UI shows
 * (the latest frame, what was compiled) and sends the controls.
 */

export const SPEEDS: readonly Speed[] = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 'max']

/** Step N's default (09 § Controls). */
export const DEFAULT_STEP_N = 60

/** The canvas never subscribes to more entities than this; zoomed further out, badges are unreadable anyway. */
export const MAX_VIEW_ENTITIES = 2000

export interface Compiled {
  networks: NetworkSummary[]
  wireNets: number[]
  notSimulated: NotSimulated[]
  unbound: Unbound[]
  noSource: NoSource[]
}

export interface DebugSessionState {
  docId: string
  /** The book path of the blueprint it debugs ([] for a lone blueprint). */
  path: readonly number[]
  /** The blueprint last sent to the worker. */
  blueprint: Blueprint
  db: PrototypeDb | null
  handle: SimSessionHandle
  compiled: Compiled | null
  frame: SimFrame | null
  /** The frame's entities by `entity_number`. */
  entities: ReadonlyMap<number, EntityFrame>
  error: string | null
  /** The entity pinned to the Probe section. */
  probe: number | null
  /** What frames carry: entities in view, hovered and selected (plus the probe). */
  view: readonly number[]
  hover: number | null
  selected: readonly number[]
  subscribed: string
}

export interface CanvasOverlays {
  /** Wires carrying signals bright, empty ones dimmed. */
  wires: boolean
  /** Lamps, enabled marks and output badges. */
  states: boolean
}

interface DebugStore {
  sessions: Readonly<Record<string, DebugSessionState>>
  speed: Speed
  stepN: number
  overlays: CanvasOverlays
  start(docId: string, path: readonly number[], blueprint: Blueprint, db: PrototypeDb | null): void
  stop(docId: string): void
  /** Hot reload after an edit (09 § Live edits). */
  edit(docId: string, blueprint: Blueprint): void
  /** The session follows its blueprint to a new book path (an item moved). */
  move(docId: string, path: readonly number[]): void
  run(docId: string, until?: number): void
  pause(docId: string): void
  /** Forward, or back when negative. */
  step(docId: string, ticks: number): void
  seek(docId: string, tick: number): void
  reset(docId: string): void
  setSpeed(speed: Speed): void
  setStepN(n: number): void
  setOverlay(key: keyof CanvasOverlays, on: boolean): void
  setProbe(docId: string, entity: number | null): void
  setView(docId: string, entities: readonly number[]): void
  setHover(docId: string, entity: number | null): void
  setSelected(docId: string, entities: readonly number[]): void
}

const subscriptionOf = (s: DebugSessionState): number[] => {
  const set = new Set<number>(s.view)
  if (s.hover !== null) set.add(s.hover)
  if (s.probe !== null) set.add(s.probe)
  for (const e of s.selected) set.add(e)
  return [...set].sort((a, b) => a - b)
}

export const useDebug = create<DebugStore>()((set, get) => {
  const update = (
    docId: string,
    change: (s: DebugSessionState) => Partial<DebugSessionState>
  ): void =>
    set((state) => {
      const s = state.sessions[docId]
      if (!s) return state
      return { sessions: { ...state.sessions, [docId]: { ...s, ...change(s) } } }
    })

  /** Sends the subscription when it changed. */
  const resubscribe = (docId: string): void => {
    const s = get().sessions[docId]
    if (!s) return
    const entities = subscriptionOf(s)
    const key = entities.join(',')
    if (key === s.subscribed) return
    update(docId, () => ({ subscribed: key }))
    s.handle.subscribe(entities, [])
  }

  const onMessage = (docId: string, id: string, response: SimResponse): void => {
    // A message from a session that was stopped or replaced meanwhile.
    if (get().sessions[docId]?.handle.id !== id) return
    if (response.kind === 'frame')
      update(docId, () => ({
        frame: response,
        entities: new Map(response.entities.map((e) => [e.entity, e])),
        error: null
      }))
    else if (response.kind === 'compiled') {
      const { networks, wireNets, notSimulated, unbound, noSource } = response
      update(docId, () => ({ compiled: { networks, wireNets, notSimulated, unbound, noSource } }))
    } else update(docId, () => ({ error: response.message }))
  }

  const withHandle = (docId: string, fn: (handle: SimSessionHandle) => void): void => {
    const s = get().sessions[docId]
    if (s) fn(s.handle)
  }

  return {
    sessions: {},
    speed: 1,
    stepN: DEFAULT_STEP_N,
    overlays: { wires: true, states: true },

    start(docId, path, blueprint, db) {
      get().sessions[docId]?.handle.close()
      // Worker messages arrive asynchronously, after `handle` is set.
      const handle: SimSessionHandle = openSimSession(blueprint, db, null, (r) =>
        onMessage(docId, handle.id, r)
      )
      const session: DebugSessionState = {
        docId,
        path,
        blueprint,
        db,
        handle,
        compiled: null,
        frame: null,
        entities: new Map(),
        error: null,
        probe: null,
        view: [],
        hover: null,
        selected: [],
        subscribed: ''
      }
      set((state) => ({ sessions: { ...state.sessions, [docId]: session } }))
    },

    stop(docId) {
      const s = get().sessions[docId]
      if (!s) return
      s.handle.close()
      set((state) => {
        const sessions = { ...state.sessions }
        delete sessions[docId]
        return { sessions }
      })
    },

    edit(docId, blueprint) {
      const s = get().sessions[docId]
      if (!s || s.blueprint === blueprint) return
      update(docId, () => ({ blueprint }))
      s.handle.edit(blueprint)
    },

    move(docId, path) {
      update(docId, () => ({ path }))
    },

    run(docId, until) {
      withHandle(docId, (h) => h.run(get().speed, until))
    },
    pause(docId) {
      withHandle(docId, (h) => h.pause())
    },
    step(docId, ticks) {
      if (ticks !== 0) withHandle(docId, (h) => h.step(ticks))
    },
    seek(docId, tick) {
      withHandle(docId, (h) => h.seek(tick))
    },
    reset(docId) {
      withHandle(docId, (h) => h.reset())
    },

    setSpeed(speed) {
      set({ speed })
      // A running session switches speed straight away.
      for (const s of Object.values(get().sessions)) if (s.frame?.running) s.handle.run(speed)
    },
    setStepN(n) {
      if (Number.isInteger(n) && n > 0) set({ stepN: n })
    },
    setOverlay(key, on) {
      set((state) => ({ overlays: { ...state.overlays, [key]: on } }))
    },

    setProbe(docId, entity) {
      update(docId, () => ({ probe: entity }))
      resubscribe(docId)
    },
    setView(docId, entities) {
      update(docId, () => ({
        view: entities.length > MAX_VIEW_ENTITIES ? [] : entities
      }))
      resubscribe(docId)
    },
    setHover(docId, entity) {
      if (get().sessions[docId]?.hover === entity) return
      update(docId, () => ({ hover: entity }))
      resubscribe(docId)
    },
    setSelected(docId, entities) {
      update(docId, () => ({ selected: entities }))
      resubscribe(docId)
    }
  }
})

/** Whether a session has history worth a confirmation before it ends (09 § Debug session). */
export function hasHistory(s: DebugSessionState | undefined): boolean {
  return (s?.frame?.head ?? 0) > 0
}
