import { conditionHolds, type DeciderCondition } from './combinators'
import { entityCondition, evaluateEntity } from './entities'
import type { CircuitGraph, StopDef } from './graph'
import type { ReadingKind } from './readings'
import { VecBuilder, vecEqual, type SignalTable } from './signals'
import { EMPTY_VEC, type SignalValue, type SignalVec } from './types'

/**
 * Trains and stops (docs/spec/09-circuit-debugger.md § Trains): a scripted
 * timeline of trains that pick a stop, travel, stop, load and leave. There
 * is no rail pathing; the stops react to the circuit (enabled, limit,
 * priority) and output their readings.
 */

export type TrainPhase = 'idle' | 'held' | 'travelling' | 'waiting' | 'stopped' | 'leaving'

/** Why a train is held: every stop of the station is disabled, or none has a free slot. */
export type HeldReason = 'disabled' | 'full'

export interface TrainState {
  /** The train's id (`TrainDef.id`). */
  id: number
  phase: TrainPhase
  cargo: SignalVec
  /**
   * The last arrival it started, by tick, index in the scenario's `arrivals`
   * and station: the next one comes after it, and an edit that moves another
   * arrival to its index does not take over its state.
   */
  last?: { tick: number; index: number; station: string }
  /** The arrival it runs: its index in the scenario's `arrivals`. */
  arrival?: number
  /** Its destination stop's `entity_number`. */
  stop?: number
  /** The tick its phase began (for a stopped train: when it stopped). */
  since: number
  /** The tick its cargo last changed (inactivity). */
  changed: number
  /** Waiting: the tick it pulls in, once the stop is free. */
  pullIn?: number
  held?: HeldReason
}

export type TrainEventKind = 'sets-off' | 'held' | 'arrives' | 'leaves'

export interface TrainEvent {
  tick: number
  train: number
  event: TrainEventKind
  station: string
  /** The stop's `entity_number` (none when held). */
  stop?: number
  held?: HeldReason
}

export type LeaveKind =
  'time' | 'inactivity' | 'full' | 'empty' | 'item' | 'fluid' | 'circuit' | 'manual'

export interface BoundLeave {
  kind: LeaveKind
  ticks: number
  condition?: DeciderCondition
  /** Joins it to the condition before: AND binds before OR, as the game's wait conditions. */
  and: boolean
}

export interface BoundArrival {
  /** Its index in the scenario's `arrivals`. */
  index: number
  station: string
  /** Stops it may go to, by index in `graph.stops`, in `entity_number` order. */
  stops: number[]
  /** It names one stop: the train goes there even while that stop is disabled. */
  pinned: boolean
  tick: number
  travel: number
  approach: number
  /** Ticks before it stops that it passes the stop's entry signal. */
  entering: number
  leave: BoundLeave[]
  load?: { perTick: SignalVec; min?: number; max?: number }
}

export interface BoundTrain {
  id: number
  cargo: SignalVec
  capacity?: number
  /** Its arrivals in the order it runs them (by tick, then list order). */
  arrivals: BoundArrival[]
}

export interface BoundTrains {
  trains: BoundTrain[]
  /** Leave clicks by train id: the ticks they apply from, ascending. */
  leaves: ReadonlyMap<number, readonly number[]>
  /** Each stop's entry signal (`entity_number` to `entity_number`): the scenario's choice, else the guessed one. */
  entry: ReadonlyMap<number, number>
  /** Stop and entry signal models whose readings or state follow the trains: they run every tick. */
  due: number[]
}

/** The scenario parts this module binds (the schema lives in `scenario.ts`). */
export interface TrainDefInput {
  id: number
  cargo: readonly SignalValue[]
  capacity?: number
}

export interface SignalConditionInput {
  first_signal?: unknown
  comparator?: string
  constant?: number
  second_signal?: unknown
}

export type LeaveInput =
  | { kind: 'time' | 'inactivity'; ticks: number; compare_type?: 'and' | 'or' }
  | { kind: 'full' | 'empty' | 'manual'; compare_type?: 'and' | 'or' }
  | {
      kind: 'item' | 'fluid' | 'circuit'
      condition: SignalConditionInput
      compare_type?: 'and' | 'or'
    }

