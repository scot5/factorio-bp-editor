import { create } from 'zustand'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import {
  MAX_LOG_LINES,
  parseScenario,
  type Breakpoint,
  type Override,
  type Scenario,
  type SignalValue,
  type Watch,
  type LogLine,
  type NetworkRef,
  type NoSource,
  type NotSimulated,
  type Unbound
} from '@core/sim'
import { openSimSession, type SimSessionHandle } from '../sim/client'
import type {
  EntityFrame,
  EntityReadings,
  NetworkSummary,
  SimFrame,
  SimResponse,
  Speed
} from '../sim/protocol'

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
  readings: EntityReadings[]
  stops: { entity: number; station: string; entrySignal?: number }[]
  railSignals: number[]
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
  /** Tracepoint lines, oldest first (at most `MAX_LOG_LINES`). */
  log: readonly LogLine[]
  /** Watch series and the hit markers (`HIT_SERIES`), by id. */
  series: ReadonlyMap<string, SeriesData>
  /** The entity pinned to the Probe section. */
  probe: number | null
  /** What frames carry: entities in view, hovered and selected (plus the probe). */
  view: readonly number[]
  hover: number | null
  /** The network of the hovered circuit wire (its index in `compiled.networks`), or null. */
  hoverNet: number | null
  selected: readonly number[]
  subscribed: string
}

export interface CanvasOverlays {
  /** Wires carrying signals bright, empty ones dimmed. */
  wires: boolean
  /** Lamps, enabled marks and output badges. */
  states: boolean
}

/** Where a blueprint's debug config lives: its document and book path (09 § Persistence). */
export const configKey = (docId: string, path: readonly number[]): string =>
  `${docId}:${path.join('/')}`

export interface DebugFormRequest {
  docId: string
  entity: number
  form: 'break' | 'watch' | 'set' | 'inject'
}

interface DebugStore {
  sessions: Readonly<Record<string, DebugSessionState>>
  /** Breakpoints by `configKey`; kept when a session ends. */
  breakpoints: Readonly<Record<string, readonly Breakpoint[]>>
  /** Watches by `configKey`; kept when a session ends. */
  watches: Readonly<Record<string, readonly Watch[]>>
  /** Scenarios by `configKey`; kept when a session ends. */
  scenarios: Readonly<Record<string, ScenarioConfig>>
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
  /** The hovered circuit wire, by its index in the blueprint's `wires`; frames then carry its network. */
  setHoverWire(docId: string, wire: number | null): void
  setSelected(docId: string, entities: readonly number[]): void
  /** Replaces a blueprint's scenarios; the active one goes to its session when it changed. */
  setScenarios(docId: string, path: readonly number[], config: ScenarioConfig): void
  /** Sets a reading or injects on a network from the next tick (§ Overrides); null clears it. */
  override(docId: string, target: Override['target'], signals: SignalValue[] | null): void
  /** Save to scenario: the manual track becomes the active scenario's overrides (a new scenario when none is active). */
  saveManual(docId: string): void
  /** Replaces a blueprint's watches, and sends them to its session. */
  setWatches(docId: string, path: readonly number[], watches: readonly Watch[]): void
  /** Replaces a blueprint's breakpoints, and sends them to its session. */
  setBreakpoints(docId: string, path: readonly number[], breakpoints: readonly Breakpoint[]): void
  clearLog(docId: string): void
  /**
   * A form the Debug tool window should open for an entity: "Break when…" or
   * "Watch…" from the inspector's Debug section (09 § UI). The window takes it.
   */
  formRequest: DebugFormRequest | null
  requestForm(request: DebugFormRequest | null): void
}

/** The breakpoints of a document's session (or of the item it shows). */
export function breakpointsOf(
  state: Pick<DebugStore, 'breakpoints'>,
  docId: string,
  path: readonly number[]
): readonly Breakpoint[] {
  return state.breakpoints[configKey(docId, path)] ?? NO_BREAKPOINTS
}

const NO_BREAKPOINTS: readonly Breakpoint[] = []

/** The watches of a document's session (or of the item it shows). */
export function watchesOf(
  state: Pick<DebugStore, 'watches'>,
  docId: string,
  path: readonly number[]
): readonly Watch[] {
  return state.watches[configKey(docId, path)] ?? NO_WATCHES
}

const NO_WATCHES: readonly Watch[] = []

/** A blueprint's scenarios and the active one (09 § Scenarios). */
export interface ScenarioConfig {
  list: readonly Scenario[]
  active: string | null
}

