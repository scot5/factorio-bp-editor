import type { PrototypeDb } from '@core/prototypes'
import {
  breakpointBound,
  DebugSession,
  networkIndex,
  parseBreakpoints,
  parseOverride,
  parseScenario,
  parseWatches,
  readingsOf,
  readingSignalsOf,
  trainEventText,
  trainsIn,
  valuesAt,
  watchValue,
  wholePlace,
  type Series,
  type Watch,
  type BreakHit,
  type Breakpoint,
  type CircuitGraph,
  type EntityState,
  type LogLine,
  type NetworkRef,
  type Scenario,
  type SignalVec,
  type SignalValue
} from '@core/sim'
import { HIT_SERIES, TRAIN_SERIES } from './protocol'
import type {
  TrainFrame,
  EntityFrame,
  EntityStateView,
  NetworkFrame,
  PauseReason,
  SeriesDelta,
  SimRequest,
  SimResponse,
  Speed,
  WatchFrame
} from './protocol'

/**
 * The circuit debugger's worker logic (docs/spec/09-circuit-debugger.md
 * § Debug session): sessions, the run loop and frames. The worker file only
 * wires it to `self`; tests give it a fake clock and scheduler.
 *
 * A run goes in slices of at most `SLICE_MS`, then yields, so pause and step
 * messages get through. Real-time speeds pace by the clock (60 ticks/s ×
 * speed); `max` runs slice after slice. At most one frame goes out per
 * `FRAME_MS`, carrying only the subscribed networks and entities.
 */

export interface HostEnv {
  post(message: SimResponse): void
  /** Milliseconds, monotonic. */
  now(): number
  /** Calls `fn` after `ms`; with 0, as soon as waiting messages are handled. */
  later(fn: () => void, ms: number): void
}

export const SLICE_MS = 8
export const FRAME_MS = 16
/** Ticks run between clock checks within a slice. */
const CHUNK = 16
/** The most ticks a real-time run catches up after falling behind, in seconds of game time. */
const MAX_BACKLOG_S = 0.25

interface Run {
  speed: Speed
  until?: number
  /** When ticks were last counted, and the ticks owed since. */
  last: number
  owed: number
}

interface Hosted {
  session: DebugSession
  run?: Run
  pause?: PauseReason
  hits?: BreakHit[]
  /** The log epoch and line total the last frame carried. */
  logEpoch: number
  logTotal: number
  /** The series epoch, and the point totals per series, the last frame carried. */
  seriesEpoch: number
  seriesSent: Map<string, number>
  scheduled: boolean
  lastFrame: number
  entities: number[]
  nets: NetworkRef[]
}

function watchesOf(value: unknown): Watch[] {
  if (value === null || value === undefined) return []
  const parsed = parseWatches(value)
  if (!parsed.ok) throw new Error(`Invalid watches: ${parsed.message}`)
  return parsed.watches
}

function watchFrame(session: DebugSession, w: Watch): WatchFrame {
  const { graph, state } = session
  const value = watchValue(w, graph, state)
  if (!wholePlace(w) || value === null) return { id: w.id, value }
  return { id: w.id, value, values: listOf(graph, valuesAt(w.target.at, graph, state)!) }
}

/** Points of `series` not sent yet (all when `sent` is undefined). */
function newPoints(
  id: string,
  series: Series,
  sent: number | undefined
): SeriesDelta['data'][number] | undefined {
  const fresh =
    sent === undefined ? series.ticks.length : Math.min(series.ticks.length, series.total - sent)
  if (fresh <= 0) return undefined
  const from = series.ticks.length - fresh
  return { id, ticks: series.ticks.slice(from), values: series.values.slice(from) }
}

function breakpointsOf(value: unknown): Breakpoint[] {
  if (value === null || value === undefined) return []
  const parsed = parseBreakpoints(value)
  if (!parsed.ok) throw new Error(`Invalid breakpoints: ${parsed.message}`)
  return parsed.breakpoints
}

function scenarioOf(value: unknown): Scenario | undefined {
  if (value === null || value === undefined) return undefined
  const parsed = parseScenario(value)
  if (!parsed.ok) throw new Error(`Invalid scenario: ${parsed.message}`)
  return parsed.scenario
}