export interface ArrivalInput {
  train: number
  station: string
  stop?: { entity: number } | { slot: string }
  tick: number
  travel: number
  approach: number
  entering: number
  leave: readonly LeaveInput[]
  load?: { perTick: readonly SignalValue[]; min?: number; max?: number }
}

export type ArrivalUnbound = 'slot' | 'no-train' | 'no-stop'

function vecOf(values: readonly SignalValue[], signals: SignalTable): SignalVec {
  const b = new VecBuilder()
  for (const v of values) b.add(signals.intern(v.signal), v.count)
  return b.build()
}

function bindLeave(c: LeaveInput, signals: SignalTable): BoundLeave {
  const and = c.compare_type === 'and'
  if ('condition' in c)
    return { kind: c.kind, ticks: 0, condition: entityCondition(c.condition, signals), and }
  return { kind: c.kind, ticks: 'ticks' in c ? c.ticks : 0, and }
}

/** The stops an arrival may go to; empty when none matches. */
function stopsFor(a: ArrivalInput, graph: CircuitGraph): number[] | ArrivalUnbound {
  if (a.stop && !('entity' in a.stop)) return 'slot'
  const wanted = a.stop?.entity
  const out: number[] = []
  for (const [i, s] of graph.stops.entries())
    if (s.station === a.station && (wanted === undefined || s.entity === wanted)) out.push(i)
  return out.length ? out : 'no-stop'
}

function boundTrain(t: TrainDefInput, signals: SignalTable): BoundTrain {
  return {
    id: t.id,
    cargo: vecOf(t.cargo, signals),
    ...(t.capacity === undefined ? {} : { capacity: t.capacity }),
    arrivals: []
  }
}

function boundLoad(
  load: NonNullable<ArrivalInput['load']>,
  signals: SignalTable
): BoundArrival['load'] {
  return {
    perTick: vecOf(load.perTick, signals),
    ...(load.min === undefined ? {} : { min: load.min }),
    ...(load.max === undefined ? {} : { max: load.max })
  }
}

function boundArrival(
  a: ArrivalInput,
  index: number,
  stops: number[],
  signals: SignalTable
): BoundArrival {
  return {
    index,
    station: a.station,
    stops,
    pinned: a.stop !== undefined,
    tick: a.tick,
    travel: a.travel,
    approach: Math.max(1, a.approach),
    entering: Math.max(0, a.entering),
    leave: a.leave.map((c) => bindLeave(c, signals)),
    ...(a.load ? { load: boundLoad(a.load, signals) } : {})
  }
}

/**
 * Binds trains and arrivals to the graph's stops. An arrival for a train the
 * scenario does not define, or with no stop of its station (or not the stop
 * it names), is unbound and skipped.
 */
export function bindTrains(
  trains: readonly TrainDefInput[],
  arrivals: readonly ArrivalInput[],
  leaveClicks: readonly { tick: number; train: number }[],
  entrySignals: readonly EntrySignalInput[],
  graph: CircuitGraph,
  unbound: (index: number, reason: ArrivalUnbound) => void
): BoundTrains | undefined {
  if (trains.length === 0 && arrivals.length === 0) return undefined
  const byId = new Map<number, BoundTrain>()
  // The first definition of an id wins.
  for (const t of trains) if (!byId.has(t.id)) byId.set(t.id, boundTrain(t, graph.signals))
  for (const [index, a] of arrivals.entries()) {
    const train = byId.get(a.train)
    const stops = stopsFor(a, graph)
    if (!train || typeof stops === 'string') {
      unbound(index, train ? (stops as ArrivalUnbound) : 'no-train')
      continue
    }
    train.arrivals.push(boundArrival(a, index, stops, graph.signals))
  }
  for (const t of byId.values()) t.arrivals.sort((x, y) => x.tick - y.tick || x.index - y.index)
  const leaves = new Map<number, number[]>()
  for (const c of leaveClicks) leaves.set(c.train, [...(leaves.get(c.train) ?? []), c.tick])
  for (const list of leaves.values()) list.sort((a, b) => a - b)
  const entry = entryOf(entrySignals, graph)
  const due = [
    ...graph.stops.flatMap((s) => (s.model === undefined ? [] : [s.model])),
    ...[...entry.values()].flatMap((e) => {
      const m = graph.modelOf.get(e)
      return m === undefined ? [] : [m]
    })
  ]
  return { trains: [...byId.values()], leaves, entry, due }
}

