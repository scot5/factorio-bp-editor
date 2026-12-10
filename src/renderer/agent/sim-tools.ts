import type { SimToolHost } from '@core/agent'
import { ROOT_PATH } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { runHeadlessInWorker } from '../sim/headless-run'
import { proposeBreakpoints, proposeScenario } from '../store/config-proposals'
import { breakpointsOf, scenariosOf, useDebug, watchesOf } from '../store/debug'

/**
 * The circuit debugger as the agent's `sim_*` tools see it
 * (docs/spec/09-circuit-debugger.md § Agent access): the saved config, a
 * headless run in a worker of its own, and a read-only view of the user's
 * session. The agent never controls the user's session.
 */
export function simToolHost(docId: string, db: PrototypeDb | null): SimToolHost {
  return {
    config() {
      const state = useDebug.getState()
      const { list, active } = scenariosOf(state, docId, ROOT_PATH)
      return {
        scenarios: list,
        active,
        breakpoints: breakpointsOf(state, docId, ROOT_PATH),
        watches: watchesOf(state, docId, ROOT_PATH)
      }
    },
    run: (blueprint, request) => runHeadlessInWorker(blueprint, db, request),
    session: () => sessionView(docId),
    proposeScenario: (scenario, summary) => proposeScenario(docId, scenario, summary),
    proposeBreakpoints: (breakpoints, watches, summary) =>
      proposeBreakpoints(docId, breakpoints, watches, summary)
  }
}

/** The user's session as plain JSON, or null when none runs for the document. */
function sessionView(docId: string): unknown {
  const state = useDebug.getState()
  const session = state.sessions[docId]
  if (!session) return null
  const { frame, probe } = session
  const watches = watchesOf(state, docId, session.path)
  const label = new Map(watches.map((w) => [w.id, w.label]))
  const probed = probe === null ? undefined : session.entities.get(probe)
  return {
    error: session.error ?? undefined,
    tick: frame?.tick ?? 0,
    head: frame?.head ?? 0,
    running: frame?.running ?? false,
    pause: frame?.pause,
    hits: frame?.hits?.map(({ id, tick, reason, log }) => ({ id, tick, reason, log })),
    watches: frame?.watches.map((w) => ({ ...w, label: label.get(w.id) })),
    probe: probed && {
      entity: probed.entity,
      red: probed.red,
      green: probed.green,
      output: probed.output,
      state: probed.state
    }
  }
}
