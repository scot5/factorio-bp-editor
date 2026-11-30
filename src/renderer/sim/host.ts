import type { PrototypeDb } from '@core/prototypes'
import {
  DebugSession,
  networkIndex,
  parseScenario,
  type CircuitGraph,
  type EntityState,
  type NetworkRef,
  type Scenario,
  type SignalVec,
  type SignalValue
} from '@core/sim'
import type {
  EntityFrame,
  EntityStateView,
  NetworkFrame,
  PauseReason,
  SimRequest,
  SimResponse,
  Speed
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
  scheduled: boolean
  lastFrame: number
  entities: number[]
  nets: NetworkRef[]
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
        this.compiled(request.session, hosted)
        break
      case 'control':
        this.control(request.session, hosted, request)
        return
      case 'step':
        this.stop(hosted)
        if (request.ticks >= 0) hosted.session.forward(request.ticks)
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
      ...(scenario ? { scenario } : {})
    })
    const hosted: Hosted = { session, scheduled: false, lastFrame: 0, entities: [], nets: [] }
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
      session.forward(n)
      ran += n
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
      active: activeNetworks(session),
      nets: hosted.nets.map((ref) => networkFrame(session, ref)),
      entities: hosted.entities.flatMap((e) => entityFrame(session, e) ?? [])
    })
  }
}
