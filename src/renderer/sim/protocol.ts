import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type {
  BreakHit,
  EntityState,
  LogLine,
  NetworkRef,
  NoSource,
  NotSimulated,
  Override,
  ReadingKind,
  SignalId,
  SignalValue,
  TrainPhase,
  HeldReason,
  Unbound
} from '@core/sim'

/**
 * Messages between the renderer and the circuit debugger's worker
 * (docs/spec/09-circuit-debugger.md § Debug session). Each session is named
 * by an id the renderer picks; one worker runs every session.
 */

export type Speed = number | 'max'

export type SimRequest =
  /** Sent once per database change. */
  | { kind: 'db'; db: PrototypeDb | null }
  /** Compiles the blueprint and starts at tick 0. `scenario` is untrusted JSON, validated in the worker. */
  | {
      kind: 'open'
      session: string
      blueprint: Blueprint
      scenario?: unknown
      breakpoints?: unknown
      watches?: unknown
    }
  /** Hot reload after a document edit. */
  | { kind: 'edit'; session: string; blueprint: Blueprint }
  /** Replaces the watches (untrusted JSON, validated in the worker). */
  | { kind: 'watches'; session: string; watches: unknown }
  /** Replaces the breakpoints (untrusted JSON, validated in the worker). */
  | { kind: 'breakpoints'; session: string; breakpoints: unknown }
  /**
   * Makes a scenario the active one; null for none. After Save to scenario,
   * `saved` lists the manual events it stored: only those leave the manual track.
   */
  | { kind: 'scenario'; session: string; scenario: unknown; saved?: unknown }
  /** Sets a reading or injects on a network from the next tick (§ Overrides); null signals clear it. */
  | { kind: 'override'; session: string; target: unknown; signals: unknown }
  /** Run (at `speed`, until tick `until` when given), pause or reset to tick 0. */
  | { kind: 'control'; session: string; op: 'run'; speed: Speed; until?: number }
  | { kind: 'control'; session: string; op: 'pause' | 'reset' }
  /** `ticks` forward, or back when negative. Pauses a run first. */
  | { kind: 'step'; session: string; ticks: number }
  /** Moves to a tick (the timeline). Pauses a run first. */
  | { kind: 'seek'; session: string; tick: number }
  /** What frames carry: the values of these networks and entities. */
  | { kind: 'subscribe'; session: string; entities: number[]; nets: NetworkRef[] }
  | { kind: 'close'; session: string }

export interface NetworkSummary {
  color: 'red' | 'green'
  anchor: { entity: number; connector: number }
  displayId: number
}

/** One entity's values in a frame. Signal ids in `state` are resolved to signals. */
export interface EntityFrame {
  entity: number
  red: SignalValue[]
  green: SignalValue[]
  output: SignalValue[]
  state?: EntityStateView
}

/** `EntityState` with signals instead of the worker's interned ids. */
export type EntityStateView = Omit<
  EntityState,
  'colorSignal' | 'filter' | 'recipe' | 'filters' | 'priorities'
> & {
  colorSignal?: SignalId
  filter?: SignalId
  recipe?: SignalId
  filters?: SignalId[]
  priorities?: SignalId[]
}

export interface NetworkFrame {
  ref: NetworkRef
  /** Absent when the reference names no network in the current graph. */
  values?: SignalValue[]
}

/** Why a run stopped by itself: it reached its tick, or breakpoints hit (`hits`). */
export type PauseReason = 'until' | 'breakpoint'

/** A breakpoint's hit count so far, and whether its targets exist in the current blueprint. */
export interface BreakpointStatus {
  id: string
  hits: number
  bound: boolean
}

/** A watch's value at the frame's tick; a whole-place watch also lists its signals. Null when unbound. */
export interface WatchFrame {
  id: string
  value: number | null
  values?: SignalValue[]
}

/** Change points (see `Series`) added since the last frame, or all of them with `replace`. */
export interface SeriesDelta {
  replace: boolean
  /** By watch id, plus `HIT_SERIES` for breakpoint hits and `TRAIN_SERIES` for train events. */
  data: { id: string; ticks: number[]; values: (number | null)[] }[]
}

/** The series id of how many breakpoints fired on each tick (timeline markers). */
export const HIT_SERIES = '#hits'

/** The series id of how many train events happened on each tick (timeline markers). */
export const TRAIN_SERIES = '#trains'

/** A scenario train at the frame's tick (§ Trains). */
export interface TrainFrame {
  id: number
  name?: string
  phase: TrainPhase
  /** The station of the arrival it runs. */
  station?: string
  /** Its destination stop's `entity_number`. */
  stop?: number
  held?: HeldReason
  /** The tick its phase began. */
  since: number
  cargo: SignalValue[]
  /** Stopped with a `manual` leave condition: the Leave button applies. */
  manual: boolean
}

export interface SimFrame {
  kind: 'frame'
  session: string
  tick: number
  /** The oldest tick that can be stepped back to, and the latest tick run. */
  historyStart: number
  head: number
  running: boolean
  speed: Speed
  /** The state was replayed with the current blueprint across an edit. */
  replayed: boolean
  edits: readonly number[]
  pause?: PauseReason
  /** The breakpoints that paused the run, with their reasons. */
  hits?: BreakHit[]
  breakpoints: BreakpointStatus[]
  /** Tracepoint lines since the last frame; with `logReplace`, the whole log instead. */
  log: LogLine[]
  logReplace: boolean
  watches: WatchFrame[]
  series: SeriesDelta
  /** The manual track: values set by hand during this run. */
  manual: Override[]
  /** The scenario's trains; empty without any. */
  trains: TrainFrame[]
  /** Train events in this tick, as text. */
  events: string[]
  /** Indexes in the last `compiled` message's `networks` of the networks carrying signals (the wire overlay). */
  active: number[]
  nets: NetworkFrame[]
  entities: EntityFrame[]
}

/** An entity's readings, and the one signal each outputs on where its settings choose one. */
export interface EntityReadings {
  entity: number
  readings: ReadingKind[]
  signals: Partial<Record<ReadingKind, SignalId>>
}

export type SimResponse =
  | {
      kind: 'compiled'
      session: string
      networks: NetworkSummary[]
      /** The index in `networks` of each wire, by its index in the blueprint's `wires`; -1 for none. */
      wireNets: number[]
      /** The readings of each simulated entity that has any (what sources and overrides can set). */
      readings: EntityReadings[]
      /** Train stops, their station names (arrivals name stations) and guessed entry signals. */
      stops: { entity: number; station: string; entrySignal?: number }[]
      /** Rail and chain signals, by `entity_number`. */
      railSignals: number[]
      notSimulated: NotSimulated[]
      unbound: Unbound[]
      noSource: NoSource[]
    }
  | SimFrame
  | { kind: 'error'; session?: string; message: string }
