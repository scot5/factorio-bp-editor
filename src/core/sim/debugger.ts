import { layoutBlueprint, type Blueprint } from '../model'
import {
  dbPrototypeLookup,
  fallbackPrototypeLookup,
  type PrototypeDb,
  type PrototypeLookup
} from '../prototypes'
import { evaluateBreakpoints, MAX_LOG_LINES, type BreakHit, type Breakpoint } from './breakpoints'
import { compile, type CircuitGraph } from './graph'
import { Series, watchValue, type Watch } from './watches'
import { History, type HistoryOptions } from './history'
import { remapState, type Compiled } from './reload'
import {
  bindScenario,
  NO_INPUTS,
  parseScenario,
  type BoundScenario,
  type Override,
  type Scenario
} from './scenario'
import type { SignalValue } from './types'
import { initialState, step, type SimState } from './session'
import { SignalTable } from './signals'

/**
 * A debug session (docs/spec/09-circuit-debugger.md § Debug session): the
 * compiled graph, the active scenario, the current state and the history,
 * with the moves the controls make (step, step back, seek, reset) and hot
 * reload. It runs ticks when asked; pacing a run is the worker's job.
 */

export interface DebugSessionOptions {
  db?: PrototypeDb | null
  scenario?: Scenario
  breakpoints?: readonly Breakpoint[]
  watches?: readonly Watch[]
  history?: Partial<HistoryOptions>
}

/** A tracepoint's line in the log. */
export interface LogLine {
  tick: number
  /** The breakpoint that wrote it. */
  id: string
  text: string
}

