import type { AgentToolCall, ToolResult } from '@core/agent'

/** How long a forwarded tool call may take (docs/spec/07-agent-acp.md § Failure handling). */
export const TOOL_CALL_TIMEOUT_MS = 30_000

/**
 * Forwards MCP tool calls to the renderer, which owns the documents, and
 * matches the answers to the calls. Unanswered calls time out.
 */
export class ToolBridge {
  private readonly pending = new Map<string, (result: ToolResult) => void>()
  private nextCall = 1

  /** `send` delivers the call to the renderer; false when no window can take it. */
  constructor(
    private readonly send: (call: AgentToolCall) => boolean,
    private readonly timeoutMs = TOOL_CALL_TIMEOUT_MS
  ) {}

  call(docId: string, tool: string, args: unknown): Promise<ToolResult> {
    const callId = `tool-${this.nextCall++}`
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId)
        resolve({ ok: false, code: 'timeout', message: 'The app did not answer in time' })
      }, this.timeoutMs)
      this.pending.set(callId, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      if (!this.send({ callId, docId, tool, args })) {
        this.resolve(callId, {
          ok: false,
          code: 'no-document',
          message: 'The app window is not open'
        })
      }
    })
  }

  /** The renderer's answer; false for unknown (late or duplicate) call ids and malformed results. */
  resolve(callId: string, result: unknown): boolean {
    const done = this.pending.get(callId)
    if (!done) return false
    this.pending.delete(callId)
    done(
      isToolResult(result)
        ? result
        : { ok: false, code: 'internal', message: 'The app sent a malformed tool result' }
    )
    return true
  }
}

/** Shape check of an untrusted tool result from the renderer. */
export function isToolResult(value: unknown): value is ToolResult {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  if (r['ok'] === true) return 'data' in r && isImage(r['image'])
  return r['ok'] === false && typeof r['code'] === 'string' && typeof r['message'] === 'string'
}

function isImage(value: unknown): boolean {
  if (value === undefined) return true
  if (!value || typeof value !== 'object') return false
  const image = value as Record<string, unknown>
  return typeof image['data'] === 'string' && image['mimeType'] === 'image/png'
}