const NO_SCENARIOS: ScenarioConfig = { list: [], active: null }

export function scenariosOf(
  state: Pick<DebugStore, 'scenarios'>,
  docId: string,
  path: readonly number[]
): ScenarioConfig {
  return state.scenarios[configKey(docId, path)] ?? NO_SCENARIOS
}

export const activeScenario = (config: ScenarioConfig): Scenario | undefined =>
  config.list.find((s) => s.id === config.active)

/** A new, empty scenario. */
export function blankScenario(name: string): Scenario {
  return {
    version: 1,
    id: crypto.randomUUID(),
    name,
    seed: 0,
    sources: [],
    injections: [],
    overrides: [],
    trains: [],
    arrivals: [],
    entrySignals: []
  }
}

/** Whether two versions of a scenario differ only in what the run does not use (name, description). */
export function sameRun(a: Scenario, b: Scenario): boolean {
  const runOf = (s: Scenario): string => JSON.stringify({ ...s, name: '', description: '' })
  return a.id === b.id && runOf(a) === runOf(b)
}

/** "Scenario N" with the first N not taken. */
export function nextScenarioName(list: readonly Scenario[]): string {
  const names = new Set(list.map((s) => s.name))
  let n = list.length + 1
  while (names.has(`Scenario ${n}`)) n++
  return `Scenario ${n}`
}

/** A watch's (or the hit markers') change points, as the worker recorded them. */
export interface SeriesData {
  ticks: number[]
  values: (number | null)[]
}

/** Applies a frame's series delta; returns a new map (sharing the arrays) when anything changed. */
function nextSeries(
  series: ReadonlyMap<string, SeriesData>,
  frame: SimFrame
): ReadonlyMap<string, SeriesData> {
  const { replace, data } = frame.series
  if (!replace && data.length === 0) return series
  const out = new Map(replace ? [] : series)
  for (const d of data) {
    const prev = out.get(d.id)
    // Appended in place: a run adds points every frame, and copying would cost the whole series.
    if (prev) {
      prev.ticks.push(...d.ticks)
      prev.values.push(...d.values)
    } else out.set(d.id, d)
  }
  return out
}

/** Moves a config map's entry to a new key (an item moved in its book). */
function moveKey<T>(map: Readonly<Record<string, T>>, from: string, to: string): Record<string, T> {
  const out = { ...map }
  const moved = out[from]
  delete out[from]
  if (moved !== undefined) out[to] = moved
  return out
}

function nextLog(log: readonly LogLine[], frame: SimFrame): readonly LogLine[] {
  if (frame.logReplace) return frame.log
  if (frame.log.length === 0) return log
  const all = [...log, ...frame.log]
  return all.length > MAX_LOG_LINES ? all.slice(all.length - MAX_LOG_LINES) : all
}