/** The scenario a manual track binds to when no scenario is active. */
const BLANK_SCENARIO: Scenario = (() => {
  const parsed = parseScenario({ version: 1, id: 'blank', name: 'None', seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
})()

export class DebugSession {
  /** Interned signals, shared by every compile of this session. */
  readonly signals = new SignalTable()
  readonly history: History
  private readonly db: PrototypeDb | null
  private readonly lookup: PrototypeLookup
  private scenarioValue: Scenario | undefined
  private graphValue!: CircuitGraph
  private boundValue!: BoundScenario
  private stateValue!: SimState
  private headTick = 0
  private replayedValue = false
  private manualValue: readonly Override[] = []
  private breakpointsValue: readonly Breakpoint[]
  private readonly logLines: LogLine[] = []
  private logEpochValue = 0
  private logTotalValue = 0
  private watchesValue: readonly Watch[]
  private readonly seriesById = new Map<string, Series>()
  /** How many breakpoints fired (paused or logged) on each tick, as change points. */
  private hitSeries = new Series()
  /** How many train events happened on each tick, as change points. */
  private trainSeries = new Series()
  private seriesEpochValue = 0

  constructor(blueprint: Blueprint, options: DebugSessionOptions = {}) {
    this.db = options.db ?? null
    this.lookup = this.db ? dbPrototypeLookup(this.db) : fallbackPrototypeLookup
    this.scenarioValue = options.scenario
    this.breakpointsValue = options.breakpoints ?? []
    this.watchesValue = options.watches ?? []
    for (const w of this.watchesValue) this.seriesById.set(w.id, new Series())
    this.history = new History(options.history)
    this.compileFrom(blueprint)
    this.reset()
  }

  get graph(): CircuitGraph {
    return this.graphValue
  }

  /** The active scenario bound to the graph: unbound parts and readings without a source. */
  get bound(): BoundScenario {
    return this.boundValue
  }

  get scenario(): Scenario | undefined {
    return this.scenarioValue
  }

  get state(): SimState {
    return this.stateValue
  }

  get tick(): number {
    return this.stateValue.tick
  }

  /** The latest tick run on this branch. */
  get head(): number {
    return this.headTick
  }

  /**
   * True when the current state comes from a replay across an edit: it was
   * replayed with the current blueprint, not the one that ran then.
   */
  get replayed(): boolean {
    return this.replayedValue
  }

  get breakpoints(): readonly Breakpoint[] {
    return this.breakpointsValue
  }

  /** Replaces the breakpoints; counts already kept stay with their ids. */
  setBreakpoints(breakpoints: readonly Breakpoint[]): void {
    this.breakpointsValue = breakpoints
  }

  get watches(): readonly Watch[] {
    return this.watchesValue
  }

  /**
   * Replaces the watches. A new watch's series is filled in by replaying the
   * kept history with the current blueprint; kept watches keep theirs.
   */
  setWatches(watches: readonly Watch[]): void {
    const fresh = watches.filter((w) => !this.seriesById.has(w.id))
    const ids = new Set(watches.map((w) => w.id))
    // Deleting the current entry while iterating a Map is safe.
    for (const id of this.seriesById.keys()) if (!ids.has(id)) this.seriesById.delete(id)
    this.watchesValue = watches
    for (const w of fresh) this.seriesById.set(w.id, new Series())
    if (fresh.length) this.backfill(fresh)
    this.seriesEpochValue++
  }

  /** A watch's change points; undefined for an unknown id. */
  series(id: string): Series | undefined {
    return this.seriesById.get(id)
  }

  /** Ticks on which breakpoints fired, as change points of how many did. */
  get hits(): Series {
    return this.hitSeries
  }

  /** Ticks with train events (§ Trains), as change points of how many there were. */
  get trainEvents(): Series {
    return this.trainSeries
  }

  /** Changes when series lose points other than from the front (reset, new branch, new watches). */
  get seriesEpoch(): number {
    return this.seriesEpochValue
  }

  private recordWatches(state: SimState, graph: CircuitGraph, watches = this.watchesValue): void {
    for (const w of watches) this.seriesById.get(w.id)?.add(state.tick, watchValue(w, graph, state))
  }

  /** Fills in new watches' series by replaying the kept history (report off). */
  private backfill(watches: readonly Watch[]): void {
    const key = this.history.keyframes[0]
    if (!key) return
    const compiled = this.compiled
    let s = remapState(key.state, key.at, compiled)
    this.recordWatches(s, compiled.graph, watches)
    while (s.tick < this.headTick) {
      s = this.advance(s, compiled, false).state
      this.recordWatches(s, compiled.graph, watches)
    }
  }

  /** Tracepoint lines, oldest first; at most `MAX_LOG_LINES`. */
  get log(): readonly LogLine[] {
    return this.logLines
  }

  /** Changes when lines are removed other than from the front (a reset, or a new branch). */
  get logEpoch(): number {
    return this.logEpochValue
  }

  /** Lines written in this epoch, including those dropped from the front. */
  get logTotal(): number {
    return this.logTotalValue
  }

  private get compiled(): Compiled {
    return { graph: this.graphValue, inputs: this.boundValue.inputs, scenario: this.scenarioValue }
  }

  private compileFrom(blueprint: Blueprint): void {
    this.graphValue = compile(layoutBlueprint(blueprint, this.lookup), this.lookup, {
      signals: this.signals,
      db: this.db
    })
    this.bind()
  }

  /** Binds the active scenario with the manual track's overrides added. */
  private bind(): void {
    const scenario = this.scenarioValue
    if (!scenario && this.manualValue.length === 0) {
      this.boundValue = { inputs: NO_INPUTS, unbound: [], noSource: [] }
      return
    }
    const base = scenario ?? BLANK_SCENARIO
    this.boundValue = bindScenario(
      this.manualValue.length
        ? { ...base, overrides: [...base.overrides, ...this.manualValue] }
        : base,
      this.graphValue
    )
  }

  /** Values set by hand during this run (§ Overrides), in the order they were set. */
  get manual(): readonly Override[] {
    return this.manualValue
  }

  /**
   * Sets a reading's value, or injects signals on a network, from the next
   * tick on; `null` clears it. The next tick runs with it. Set at a past
   * tick, it starts a new branch there: the ticks after it ran without it.
   */
  override(target: Override['target'], signals: SignalValue[] | null): void {
    this.branch()
    this.setManual([...this.manualValue, { tick: this.tick + 1, target, signals }])
  }

  /** A click on Leave: the train's `manual` leave condition holds from the next tick. */
  leave(train: number): void {
    this.override({ leave: train }, null)
  }

  /** Removes these events from the manual track (the ones Save to scenario stored), each once. */
  removeManual(events: readonly Override[]): void {
    const pending = events.map((e) => JSON.stringify(e))
    const kept = this.manualValue.filter((e) => {
      const i = pending.indexOf(JSON.stringify(e))
      if (i < 0) return true
      pending.splice(i, 1)
      return false
    })
    if (kept.length !== this.manualValue.length) this.setManual(kept)
  }

  /**
   * From a past tick, discards what came after it (history, log lines,
   * series points, overrides set later): the run goes on as a new branch.
   */
  private branch(): void {
    if (this.tick >= this.headTick) return
    this.history.truncateAfter(this.tick)
    this.truncateLog(this.tick)
    this.dropLaterOverrides()
    for (const series of this.seriesById.values()) series.truncateAfter(this.tick)
    this.hitSeries.truncateAfter(this.tick)
    this.trainSeries.truncateAfter(this.tick)
    this.seriesEpochValue++
    this.headTick = this.tick
  }

  /** Replaces the manual track (after Save to scenario, an empty one). */
  setManual(manual: readonly Override[]): void {
    const from = this.compiled
    this.manualValue = manual
    this.bind()
    this.stateValue = remapState(this.stateValue, from, this.compiled)
    this.history.record(this.stateValue, this.compiled, true)
  }

  /** Drops overrides set after the current tick: they belonged to the discarded branch. */
  private dropLaterOverrides(): void {
    const kept = this.manualValue.filter((o) => o.tick <= this.tick + 1)
    if (kept.length === this.manualValue.length) return
    this.manualValue = kept
    this.bind()
  }

  /** Back to tick 0 with the scenario's start values; the history and the manual track are cleared. */
  reset(): void {
    if (this.manualValue.length) {
      this.manualValue = []
      this.bind()
    }
    this.stateValue = initialState(this.graphValue, this.scenarioValue?.seed ?? 0)
    this.history.clear()
    this.history.record(this.stateValue, this.compiled, true)
    this.headTick = 0
    this.replayedValue = false
    this.clearLog()
    for (const id of this.seriesById.keys()) this.seriesById.set(id, new Series())
    this.hitSeries = new Series()
    this.hitSeries.add(0, 0)
    this.trainSeries = new Series()
    this.trainSeries.add(0, 0)
    this.recordWatches(this.stateValue, this.graphValue)
    this.seriesEpochValue++
  }

  private clearLog(): void {
    this.logLines.length = 0
    this.logEpochValue++
    this.logTotalValue = 0
  }

  /** Drops the lines written after `tick` (a new branch from the past). */
  private truncateLog(tick: number): void {
    const keep = this.logLines.findIndex((l) => l.tick > tick)
    if (keep < 0) return
    this.logLines.length = keep
    this.logEpochValue++
    this.logTotalValue = keep
  }

  private writeLog(hits: readonly BreakHit[]): void {
    for (const h of hits) {
      if (h.log === undefined) continue
      this.logLines.push({ tick: h.tick, id: h.id, text: h.log })
      this.logTotalValue++
    }
    if (this.logLines.length > MAX_LOG_LINES)
      this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES)
  }

  /** One tick, with the breakpoints checked; `report` false for a replay (counts only). */
  private advance(
    s: SimState,
    compiled: Compiled,
    report: boolean
  ): { state: SimState; hits: BreakHit[] } {
    const next = step(s, compiled.graph, compiled.inputs)
    if (this.breakpointsValue.length === 0) return { state: next, hits: [] }
    const { counts, hits } = evaluateBreakpoints(
      this.breakpointsValue,
      compiled.graph,
      s,
      next,
      report
    )
    return { state: { ...next, bp: counts }, hits }
  }

  /**
   * Runs `ticks` ticks from the current one. From a past tick this starts a
   * new branch: the history after it is dropped first. Tracepoints write to
   * the log. With `stop`, it stops after a tick on which breakpoints that
   * pause hit, and returns them; otherwise it returns [].
   */
  forward(ticks: number, stop = false): BreakHit[] {
    if (ticks <= 0) return []
    this.branch()
    const compiled = this.compiled
    let s = this.stateValue
    let paused: BreakHit[] = []
    for (let i = 0; i < ticks; i++) {
      const r = this.advance(s, compiled, true)
      s = r.state
      this.history.record(s, compiled)
      this.recordWatches(s, compiled.graph)
      this.hitSeries.add(s.tick, r.hits.length)
      this.trainSeries.add(s.tick, s.events.length)
      if (r.hits.length === 0) continue
      this.writeLog(r.hits)
      paused = r.hits.filter((h) => h.log === undefined)
      if (stop && paused.length > 0) break
    }
    this.stateValue = s
    this.headTick = s.tick
    this.trimSeries()
    return stop ? paused : []
  }

  /** Drops series points before the oldest kept tick. */
  private trimSeries(): void {
    const start = this.history.start
    for (const series of this.seriesById.values()) series.trimBefore(start)
    this.hitSeries.trimBefore(start)
    this.trainSeries.trimBefore(start)
  }

  /** Steps back `ticks` ticks, not before the oldest kept tick. */
  back(ticks: number): void {
    this.seek(this.tick - ticks)
  }

  /**
   * Moves to `tick`: within the history by restoring the nearest keyframe
   * and replaying, past the latest tick by running on. Clamped to the oldest
   * kept tick.
   */
  seek(tick: number): void {
    const target = Math.max(this.history.start, Math.trunc(tick))
    if (target <= this.headTick) {
      this.replayTo(target)
      return
    }
    this.replayTo(this.headTick)
    this.forward(target - this.headTick)
  }

  private replayTo(target: number): void {
    if (target === this.tick) return
    const key = this.history.nearest(target)
    if (!key) return
    const compiled = this.compiled
    let s: SimState
    // Replaying on from the current state is the same run, and cheaper.
    if (this.tick < target && key.state.tick <= this.tick) s = this.stateValue
    else {
      s = remapState(key.state, key.at, compiled)
      this.replayedValue = key.at.graph !== compiled.graph || key.at.inputs !== compiled.inputs
    }
    while (s.tick < target) s = this.advance(s, compiled, false).state
    this.stateValue = s
  }

  /**
   * Hot reload: recompiles from the edited blueprint and keeps the state per
   * `entity_number` + `name`. The next tick runs with the new graph.
   */
  edit(blueprint: Blueprint): void {
    const from = this.compiled
    this.compileFrom(blueprint)
    this.stateValue = remapState(this.stateValue, from, this.compiled)
    this.history.markEdit(this.tick)
    this.history.record(this.stateValue, this.compiled, true)
    if (this.tick === this.headTick) this.recordWatches(this.stateValue, this.graphValue)
  }

  /** Makes `scenario` the active one from the current tick. Rate tracks start again. */
  setScenario(scenario: Scenario | undefined): void {
    const from = this.compiled
    this.scenarioValue = scenario
    this.bind()
    this.stateValue = remapState(this.stateValue, from, this.compiled)
    this.history.record(this.stateValue, this.compiled, true)
  }
}
