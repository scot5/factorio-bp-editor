import { SimHost } from './host'
import type { SimRequest, SimResponse } from './protocol'

/**
 * The circuit debugger's Web Worker (docs/spec/09-circuit-debugger.md
 * § Debug session). Separate from the analysis worker, so a long run never
 * delays analysis results. The logic is in `host.ts`.
 */

interface WorkerScope {
  onmessage: ((event: MessageEvent<SimRequest>) => void) | null
  postMessage(message: SimResponse): void
}

const scope = self as unknown as WorkerScope

// A message to ourselves runs after the messages already waiting, unlike a
// microtask, and without setTimeout's minimum delay.
const channel = new MessageChannel()
const queue: (() => void)[] = []
channel.port1.onmessage = () => queue.shift()?.()

const host = new SimHost({
  post: (message) => scope.postMessage(message),
  now: () => performance.now(),
  later: (fn, ms) => {
    if (ms > 0) {
      setTimeout(fn, ms)
      return
    }
    queue.push(fn)
    channel.port2.postMessage(null)
  }
})

scope.onmessage = (event) => host.handle(event.data)
