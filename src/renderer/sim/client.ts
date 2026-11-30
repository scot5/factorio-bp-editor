import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type { Breakpoint, NetworkRef, Override, SignalValue, Watch } from '@core/sim'
import type { SimRequest, SimResponse, Speed } from './protocol'

/**
 * The circuit debugger's worker, shared by every debug session
 * (docs/spec/09-circuit-debugger.md § Debug session). Started on the first
 * session; sends the DB only when it changes, and routes each response to
 * its session.
 */

let worker: Worker | null = null
let workerDb: PrototypeDb | null | undefined
let nextSession = 1
const listeners = new Map<string, (response: SimResponse) => void>()

function post(request: SimRequest): void {
  if (!worker) {
    worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<SimResponse>) => {
      const response = event.data
      if ('session' in response && response.session !== undefined)
        listeners.get(response.session)?.(response)
      else for (const listener of listeners.values()) listener(response)
    }
    worker.onerror = (event) => {
      for (const listener of listeners.values())
        listener({ kind: 'error', message: event.message || 'Debug worker failed.' })
    }
  }
  worker.postMessage(request)
}

export interface SimSessionHandle {
  readonly id: string
  edit(blueprint: Blueprint): void
  /** Scenario JSON (validated in the worker), or null for none; `clearManual` after saving the manual track into it. */
  setScenario(scenario: unknown, clearManual?: boolean): void
  /** Sets a reading or injects on a network from the next tick; null clears it. */
  override(target: Override['target'], signals: SignalValue[] | null): void
  setBreakpoints(breakpoints: readonly Breakpoint[]): void
  setWatches(watches: readonly Watch[]): void
  run(speed: Speed, until?: number): void
  pause(): void
  reset(): void
  /** Forward, or back when negative. */
  step(ticks: number): void
  seek(tick: number): void
  subscribe(entities: number[], nets: NetworkRef[]): void
  close(): void
}

/** Starts a debug session at tick 0; `onMessage` gets its compiled results, frames and errors. */
export function openSimSession(
  blueprint: Blueprint,
  db: PrototypeDb | null,
  scenario: unknown,
  onMessage: (response: SimResponse) => void
): SimSessionHandle {
  if (db !== workerDb) {
    post({ kind: 'db', db })
    workerDb = db
  }
  const session = `sim-${nextSession++}`
  listeners.set(session, onMessage)
  post({ kind: 'open', session, blueprint, scenario })
  return {
    id: session,
    edit: (bp) => post({ kind: 'edit', session, blueprint: bp }),
    setScenario: (s, clearManual) =>
      post({ kind: 'scenario', session, scenario: s, ...(clearManual ? { clearManual } : {}) }),
    override: (target, signals) => post({ kind: 'override', session, target, signals }),
    setBreakpoints: (b) => post({ kind: 'breakpoints', session, breakpoints: b }),
    setWatches: (w) => post({ kind: 'watches', session, watches: w }),
    run: (speed, until) =>
      post({
        kind: 'control',
        session,
        op: 'run',
        speed,
        ...(until === undefined ? {} : { until })
      }),
    pause: () => post({ kind: 'control', session, op: 'pause' }),
    reset: () => post({ kind: 'control', session, op: 'reset' }),
    step: (ticks) => post({ kind: 'step', session, ticks }),
    seek: (tick) => post({ kind: 'seek', session, tick }),
    subscribe: (entities, nets) => post({ kind: 'subscribe', session, entities, nets }),
    close: () => {
      post({ kind: 'close', session })
      listeners.delete(session)
    }
  }
}