export interface EntrySignalInput {
  stop: { entity: number } | { slot: string }
  signal: { entity: number } | { slot: string } | null
}

/** Each stop's entry signal: the scenario's choice (when it is a rail signal), else the guess. */
function entryOf(chosen: readonly EntrySignalInput[], graph: CircuitGraph): Map<number, number> {
  const signals = new Set(graph.railSignals)
  const choice = new Map<number, number | null>()
  for (const c of chosen) {
    if (!('entity' in c.stop) || choice.has(c.stop.entity)) continue
    if (c.signal === null) choice.set(c.stop.entity, null)
    else if ('entity' in c.signal && signals.has(c.signal.entity))
      choice.set(c.stop.entity, c.signal.entity)
  }
  const out = new Map<number, number>()
  for (const s of graph.stops) {
    const e = choice.has(s.entity) ? choice.get(s.entity) : s.entrySignal
    if (e !== undefined && e !== null) out.set(s.entity, e)
  }
  return out
}

// --- One tick ---------------------------------------------------------------

/** What trains need from the last tick: stop states and the networks. */
export interface TrainContext {
  graph: CircuitGraph
  /** Entity states after the last tick, by model index. */
  states: readonly ({ enabled?: boolean; trainLimit?: number; stopPriority?: number } | undefined)[]
  /** Network values after the last tick. */
  nets: readonly SignalVec[]
}

interface StopNow {
  enabled: boolean
  limit: number
  priority: number
}

const EMPTY_INPUT = { red: EMPTY_VEC, green: EMPTY_VEC }

/** A stop's circuit-controlled values in the last tick, or its saved ones. */
function stopNow(stop: StopDef, ctx: TrainContext): StopNow {
  let st = stop.model === undefined ? undefined : ctx.states[stop.model]
  if (stop.model !== undefined && !st) {
    // Before its first tick: as decided with nothing on its networks.
    const logic = ctx.graph.models[stop.model]!.logic
    if (logic.kind === 'entity') st = evaluateEntity(logic, EMPTY_INPUT, ctx.graph.signals)
  }
  return {
    enabled: st?.enabled ?? true,
    limit: st?.trainLimit ?? stop.manualLimit ?? Infinity,
    priority: st?.stopPriority ?? stop.priority
  }
}

/** Trains that count towards their stop: on the way, waiting or stopped. */
const COUNTS: ReadonlySet<TrainPhase> = new Set(['travelling', 'waiting', 'stopped', 'leaving'])

/** A stop holds one train: stopped, leaving, or pulling in from the wait. */
const occupies = (t: TrainState): boolean =>
  t.phase === 'stopped' ||
  t.phase === 'leaving' ||
  (t.phase === 'waiting' && t.pullIn !== undefined)

function initialTrain(t: BoundTrain): TrainState {
  return { id: t.id, phase: 'idle', cargo: t.cargo, since: 0, changed: 0 }
}

const INT32_MIN = -2147483648
const INT32_MAX = 2147483647

const clamp = (v: number, min?: number, max?: number): number => {
  if (min !== undefined && v < min) return min
  if (max !== undefined && v > max) return max
  return v
}

/** Cargo after one tick of loading: each count clamped to min/max and to what a signal can hold, never wrapped. */
function loadStep(cargo: SignalVec, load: NonNullable<BoundArrival['load']>): SignalVec {
  const out = new VecBuilder()
  for (const id of new Set([...cargo.keys(), ...load.perTick.keys()])) {
    const sum = (cargo.get(id) ?? 0) + (load.perTick.get(id) ?? 0)
    out.add(id, clamp(clamp(sum, load.min, load.max), INT32_MIN, INT32_MAX))
  }
  return out.build()
}

