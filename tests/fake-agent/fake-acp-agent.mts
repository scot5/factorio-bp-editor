/**
 * Fake ACP agent for tests (docs/spec/07-agent-acp.md § Testing).
 *
 * Speaks ACP over stdio like the real Claude adapter, but follows a script
 * instead of calling a model. Run it with Node 24 (type stripping) or with
 * Electron's Node (`ELECTRON_RUN_AS_NODE=1`):
 *
 *   node tests/fake-agent/fake-acp-agent.mts <script.json>
 *
 * The script is JSON (see `FakeScript`). Each `session/prompt` plays the next
 * turn of its session in order; once the turns run out, the agent echoes the
 * prompt text. Results of client calls (permission answers, file reads and
 * writes) are reported back as agent message chunks, so tests can assert on
 * them through the normal update stream.
 */
import { readFileSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'

export interface FakeScript {
  agentInfo?: { name: string; version: string; title?: string }
  /** Fail every `session/new` with ACP `auth_required`. */
  authRequired?: boolean
  /** Exit with this code right after `initialize`. */
  exitAfterInitialize?: number
  /** Written to stderr at start-up (for the stderr tail). */
  stderr?: string
  turns?: FakeTurn[]
}

export interface FakeTurn {
  steps: FakeStep[]
  /** Defaults to `end_turn` (or `cancelled` after a `session/cancel`). */
  stopReason?: acp.StopReason
  /** Fail the prompt with this JSON-RPC error message instead of stopping. */
  error?: string
}

export type FakeStep =
  | { message: string }
  | { thought: string }
  | { toolCall: acp.ToolCall }
  | { toolCallUpdate: acp.ToolCallUpdate }
  | { plan: acp.PlanEntry[] }
  /** Asks for permission; reports `permission: <optionId>` or `permission: cancelled`. */
  | { permission: { toolCall: acp.ToolCallUpdate; options: acp.PermissionOption[] } }
  /** Reports `read: <content>` or `read error: <message>`. `{cwd}` in the path is the session cwd. */
  | { readFile: string }
  /** Reports `write: ok` or `write error: <message>`. `{cwd}` in the path is the session cwd. */
  | { writeFile: { path: string; content: string } }
  /** Reports the `session/new` request as `session: <json>` (cwd, mcpServers). */
  | { reportSession: true }
  | { delay: number }
  /** Waits until the client sends `session/cancel`. */
  | { waitForCancel: true }
  | { exit: number }

function loadScript(): FakeScript {
  const file = process.argv[2] ?? process.env['FBE_FAKE_AGENT_SCRIPT']
  if (!file) return {}
  return JSON.parse(readFileSync(file, 'utf8')) as FakeScript
}

interface SessionState {
  request: acp.NewSessionRequest
  turn: number
  cancelled: boolean
  onCancel: (() => void) | undefined
}

const script = loadScript()
const sessions = new Map<string, SessionState>()
let nextSession = 1

if (script.stderr) process.stderr.write(script.stderr)

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : JSON.stringify(error)
}

function textOf(prompt: acp.ContentBlock[]): string {
  return prompt.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('')
}

async function playStep(
  step: FakeStep,
  sessionId: string,
  session: SessionState,
  client: acp.AgentContext
): Promise<void> {
  const say = (text: string): Promise<void> =>
    client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    })

  if ('message' in step) return say(step.message)
  if ('thought' in step) {
    return client.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: step.thought }
      }
    })
  }
  if ('toolCall' in step) {
    return client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'tool_call', ...step.toolCall }
    })
  }
  if ('toolCallUpdate' in step) {
    return client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'tool_call_update', ...step.toolCallUpdate }
    })
  }
  if ('plan' in step) {
    return client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'plan', entries: step.plan }
    })
  }
  if ('permission' in step) {
    const response = await client.request('session/request_permission', {
      sessionId,
      ...step.permission
    })
    const outcome = response.outcome
    return say(`permission: ${outcome.outcome === 'selected' ? outcome.optionId : 'cancelled'}`)
  }
  if ('readFile' in step) {
    try {
      const { content } = await client.request('fs/read_text_file', {
        sessionId,
        path: step.readFile.replace('{cwd}', session.request.cwd)
      })
      return await say(`read: ${content}`)
    } catch (error) {
      return say(`read error: ${errorMessage(error)}`)
    }
  }
  if ('writeFile' in step) {
    try {
      await client.request('fs/write_text_file', {
        sessionId,
        path: step.writeFile.path.replace('{cwd}', session.request.cwd),
        content: step.writeFile.content
      })
      return await say('write: ok')
    } catch (error) {
      return say(`write error: ${errorMessage(error)}`)
    }
  }
  if ('reportSession' in step) {
    const { cwd, mcpServers } = session.request
    return say(`session: ${JSON.stringify({ cwd, mcpServers })}`)
  }
  if ('delay' in step) {
    await new Promise((resolve) => setTimeout(resolve, step.delay))
    return
  }
  if ('waitForCancel' in step) {
    if (session.cancelled) return
    await new Promise<void>((resolve) => {
      session.onCancel = resolve
    })
    return
  }
  process.exit(step.exit)
}

const app = acp
  .agent({ name: 'fake-acp-agent' })
  .onRequest('initialize', () => {
    if (script.exitAfterInitialize !== undefined) {
      setTimeout(() => process.exit(script.exitAfterInitialize), 50)
    }
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: false },
      agentInfo: script.agentInfo ?? { name: 'fake-acp-agent', version: '1.0.0' },
      authMethods: []
    }
  })
  .onRequest('session/new', ({ params }) => {
    if (script.authRequired) throw acp.RequestError.authRequired(undefined, 'Please log in')
    const sessionId = `fake-session-${nextSession++}`
    sessions.set(sessionId, { request: params, turn: 0, cancelled: false, onCancel: undefined })
    return { sessionId }
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const session = sessions.get(params.sessionId)
    if (!session) throw acp.RequestError.sessionNotFound(params.sessionId)
    session.cancelled = false
    const turn = script.turns?.[session.turn++] ?? {
      steps: [{ message: `echo: ${textOf(params.prompt)}` }]
    }
    for (const step of turn.steps) {
      await playStep(step, params.sessionId, session, client)
      if (session.cancelled) return { stopReason: 'cancelled' }
    }
    if (turn.error) throw acp.RequestError.internalError(undefined, turn.error)
    return { stopReason: turn.stopReason ?? 'end_turn' }
  })
  .onNotification('session/cancel', ({ params }) => {
    const session = sessions.get(params.sessionId)
    if (!session) return
    session.cancelled = true
    session.onCancel?.()
    session.onCancel = undefined
  })

const connection = app.connect(
  acp.ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>
  )
)
void connection.closed.then(() => process.exit(0))