/** The reference frames carry a network under: its anchor connector. */
export const netRef = (net: NetworkSummary): NetworkRef => ({
  entity: { entity: net.anchor.entity },
  connector: net.anchor.connector
})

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
    const net = s.hoverNet === null ? undefined : s.compiled?.networks[s.hoverNet]
    const nets = net ? [netRef(net)] : []
    const key = `${entities.join(',')}|${s.hoverNet ?? ''}`
    if (key === s.subscribed) return
    update(docId, () => ({ subscribed: key }))
    s.handle.subscribe(entities, nets)
  }

  const onMessage = (docId: string, id: string, response: SimResponse): void => {
    // A message from a session that was stopped or replaced meanwhile.
    if (get().sessions[docId]?.handle.id !== id) return
    if (response.kind === 'frame')
      update(docId, (s) => ({
        frame: response,
        log: nextLog(s.log, response),
        series: nextSeries(s.series, response),
        entities: new Map(response.entities.map((e) => [e.entity, e])),
        error: null
      }))
    else if (response.kind === 'compiled') {
      const { networks, wireNets, readings, stops, railSignals, notSimulated, unbound, noSource } =
        response
      update(docId, () => ({
        compiled: {
          networks,
          wireNets,
          readings,
          stops,
          railSignals,
          notSimulated,
          unbound,
          noSource
        }
      }))
    } else update(docId, () => ({ error: response.message }))
  }

  const withHandle = (docId: string, fn: (handle: SimSessionHandle) => void): void => {
    const s = get().sessions[docId]
    if (s) fn(s.handle)
  }

  return {
    sessions: {},
    breakpoints: {},
    watches: {},
    scenarios: {},
    speed: 1,
    stepN: DEFAULT_STEP_N,
    overlays: { wires: true, states: true },
    formRequest: null,

    start(docId, path, blueprint, db) {
      get().sessions[docId]?.handle.close()
      // Worker messages arrive asynchronously, after `handle` is set.
      const active = activeScenario(scenariosOf(get(), docId, path)) ?? null
      const handle: SimSessionHandle = openSimSession(blueprint, db, active, (r) =>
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
        log: [],
        series: new Map(),
        probe: null,
        view: [],
        hover: null,
        hoverNet: null,
        selected: [],
        subscribed: ''
      }
      set((state) => ({ sessions: { ...state.sessions, [docId]: session } }))
      const breakpoints = breakpointsOf(get(), docId, path)
      if (breakpoints.length) handle.setBreakpoints(breakpoints)
      const watches = watchesOf(get(), docId, path)
      if (watches.length) handle.setWatches(watches)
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
      const s = get().sessions[docId]
      if (!s) return
      // The config follows its blueprint to the new path.
      const from = configKey(docId, s.path)
      const to = configKey(docId, path)
      set((state) => ({
        breakpoints: moveKey(state.breakpoints, from, to),
        watches: moveKey(state.watches, from, to),
        scenarios: moveKey(state.scenarios, from, to)
      }))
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
    setHoverWire(docId, wire) {
      const s = get().sessions[docId]
      const net = wire === null ? -1 : (s?.compiled?.wireNets[wire] ?? -1)
      const hoverNet = net >= 0 ? net : null
      if (!s || s.hoverNet === hoverNet) return
      update(docId, () => ({ hoverNet }))
      resubscribe(docId)
    },
    setSelected(docId, entities) {
      update(docId, () => ({ selected: entities }))
      resubscribe(docId)
    },

    setScenarios(docId, path, config) {
      const before = activeScenario(scenariosOf(get(), docId, path))
      set((state) => ({ scenarios: { ...state.scenarios, [configKey(docId, path)]: config } }))
      const after = activeScenario(config)
      const s = get().sessions[docId]
      if (!s || configKey(docId, s.path) !== configKey(docId, path) || before === after) return
      // A new name or description changes nothing the run uses: rate tracks keep going.
      if (before && after && sameRun(before, after)) return
      s.handle.setScenario(after ?? null)
    },

    override(docId, target, signals) {
      withHandle(docId, (h) => h.override(target, signals))
    },

    saveManual(docId) {
      const s = get().sessions[docId]
      const manual = s?.frame?.manual
      if (!s || !manual?.length) return
      const config = scenariosOf(get(), docId, s.path)
      const base = activeScenario(config) ?? blankScenario(nextScenarioName(config.list))
      const parsed = parseScenario({ ...base, overrides: [...base.overrides, ...manual] })
      if (!parsed.ok) {
        update(docId, () => ({ error: `Could not save to the scenario: ${parsed.message}` }))
        return
      }
      const saved = parsed.scenario
      const list = config.list.some((x) => x.id === saved.id)
        ? config.list.map((x) => (x.id === saved.id ? saved : x))
        : [...config.list, saved]
      set((state) => ({
        scenarios: { ...state.scenarios, [configKey(docId, s.path)]: { list, active: saved.id } }
      }))
      // Only these events leave the manual track: one set meanwhile stays there.
      s.handle.setScenario(saved, manual)
    },

    setWatches(docId, path, watches) {
      set((state) => ({ watches: { ...state.watches, [configKey(docId, path)]: watches } }))
      const s = get().sessions[docId]
      if (s && configKey(docId, s.path) === configKey(docId, path)) s.handle.setWatches(watches)
    },

    setBreakpoints(docId, path, breakpoints) {
      set((state) => ({
        breakpoints: { ...state.breakpoints, [configKey(docId, path)]: breakpoints }
      }))
      const s = get().sessions[docId]
      if (s && configKey(docId, s.path) === configKey(docId, path))
        s.handle.setBreakpoints(breakpoints)
    },
    clearLog(docId) {
      update(docId, () => ({ log: [] }))
    },

    requestForm(formRequest) {
      set({ formRequest })
    }
  }
})

/** Whether a session has history worth a confirmation before it ends (09 § Debug session). */
export function hasHistory(s: DebugSessionState | undefined): boolean {
  return (s?.frame?.head ?? 0) > 0
}