function ofType(cargo: SignalVec, type: string, signals: SignalTable): SignalVec {
  const out = new VecBuilder()
  for (const [id, v] of cargo) if (signals.signal(id).type === type) out.add(id, v)
  return out.build()
}

/** The cargo's total count, not wrapped to 32 bits. */
function total(cargo: SignalVec): number {
  let n = 0
  for (const v of cargo.values()) n += v
  return n
}

/** The signals a stop sends to its stopped train (`send_to_train`): its input networks. */
function sentToTrain(stop: StopDef, ctx: TrainContext): SignalVec {
  if (stop.model === undefined) return EMPTY_VEC
  const model = ctx.graph.models[stop.model]!
  if (model.logic.kind !== 'entity' || !model.logic.sendToTrain) return EMPTY_VEC
  const b = new VecBuilder()
  if (model.input.red !== undefined) b.addVec(ctx.nets[model.input.red]!)
  if (model.input.green !== undefined) b.addVec(ctx.nets[model.input.green]!)
  return b.build()
}

interface LeaveCheck {
  train: TrainState
  def: BoundTrain
  tick: number
  stop: StopDef
  ctx: TrainContext
  clicks: readonly number[] | undefined
}

function leaveHolds(c: BoundLeave, k: LeaveCheck): boolean {
  const { train, tick } = k
  const signals = k.ctx.graph.signals
  const on = (vec: SignalVec): boolean =>
    conditionHolds(c.condition!, { red: vec, green: EMPTY_VEC }, undefined)
  switch (c.kind) {
    case 'time':
      return tick - train.since >= c.ticks
    case 'inactivity':
      return tick - Math.max(train.since, train.changed) >= c.ticks
    case 'full':
      return k.def.capacity !== undefined && total(train.cargo) >= k.def.capacity
    case 'empty':
      return [...train.cargo.values()].every((v) => v <= 0)
    case 'item':
      return on(ofType(train.cargo, 'item', signals))
    case 'fluid':
      return on(ofType(train.cargo, 'fluid', signals))
    case 'circuit':
      return on(sentToTrain(k.stop, k.ctx))
    case 'manual':
      return (k.clicks ?? []).some((t) => t >= train.since && t <= tick)
  }
}

/**
 * The game's wait conditions: AND binds before OR, so the list splits into
 * groups at each OR, and the train leaves when every condition of one group
 * holds. With no conditions they are met at once (it leaves on the next tick,
 * as with any condition met).
 */
export function leaveMet(conditions: readonly BoundLeave[], k: LeaveCheck): boolean {
  if (conditions.length === 0) return true
  let group = true
  for (const [i, c] of conditions.entries()) {
    if (i > 0 && !c.and) {
      if (group) return true
      group = true
    }
    group &&= leaveHolds(c, k)
  }
  return group
}

class TrainTick {
  readonly events: TrainEvent[] = []
  private readonly stopIndex: Map<number, number>
  /** Trains counting towards each stop (`COUNTS`), kept up to date as trains change. */
  private readonly counts = new Map<number, number>()

  constructor(
    readonly bound: BoundTrains,
    readonly trains: TrainState[],
    readonly tick: number,
    readonly ctx: TrainContext
  ) {
    this.stopIndex = new Map(ctx.graph.stops.map((s, i) => [s.entity, i]))
    for (const t of trains) this.recount(t, 1)
  }

  private recount(t: TrainState, by: number): void {
    if (t.stop !== undefined && COUNTS.has(t.phase))
      this.counts.set(t.stop, (this.counts.get(t.stop) ?? 0) + by)
  }

  private stop(entity: number | undefined): StopDef | undefined {
    const i = entity === undefined ? undefined : this.stopIndex.get(entity)
    return i === undefined ? undefined : this.ctx.graph.stops[i]
  }

  private arrival(i: number): BoundArrival | undefined {
    const t = this.trains[i]!
    return this.bound.trains[i]!.arrivals.find((a) => a.index === t.arrival)
  }