const listOf = (graph: CircuitGraph, vec: SignalVec): SignalValue[] =>
  [...vec].map(([id, count]) => ({ signal: graph.signals.signal(id), count }))

function stateView(graph: CircuitGraph, state: EntityState): EntityStateView {
  const signal = (id: number): SignalValue['signal'] => graph.signals.signal(id)
  const { colorSignal, filter, recipe, filters, priorities, ...rest } = state
  return {
    ...rest,
    ...(colorSignal === undefined ? {} : { colorSignal: signal(colorSignal) }),
    ...(filter === undefined ? {} : { filter: signal(filter) }),
    ...(recipe === undefined ? {} : { recipe: signal(recipe) }),
    ...(filters === undefined ? {} : { filters: filters.map(signal) }),
    ...(priorities === undefined ? {} : { priorities: priorities.map(signal) })
  }
}

function entityFrame(session: DebugSession, entity: number): EntityFrame | undefined {
  const { graph, state } = session
  const m = graph.modelOf.get(entity)
  if (m === undefined) return undefined
  const model = graph.models[m]!
  const net = (n: number | undefined): SignalValue[] =>
    n === undefined ? [] : listOf(graph, state.nets[n]!)
  const entityState = state.states[m]
  return {
    entity,
    red: net(model.input.red),
    green: net(model.input.green),
    output: listOf(graph, state.out[m]!),
    ...(entityState ? { state: stateView(graph, entityState) } : {})
  }
}

function trainFrames(session: DebugSession): TrainFrame[] {
  const { graph, state, scenario } = session
  const bound = session.bound.inputs.trains
  if (!scenario || !bound) return []
  const defs = new Map(scenario.trains.map((t) => [t.id, t]))
  return trainsIn(bound, state.trains, graph).map((t) => {
    const arrival = t.arrival === undefined ? undefined : scenario.arrivals[t.arrival]
    const name = defs.get(t.id)?.name
    const stopped = t.phase === 'stopped' || t.phase === 'leaving'
    return {
      id: t.id,
      ...(name ? { name } : {}),
      phase: t.phase,
      ...(arrival ? { station: arrival.station } : {}),
      ...(t.stop === undefined ? {} : { stop: t.stop }),
      ...(t.held ? { held: t.held } : {}),
      since: t.since,
      cargo: listOf(graph, t.cargo),
      manual: stopped && (arrival?.leave.some((c) => c.kind === 'manual') ?? false)
    }
  })
}

function networkFrame(session: DebugSession, ref: NetworkRef): NetworkFrame {
  const n = networkIndex(session.graph, ref)
  return n === undefined ? { ref } : { ref, values: listOf(session.graph, session.state.nets[n]!) }
}

function activeNetworks(session: DebugSession): number[] {
  const out: number[] = []
  session.state.nets.forEach((vec, i) => {
    if (vec && vec.size > 0) out.push(i)
  })
  return out
}

export class SimHost {
  private db: PrototypeDb | null = null
  private readonly sessions = new Map<string, Hosted>()

  constructor(private readonly env: HostEnv) {}

