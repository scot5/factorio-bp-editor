import type { Blueprint } from '../model'
import type { PrototypeDb } from '../prototypes'
import type { BreakHit, Breakpoint } from './breakpoints'
import { DebugSession } from './debugger'
import type { NotSimulated } from './graph'
import { parseScenario, type Override, type Scenario, type Unbound } from './scenario'
import type { TrainEvent } from './trains'
import type { Watch } from './watches'

/**
 * A headless run for the agent's `sim_run` (docs/spec/09-circuit-debugger.md
 * § Agent access): a separate session from tick 0, never the user's, with
 * its watches, breakpoints and train events collected as lists. Breakpoints
 * that would pause are recorded and the run goes on.
 */

/** Most ticks one run may take. */
export const MAX_HEADLESS_TICKS = 36_000
/** Longest list in a result; longer ones are cut and flagged `truncated`. */
export const MAX_HEADLESS_LIST = 2_000
/** Ticks between deadline checks. */
const CHECK_EVERY = 256

export interface HeadlessRequest {
  scenario?: Scenario
  ticks: number
  watches?: readonly Watch[]
  breakpoints?: readonly Breakpoint[]
  /** Added to the scenario's overrides (a blank scenario when there is none). */
  overrides?: readonly Override[]
}

export interface HeadlessWatch {
  id: string
  label?: string
  /** Change points: `[tick, value]`, value null while the target does not exist. */
  points: [number, number | null][]
}

export interface HeadlessResult {
  finalTick: number
  watches: HeadlessWatch[]
  /** Breakpoint hits: pausing ones with their reason, tracepoints with their line. */
  hits: Omit<BreakHit, 'entities' | 'nets'>[]
  trainEvents: TrainEvent[]
  notSimulated: readonly NotSimulated[]
  /** Scenario parts whose targets are not in the blueprint. */
  unbound: readonly Unbound[]
  truncated: boolean
}

/** Thrown when the run passes its deadline. */
export class HeadlessTimeout extends Error {
  constructor(readonly tick: number) {
    super(`The run did not finish in time (stopped at tick ${tick}).`)
  }
}

export interface HeadlessClock {
  now(): number
  /** `now()` value after which the run stops with `HeadlessTimeout`. */
  deadline: number
}

/** Runs `request.ticks` ticks (at most `MAX_HEADLESS_TICKS`) from tick 0. */
export function runHeadless(
  blueprint: Blueprint,
  db: PrototypeDb | null,
  request: HeadlessRequest,
  clock: HeadlessClock
): HeadlessResult {
  const ticks = Math.max(0, Math.min(MAX_HEADLESS_TICKS, Math.trunc(request.ticks)))
  const overrides = request.overrides ?? []
  const scenario = request.scenario ?? (overrides.length ? blankScenario() : undefined)
  const session = new DebugSession(blueprint, {
    db,
    scenario: scenario && {
      ...scenario,
      overrides: [...scenario.overrides, ...overrides]
    },
    breakpoints: request.breakpoints ?? [],
    watches: request.watches ?? [],
    // Nothing steps back: no keyframes after tick 0. The window keeps every
    // watch point (series are trimmed to the history's start).
    history: { interval: MAX_HEADLESS_TICKS + 1, window: MAX_HEADLESS_TICKS }
  })
  const collect = new Collector()
  for (let t = 0; t < ticks; t++) {
    if (t % CHECK_EVERY === 0 && clock.now() > clock.deadline)
      throw new HeadlessTimeout(session.tick)
    const total = session.logTotal
    const paused = session.forward(1, true)
    collect.hits(paused, session.log.slice(session.log.length - (session.logTotal - total)))
    collect.events(session.state.events)
  }
  const watches = (request.watches ?? []).map((w) => collect.watch(w, session))
  return {
    finalTick: session.tick,
    watches,
    hits: collect.hitList,
    trainEvents: collect.eventList,
    notSimulated: session.graph.notSimulated,
    unbound: session.bound.unbound,
    truncated: collect.truncated
  }
}

function blankScenario(): Scenario {
  const parsed = parseScenario({ version: 1, id: 'headless', name: 'Agent run', seed: 0 })
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.scenario
}

/** Gathers the lists, each capped at `MAX_HEADLESS_LIST`. */
class Collector {
  readonly hitList: HeadlessResult['hits'] = []
  readonly eventList: TrainEvent[] = []
  truncated = false

  private push<T>(list: T[], item: T): void {
    if (list.length < MAX_HEADLESS_LIST) list.push(item)
    else this.truncated = true
  }

  hits(
    paused: readonly BreakHit[],
    lines: readonly { tick: number; id: string; text: string }[]
  ): void {
    for (const { id, tick, reason } of paused) this.push(this.hitList, { id, tick, reason })
    for (const { id, tick, text } of lines)
      this.push(this.hitList, { id, tick, reason: '', log: text })
  }

  events(events: readonly TrainEvent[]): void {
    for (const e of events) this.push(this.eventList, e)
  }

  watch(w: Watch, session: DebugSession): HeadlessWatch {
    const series = session.series(w.id)
    const points: [number, number | null][] = []
    const n = series?.ticks.length ?? 0
    for (let i = 0; i < n; i++) points.push([series!.ticks[i]!, series!.values[i]!])
    if (points.length > MAX_HEADLESS_LIST) {
      this.truncated = true
      points.length = MAX_HEADLESS_LIST
    }
    return { id: w.id, ...(w.label ? { label: w.label } : {}), points }
  }
}