  private emit(t: TrainState, event: TrainEventKind, station: string, extra = {}): void {
    this.events.push({
      tick: this.tick,
      train: t.id,
      event,
      station,
      ...(t.stop === undefined ? {} : { stop: t.stop }),
      ...extra
    })
  }

  private set(i: number, change: Partial<TrainState>): TrainState {
    const next = { ...this.trains[i]!, ...change }
    for (const k of Object.keys(change) as (keyof TrainState)[])
      if (change[k] === undefined) delete next[k]
    this.recount(this.trains[i]!, -1)
    this.recount(next, 1)
    this.trains[i] = next
    return next
  }

  private count(entity: number): number {
    return this.counts.get(entity) ?? 0
  }

  private occupied(entity: number, except: number): boolean {
    return this.trains.some((t, j) => j !== except && t.stop === entity && occupies(t))
  }

  /** Train `i` picks a stop for its arrival, or is held. */
  private depart(i: number, a: BoundArrival): void {
    let best: { stop: StopDef; priority: number } | undefined
    let enabled = false
    for (const si of a.stops) {
      const stop = this.ctx.graph.stops[si]!
      const now = stopNow(stop, this.ctx)
      if (!now.enabled && !a.pinned) continue
      enabled = true
      if (this.count(stop.entity) >= now.limit) continue
      // Higher priority wins; ties go to the lowest entity_number (stops are in that order).
      if (!best || now.priority > best.priority) best = { stop, priority: now.priority }
    }
    const was = this.trains[i]!
    if (!best) {
      const held: HeldReason = enabled ? 'full' : 'disabled'
      if (was.phase !== 'held' || was.held !== held) {
        const t = this.set(i, { phase: 'held', held, since: this.tick, stop: undefined })
        this.emit(t, 'held', a.station, { held })
      }
      return
    }
    const t = this.set(i, {
      phase: 'travelling',
      stop: best.stop.entity,
      since: this.tick,
      held: undefined
    })
    this.emit(t, 'sets-off', a.station)
    if (a.travel === 0) this.arrive(i, a)
  }

  private arrive(i: number, a: BoundArrival): void {
    const t = this.trains[i]!
    if (this.occupied(t.stop!, i)) {
      this.set(i, { phase: 'waiting', since: this.tick })
      return
    }
    this.pullIn(i, a)
  }

  private pullIn(i: number, a: BoundArrival): void {
    const t = this.set(i, {
      phase: 'stopped',
      since: this.tick,
      changed: this.tick,
      pullIn: undefined
    })
    this.emit(t, 'arrives', a.station)
    this.checkLeave(i, a)
  }

  private checkLeave(i: number, a: BoundArrival): void {
    const t = this.trains[i]!
    const stop = this.stop(t.stop)
    if (!stop) return
    const k: LeaveCheck = {
      train: t,
      def: this.bound.trains[i]!,
      tick: this.tick,
      stop,
      ctx: this.ctx,
      clicks: this.bound.leaves.get(t.id)
    }
    if (leaveMet(a.leave, k)) this.set(i, { phase: 'leaving' })
  }

  /** Leaving trains go: they stop counting from this tick. */
  leave(): void {
    for (const [i, t] of this.trains.entries()) {
      if (t.phase !== 'leaving') continue
      const a = this.arrival(i)
      this.emit(t, 'leaves', a?.station ?? '')
      this.set(i, { phase: 'idle', since: this.tick, stop: undefined, arrival: undefined })
    }
  }