  handle(request: SimRequest): void {
    try {
      this.dispatch(request)
    } catch (error) {
      this.env.post({
        kind: 'error',
        ...('session' in request ? { session: request.session } : {}),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private dispatch(request: SimRequest): void {
    if (request.kind === 'db') {
      this.db = request.db
      return
    }
    if (request.kind === 'open') {
      this.open(request.session, request)
      return
    }
    const hosted = this.sessions.get(request.session)
    if (!hosted) throw new Error(`No debug session ${request.session}`)
    switch (request.kind) {
      case 'edit':
        hosted.session.edit(request.blueprint)
        this.compiled(request.session, hosted)
        break
      case 'scenario':
        hosted.session.setScenario(scenarioOf(request.scenario))
        if (Array.isArray(request.saved))
          hosted.session.removeManual(
            request.saved.flatMap((e: unknown) => {
              const parsed = parseOverride(e)
              return parsed.ok ? [parsed.override] : []
            })
          )
        this.compiled(request.session, hosted)
        break
      case 'override': {
        const parsed = parseOverride({ tick: 0, target: request.target, signals: request.signals })
        if (!parsed.ok) throw new Error(`Invalid override: ${parsed.message}`)
        hosted.session.override(parsed.override.target, parsed.override.signals)
        this.compiled(request.session, hosted)
        break
      }
      case 'control':
        this.control(request.session, hosted, request)
        return
      case 'watches':
        hosted.session.setWatches(watchesOf(request.watches))
        break
      case 'breakpoints':
        hosted.session.setBreakpoints(breakpointsOf(request.breakpoints))
        break
      case 'step':
        this.stop(hosted)
        if (request.ticks >= 0) this.paused(hosted, hosted.session.forward(request.ticks, true))
        else hosted.session.back(-request.ticks)
        break
      case 'seek':
        this.stop(hosted)
        hosted.session.seek(request.tick)
        break
      case 'subscribe':
        hosted.entities = request.entities
        hosted.nets = request.nets
        break
      case 'close':
        this.sessions.delete(request.session)
        return
    }
    this.frame(request.session, hosted)
  }

  private open(id: string, request: Extract<SimRequest, { kind: 'open' }>): void {
    const scenario = scenarioOf(request.scenario)
    const session = new DebugSession(request.blueprint, {
      db: this.db,
      breakpoints: breakpointsOf(request.breakpoints),
      watches: watchesOf(request.watches),
      ...(scenario ? { scenario } : {})
    })
    const hosted: Hosted = {
      session,
      scheduled: false,
      lastFrame: 0,
      entities: [],
      nets: [],
      logEpoch: -1,
      logTotal: 0,
      seriesEpoch: -1,
      seriesSent: new Map()
    }
    this.sessions.set(id, hosted)
    this.compiled(id, hosted)
    this.frame(id, hosted)
  }

  private compiled(id: string, hosted: Hosted): void {
    const { graph, bound } = hosted.session
    this.env.post({
      kind: 'compiled',
      session: id,
      networks: graph.networks.map((n) => ({
        color: n.color,
        anchor: { entity: n.anchor.entity, connector: n.anchor.connector },
        displayId: n.displayId
      })),
      wireNets: [...graph.wireNets],
      readings: graph.models.flatMap((m, i) => {
        const readings = readingsOf(graph, i)
        return readings.length
          ? [{ entity: m.entity, readings, signals: readingSignalsOf(graph, i) }]
          : []
      }),
      stops: graph.stops.map((st) => ({
        entity: st.entity,
        station: st.station,
        ...(st.entrySignal === undefined ? {} : { entrySignal: st.entrySignal })
      })),
      railSignals: [...graph.railSignals],
      notSimulated: [...graph.notSimulated],
      unbound: bound.unbound,
      noSource: bound.noSource
    })
  }

  private control(
    id: string,
    hosted: Hosted,
    request: Extract<SimRequest, { kind: 'control' }>
  ): void {
    if (request.op === 'run') {
      hosted.run = {
        speed: request.speed,
        ...(request.until === undefined ? {} : { until: request.until }),
        last: this.env.now(),
        owed: 0
      }
      delete hosted.pause
      delete hosted.hits
      this.schedule(id, hosted, 0)
    } else {
      this.stop(hosted)
      if (request.op === 'reset') hosted.session.reset()
    }
    this.frame(id, hosted)
  }

  private stop(hosted: Hosted): void {
    delete hosted.run
    delete hosted.pause
    delete hosted.hits
  }

  /** Records breakpoints that paused; returns whether any did. */
  private paused(hosted: Hosted, hits: BreakHit[]): boolean {
    if (hits.length === 0) return false
    delete hosted.run
    hosted.pause = 'breakpoint'
    hosted.hits = hits
    return true
  }

  private schedule(id: string, hosted: Hosted, ms: number): void {
    if (hosted.scheduled) return
    hosted.scheduled = true
    this.env.later(() => {
      hosted.scheduled = false
      // The session may have been closed, paused or replaced meanwhile.
      if (this.sessions.get(id) === hosted && hosted.run) this.slice(id, hosted, hosted.run)
    }, ms)
  }

  /** Ticks a real-time run owes by now. */
  private owed(run: Run, now: number): number {
    if (run.speed === 'max') return Infinity
    const perMs = (60 * run.speed) / 1000
    const cap = Math.max(1, 60 * run.speed * MAX_BACKLOG_S)
    run.owed = Math.min(run.owed + (now - run.last) * perMs, cap)
    run.last = now
    return Math.floor(run.owed)
  }

  private slice(id: string, hosted: Hosted, run: Run): void {
    const start = this.env.now()
    const session = hosted.session
    const budget = this.owed(run, start)
    let ran = 0
    while (ran < budget && this.env.now() - start < SLICE_MS) {
      const left = run.until === undefined ? Infinity : run.until - session.tick
      if (left <= 0) break
      const n = Math.min(CHUNK, budget - ran, left)
      const before = session.tick
      const hits = session.forward(n, true)
      ran += session.tick - before
      if (this.paused(hosted, hits)) {
        this.frame(id, hosted)
        return
      }
    }
    if (run.speed !== 'max') run.owed -= ran
    if (run.until !== undefined && session.tick >= run.until) {
      delete hosted.run
      hosted.pause = 'until'
      this.frame(id, hosted)
      return
    }
    if (this.env.now() - hosted.lastFrame >= FRAME_MS) this.frame(id, hosted)
    const behind = run.speed === 'max' || run.owed >= 1
    this.schedule(id, hosted, behind ? 0 : FRAME_MS)
  }

  /** The log lines the renderer has not had yet, or the whole log after a reset or a new branch. */
  private logDelta(hosted: Hosted): { log: LogLine[]; logReplace: boolean } {
    const { log, logEpoch, logTotal } = hosted.session
    const replace = logEpoch !== hosted.logEpoch
    const fresh = replace ? log.length : Math.min(log.length, logTotal - hosted.logTotal)
    hosted.logEpoch = logEpoch
    hosted.logTotal = logTotal
    return { log: fresh > 0 ? log.slice(log.length - fresh) : [], logReplace: replace }
  }

  /** Series points the renderer has not had yet, or all of them after a reset, new branch or watch change. */
  private seriesDelta(hosted: Hosted): SeriesDelta {
    const { session } = hosted
    const replace = session.seriesEpoch !== hosted.seriesEpoch
    if (replace) hosted.seriesSent.clear()
    hosted.seriesEpoch = session.seriesEpoch
    const all: [string, Series][] = session.watches.flatMap((w) => {
      const series = session.series(w.id)
      return series ? [[w.id, series] as [string, Series]] : []
    })
    all.push([HIT_SERIES, session.hits], [TRAIN_SERIES, session.trainEvents])
    const data: SeriesDelta['data'] = []
    for (const [id, series] of all) {
      const points = newPoints(id, series, hosted.seriesSent.get(id))
      hosted.seriesSent.set(id, series.total)
      if (points) data.push(points)
    }
    return { replace, data }
  }

  private frame(id: string, hosted: Hosted): void {
    const { session } = hosted
    hosted.lastFrame = this.env.now()
    this.env.post({
      kind: 'frame',
      session: id,
      tick: session.tick,
      historyStart: session.history.start,
      head: session.head,
      running: hosted.run !== undefined,
      speed: hosted.run?.speed ?? 1,
      replayed: session.replayed,
      edits: [...session.history.editTicks],
      ...(hosted.pause ? { pause: hosted.pause } : {}),
      ...(hosted.hits ? { hits: hosted.hits } : {}),
      breakpoints: session.breakpoints.map((bp) => ({
        id: bp.id,
        hits: session.state.bp?.get(bp.id) ?? 0,
        bound: breakpointBound(bp, session.graph)
      })),
      ...this.logDelta(hosted),
      watches: session.watches.map((w) => watchFrame(session, w)),
      series: this.seriesDelta(hosted),
      manual: [...session.manual],
      trains: trainFrames(session),
      events: session.state.events.map(trainEventText),
      active: activeNetworks(session),
      nets: hosted.nets.map((ref) => networkFrame(session, ref)),
      entities: hosted.entities.flatMap((e) => entityFrame(session, e) ?? [])
    })
  }
}
