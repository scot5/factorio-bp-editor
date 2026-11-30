import { layoutBlueprint, type Blueprint } from '../model'
import {
  dbPrototypeLookup,
  fallbackPrototypeLookup,
  type PrototypeDb,
  type PrototypeLookup
} from '../prototypes'
import { compile, type CircuitGraph } from './graph'
import { History, type HistoryOptions } from './history'
import { remapState, type Compiled } from './reload'
import { bindScenario, NO_INPUTS, type BoundScenario, type Scenario } from './scenario'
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
  scenario?: Scenario | undefined
  history?: Partial<HistoryOptions>
}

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

  constructor(blueprint: Blueprint, options: DebugSessionOptions = {}) {
    this.db = options.db ?? null
    this.lookup = this.db ? dbPrototypeLookup(this.db) : fallbackPrototypeLookup
    this.scenarioValue = options.scenario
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

  private bind(): void {
    this.boundValue = this.scenarioValue
      ? bindScenario(this.scenarioValue, this.graphValue)
      : { inputs: NO_INPUTS, unbound: [], noSource: [] }
  }

  /** Back to tick 0 with the scenario's start values; the history is cleared. */
  reset(): void {
    this.stateValue = initialState(this.graphValue, this.scenarioValue?.seed ?? 0)
    this.history.clear()
    this.history.record(this.stateValue, this.compiled, true)
    this.headTick = 0
    this.replayedValue = false
  }

  /**
   * Runs `ticks` ticks from the current one. From a past tick this starts a
   * new branch: the history after it is dropped first.
   */
  forward(ticks: number): void {
    if (ticks <= 0) return
    if (this.tick < this.headTick) {
      this.history.truncateAfter(this.tick)
      this.headTick = this.tick
    }
    const compiled = this.compiled
    let s = this.stateValue
    for (let i = 0; i < ticks; i++) {
      s = step(s, compiled.graph, compiled.inputs)
      this.history.record(s, compiled)
    }
    this.stateValue = s
    this.headTick = s.tick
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
    while (s.tick < target) s = step(s, compiled.graph, compiled.inputs)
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