  /** Waiting trains pull in when their stop frees up, the longest waiting first. */
  wait(): void {
    const waiting = this.trains
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.phase === 'waiting')
      .sort((x, y) => x.t.since - y.t.since || x.i - y.i)
    for (const { i } of waiting) {
      const t = this.trains[i]!
      const a = this.arrival(i)
      if (!a) continue
      if (t.pullIn === undefined) {
        if (this.occupied(t.stop!, i)) continue
        // The stop is free from this tick: the train moves into its block `approach` ticks
        // later and stops `entering` ticks after that.
        this.set(i, { pullIn: this.tick + a.approach + a.entering })
      } else if (this.tick >= t.pullIn) this.pullIn(i, a)
    }
  }

  /** Every other train: start an arrival, retry when held, travel, load and check its conditions. */
  move(): void {
    for (const [i, t] of this.trains.entries()) {
      const def = this.bound.trains[i]!
      if (t.phase === 'idle') {
        const next = nextArrival(def, t)
        if (!next || next.tick > this.tick) continue
        this.set(i, {
          last: { tick: next.tick, index: next.index, station: next.station },
          arrival: next.index
        })
        this.depart(i, next)
        continue
      }
      const a = this.arrival(i)
      if (!a) continue
      if (t.phase === 'held') this.depart(i, a)
      else if (t.phase === 'travelling' && this.tick >= t.since + a.travel) this.arrive(i, a)
      else if (t.phase === 'stopped') this.load(i, a)
    }
  }

  private load(i: number, a: BoundArrival): void {
    const t = this.trains[i]!
    if (a.load && this.tick > t.since) {
      const cargo = loadStep(t.cargo, a.load)
      if (!vecEqual(cargo, t.cargo)) this.set(i, { cargo, changed: this.tick })
    }
    this.checkLeave(i, a)
  }
}

/**
 * Runs the trains for one tick. They read the stops' states and the networks
 * as they were after the last tick, as every entity does (§ Tick model).
 */
export function stepTrains(
  bound: BoundTrains,
  prev: readonly TrainState[],
  tick: number,
  ctx: TrainContext
): { trains: TrainState[]; events: TrainEvent[] } {
  const trains = trainsIn(bound, prev, ctx.graph)
  const run = new TrainTick(bound, trains, tick, ctx)
  run.leave()
  run.wait()
  run.move()
  return { trains, events: run.events }
}

/** The train's next arrival: the first after the last one it started (by tick, then index). */
function nextArrival(def: BoundTrain, t: TrainState): BoundArrival | undefined {
  const last = t.last
  if (!last) return def.arrivals[0]
  return def.arrivals.find(
    (a) => a.tick > last.tick || (a.tick === last.tick && a.index > last.index)
  )
}

/**
 * Every bound train's state: from `prev` (matched by id), or idle with its
 * start cargo before its first tick. A kept train whose arrival no longer
 * binds (removed, or its stops gone) ends it and is idle; one whose stop
 * left the blueprint while another of the station remains picks again
 * (held) when it was on the way or waiting, and is idle when it had stopped.
 */
export function trainsIn(
  bound: BoundTrains,
  prev: readonly TrainState[],
  graph: CircuitGraph
): TrainState[] {
  const byId = new Map(prev.map((t) => [t.id, t]))
  return bound.trains.map((def) => {
    const t = byId.get(def.id)
    return t ? reconciled(t, def, graph) : initialTrain(def)
  })
}

const IDLE: Partial<TrainState> = {
  phase: 'idle',
  arrival: undefined,
  stop: undefined,
  pullIn: undefined,
  held: undefined
}

function reconciled(t: TrainState, def: BoundTrain, graph: CircuitGraph): TrainState {
  if (t.arrival === undefined) return t
  const a = def.arrivals.find((x) => x.index === t.arrival)
  // Another arrival at its index (the one it ran was removed) does not take over its state.
  if (!a || a.tick !== t.last?.tick || a.station !== t.last.station)
    return without({ ...t, ...IDLE })
  if (t.stop === undefined || a.stops.some((si) => graph.stops[si]!.entity === t.stop)) return t
  if (t.phase === 'stopped' || t.phase === 'leaving') return without({ ...t, ...IDLE })
  return without({ ...t, phase: 'held', stop: undefined, pullIn: undefined, held: 'full' })
}

/** Drops the fields set to undefined. */
function without(t: TrainState): TrainState {
  for (const k of Object.keys(t) as (keyof TrainState)[]) if (t[k] === undefined) delete t[k]
  return t
}

