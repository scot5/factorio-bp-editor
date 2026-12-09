import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import { HeadlessTimeout, runHeadless, type HeadlessRequest } from '@core/sim'
import type { HeadlessReply } from './headless-run'

/**
 * One agent `sim_run` (docs/spec/09-circuit-debugger.md § Agent access), in
 * a worker of its own: started per run and ended after it, so a long run
 * never holds up the user's debug session or the page.
 */

interface WorkerScope {
  onmessage:
    | ((
        event: MessageEvent<{
          blueprint: Blueprint
          db: PrototypeDb | null
          request: HeadlessRequest
          budget: number
        }>
      ) => void)
    | null
  postMessage(message: HeadlessReply): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event) => {
  const { blueprint, db, request, budget } = event.data
  const deadline = performance.now() + budget
  try {
    const result = runHeadless(blueprint, db, request, { now: () => performance.now(), deadline })
    scope.postMessage({ ok: true, result })
  } catch (error) {
    scope.postMessage({
      ok: false,
      timeout: error instanceof HeadlessTimeout,
      message: error instanceof Error ? error.message : 'The run failed.'
    })
  }
}
