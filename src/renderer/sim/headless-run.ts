import { ToolError } from '@core/agent'
import type { Blueprint } from '@core/model'
import type { PrototypeDb } from '@core/prototypes'
import type { HeadlessRequest, HeadlessResult } from '@core/sim'

/**
 * Starts a headless run in its own worker (docs/spec/09-circuit-debugger.md
 * § Agent access). The worker stops itself at `RUN_BUDGET_MS`; if it has not
 * answered a little after that, it is ended. Either way the call fails with
 * `timeout`, inside the agent's 30 s tool timeout (07).
 */

/** Time a run may take in the worker. */
export const RUN_BUDGET_MS = 25_000
/** Extra time before an unanswering worker is ended. */
const GRACE_MS = 2_000

export type HeadlessReply =
  { ok: true; result: HeadlessResult } | { ok: false; timeout: boolean; message: string }

export function runHeadlessInWorker(
  blueprint: Blueprint,
  db: PrototypeDb | null,
  request: HeadlessRequest,
  budget = RUN_BUDGET_MS
): Promise<HeadlessResult> {
  const worker = new Worker(new URL('./headless.worker.ts', import.meta.url), { type: 'module' })
  return new Promise<HeadlessResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.terminate()
      reject(new ToolError('timeout', 'The run did not finish in time.'))
    }, budget + GRACE_MS)
    const done = (): void => {
      clearTimeout(timer)
      worker.terminate()
    }
    worker.onmessage = (event: MessageEvent<HeadlessReply>) => {
      done()
      const reply = event.data
      if (reply.ok) resolve(reply.result)
      else reject(new ToolError(reply.timeout ? 'timeout' : 'internal', reply.message))
    }
    worker.onerror = (event) => {
      done()
      reject(new ToolError('internal', event.message || 'The simulation worker failed.'))
    }
    worker.postMessage({ blueprint, db, request, budget })
  })
}