/** What a stop reads from the trains: the stopped one, and how many head there. */
export function stopReadings(
  stops: readonly StopDef[],
  trains: readonly TrainState[]
): Map<number, Map<ReadingKind, SignalVec>> {
  const out = new Map<number, Map<ReadingKind, SignalVec>>()
  for (const stop of stops) {
    if (stop.model === undefined) continue
    let count = 0
    let stopped: TrainState | undefined
    for (const t of trains) {
      if (t.stop !== stop.entity || !COUNTS.has(t.phase)) continue
      count++
      if (t.phase === 'stopped' || t.phase === 'leaving') stopped = t
    }
    // One value per reading; the stop's chosen signal (T, C) sums it.
    out.set(
      stop.model,
      new Map<ReadingKind, SignalVec>([
        ['train-contents', stopped?.cargo ?? EMPTY_VEC],
        ['stopped-train', stopped ? new Map([[0, stopped.id]]) : EMPTY_VEC],
        ['trains-on-the-way', count ? new Map([[0, count]]) : EMPTY_VEC]
      ])
    )
  }
  return out
}

/**
 * Whether a train is in its stop's block, past the entry signal: from
 * `entering` ticks before it stops (at most its travel), or, after waiting,
 * once it moves in; until it leaves.
 */
function inBlock(t: TrainState, a: BoundArrival | undefined, tick: number): boolean {
  if (t.phase === 'stopped' || t.phase === 'leaving') return true
  if (!a) return false
  if (t.phase === 'travelling') return tick >= t.since + a.travel - Math.min(a.entering, a.travel)
  if (t.phase === 'waiting') return t.pullIn !== undefined && tick >= t.pullIn - a.entering
  return false
}

/**
 * What each entry signal reads while a train is in its stop's block: red
 * (§ Train stops). Signals without a signal-state reading are left out, as
 * are free blocks: they read as the circuit leaves them.
 */
export function entryReadings(
  bound: BoundTrains,
  graph: CircuitGraph,
  trains: readonly TrainState[],
  tick: number
): Map<number, SignalVec> {
  const out = new Map<number, SignalVec>()
  if (bound.entry.size === 0) return out
  const busy = new Set<number>()
  for (const [i, t] of trains.entries()) {
    if (t.stop === undefined || busy.has(t.stop)) continue
    const def = bound.trains[i]
    const a = def?.arrivals.find((x) => x.index === t.arrival)
    if (inBlock(t, a, tick)) busy.add(t.stop)
  }
  for (const stop of busy) {
    const signal = bound.entry.get(stop)
    const m = signal === undefined ? undefined : graph.modelOf.get(signal)
    if (m === undefined) continue
    const logic = graph.models[m]!.logic
    if (logic.kind === 'entity' && logic.signalState?.red !== undefined)
      out.set(m, new Map([[logic.signalState.red, 1]]))
  }
  return out
}

/** Whether each stop's block holds a train, by stop `entity_number` (for the tool window). */
export function busyBlocks(
  bound: BoundTrains,
  trains: readonly TrainState[],
  tick: number
): Set<number> {
  const out = new Set<number>()
  for (const [i, t] of trains.entries()) {
    if (t.stop === undefined) continue
    const a = bound.trains[i]?.arrivals.find((x) => x.index === t.arrival)
    if (inBlock(t, a, tick)) out.add(t.stop)
  }
  return out
}

const HELD_TEXT: Readonly<Record<HeldReason, string>> = {
  disabled: 'every stop is disabled',
  full: 'no free slot'
}

/** An event as text: "Train #3 held at Iron Unload: no free slot". */
export function trainEventText(e: TrainEvent): string {
  const at = e.station ? ` at ${e.station}` : ''
  const why = e.held ? `: ${HELD_TEXT[e.held]}` : ''
  const verb = { 'sets-off': 'set off to', held: 'held', arrives: 'arrived', leaves: 'left' }[
    e.event
  ]
  const place = e.event === 'sets-off' ? ` ${e.station}` : at
  return `Train #${e.train} ${verb}${place}${why}`
}

/** Why a train is held, for the train list. */
export const heldText = (reason: HeldReason): string => HELD_TEXT[reason]
