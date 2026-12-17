/**
 * Fake ACP agent for tests (docs/spec/07-agent-acp.md § Testing).
 *
 * Speaks ACP over stdio like the real Claude adapter, but follows a script
 * instead of calling a model. Run it with Node 24 (type stripping) or with
 * Electron's Node (`ELECTRON_RUN_AS_NODE=1`):
 *
 *   node tests/fake-agent/fake-acp-agent.mts '<script JSON>'
 *
 * The script is JSON text (see `FakeScript`), passed inline so the agent never
 * reads a file it was pointed at. Each `session/prompt` plays the next
 * turn of its session in order; once the turns run out, the agent echoes the
 * prompt text. Results of client calls (permission answers, file reads and
 * writes) and of MCP tool calls are reported back as agent message chunks, so tests can assert on
 * them through the normal update stream.
 */
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export interface FakeScript {
  agentInfo?: { name: string; version: string; title?: string }
  /** Fail every `session/new` with ACP `auth_required`. */
  authRequired?: boolean
  /** Exit with this code right after `initialize`. */
  exitAfterInitialize?: number
  /** Written to stderr at start-up (for the stderr tail). */
  stderr?: string
  turns?: FakeTurn[]
  /** `configOptions` of every new session (model, effort, …); `session/set_config_option` changes a copy. */
  configOptions?: acp.SessionConfigOption[]
  /** Session capabilities to advertise in `initialize`. */
  /** `systemPrompt: 'override'` also offers the override mode. */
  sessionCapabilities?: { systemPrompt?: boolean | 'override'; close?: boolean; resume?: boolean }
}

export interface FakeTurn {
  steps: FakeStep[]
  /** Defaults to `end_turn` (or `cancelled` after a `session/cancel`). */
  stopReason?: acp.StopReason
  /** Fail the prompt with this JSON-RPC error message instead of stopping. */
  error?: string
  /** Throw a plain Error with this message: the SDK answers a bare "Internal error" with it in `data.details`. */
  crash?: string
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
  /** Reports the `session/new` request as `session: <json>` (cwd, mcpServers, systemPrompt, _meta). */
  | { reportSession: true }
  /** Reports `config: <json>`: the `session/set_config_option` calls so far and the current values. */
  | { reportConfig: true }
  /** Reports the ids of the sessions closed with `session/close` as `closed: a,b`. */
  | { reportClosed: true }
  /** Reports `resumed: <session id>` for a session made by `session/resume`, else `resumed: none`. */
  | { reportResumed: true }
  /** Changes a config option as the agent itself would, and sends `config_option_update`. */
  | { setConfig: { configId: string; value: string } }
  /** Reports the prompt text of this turn as `prompt: <text>`. */
  | { reportPrompt: true }
  /** Calls a tool on the session's first HTTP MCP server; reports `mcp: <text>` or `mcp error: <text>`. */
  | { mcpCall: { tool: string; args?: Record<string, unknown> } }
  /** Reports the session's MCP tool names as `tools: a,b,c`. */
  | { mcpListTools: true }
  | { delay: number }
  /** Waits until the client sends `session/cancel`. */
  | { waitForCancel: true }
  | { exit: number }

/** The script is the first argument, as JSON text (never a file path). */
function loadScript(): FakeScript {
  const text = process.argv[2]
  return text ? (JSON.parse(text) as FakeScript) : {}
}

interface SessionState {
  request: acp.NewSessionRequest
  options: acp.SessionConfigOption[]
  /** `configId=value` of each `session/set_config_option`. */
  configCalls: string[]
  /** Text of the prompt being played. */
  prompt: string
  turn: number
  cancelled: boolean
  onCancel: (() => void) | undefined
  /** Made by `session/resume`. */
  resumed?: boolean
}

const script = loadScript()
const sessions = new Map<string, SessionState>()
const closed: string[] = []
let nextSession = 1

if (script.stderr) process.stderr.write(script.stderr)

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : JSON.stringify(error)
}

function textOf(prompt: acp.ContentBlock[]): string {
  return prompt.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('')
}

/** The `session/update` a streaming step sends, or null for other steps. */
function updateOf(step: FakeStep): acp.SessionUpdate | null {
  if ('message' in step) {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.message } }
  }
  if ('thought' in step) {
    return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: step.thought } }
  }
  if ('toolCall' in step) return { sessionUpdate: 'tool_call', ...step.toolCall }
  if ('toolCallUpdate' in step) return { sessionUpdate: 'tool_call_update', ...step.toolCallUpdate }
  if ('plan' in step) return { sessionUpdate: 'plan', entries: step.plan }
  return null
}

/** Steps that call the client; resolves to the text reported back. */
async function clientStep(
  step: FakeStep,
  sessionId: string,
  session: SessionState,
  client: acp.AgentContext
): Promise<string | null> {
  const cwd = session.request.cwd
  if ('permission' in step) {
    const { outcome } = await client.request('session/request_permission', {
      sessionId,
      ...step.permission
    })
    return `permission: ${outcome.outcome === 'selected' ? outcome.optionId : 'cancelled'}`
  }
  if ('readFile' in step) {
    const path = step.readFile.replace('{cwd}', cwd)
    return client.request('fs/read_text_file', { sessionId, path }).then(
      ({ content }) => `read: ${content}`,
      (error: unknown) => `read error: ${errorMessage(error)}`
    )
  }
  if ('writeFile' in step) {
    const path = step.writeFile.path.replace('{cwd}', cwd)
    return client
      .request('fs/write_text_file', { sessionId, path, content: step.writeFile.content })
      .then(
        () => 'write: ok',
        (error: unknown) => `write error: ${errorMessage(error)}`
      )
  }
  if ('mcpCall' in step || 'mcpListTools' in step) {
    return mcpStep(step, session.request).catch(
      (error: unknown) => `mcp failed: ${errorMessage(error)}`
    )
  }
  return reportStep(step, sessionId, session)
}

/** Steps that report the fake's own state; resolves to the text reported back. */
function reportStep(step: FakeStep, sessionId: string, session: SessionState): string | null {
  const cwd = session.request.cwd
  if ('reportPrompt' in step) return `prompt: ${session.prompt}`
  if ('reportSession' in step) {
    const { mcpServers, _meta, systemPrompt } = session.request
    return `session: ${JSON.stringify({
      cwd,
      mcpServers,
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(_meta ? { _meta } : {})
    })}`
  }
  if ('reportConfig' in step) {
    const current = Object.fromEntries(session.options.map((o) => [o.id, o.currentValue]))
    return `config: ${JSON.stringify({ calls: session.configCalls, current })}`
  }
  if ('reportClosed' in step) return `closed: ${closed.join(',')}`
  if ('reportResumed' in step) return `resumed: ${session.resumed ? sessionId : 'none'}`
  return null
}

/** Sets a select option's value; throws invalid params for an unknown option or value. */
function setOption(session: SessionState, configId: string, value: unknown): void {
  const option = session.options.find((o) => o.id === configId)
  if (option?.type !== 'select' || typeof value !== 'string') {
    throw acp.RequestError.invalidParams(undefined, `No option ${configId}`)
  }
  const values = option.options.flatMap((o) => ('group' in o ? o.options : [o]))
  if (!values.some((v) => v.value === value)) {
    throw acp.RequestError.invalidParams(undefined, `No value ${value} for ${configId}`)
  }
  option.currentValue = value
}

/** An MCP client for the first HTTP server of a session, with its headers. */
async function mcpClient(request: acp.NewSessionRequest): Promise<Client> {
  const server = request.mcpServers.find((m) => 'type' in m && m.type === 'http')
  if (!server || !('url' in server)) throw new Error('no HTTP MCP server in session/new')
  const headers = Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
  const client = new Client({ name: 'fake-acp-agent', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } })
  )
  return client
}

async function mcpStep(
  step: { mcpCall: { tool: string; args?: Record<string, unknown> } } | { mcpListTools: true },
  request: acp.NewSessionRequest
): Promise<string> {
  const mcp = await mcpClient(request)
  try {
    if ('mcpListTools' in step) {
      const { tools } = await mcp.listTools()
      return `tools: ${tools.map((t) => t.name).join(',')}`
    }
    const result = await mcp.callTool({
      name: step.mcpCall.tool,
      arguments: step.mcpCall.args ?? {}
    })
    const content = result.content as { type: string; text?: string }[]
    const text = content.map((c) => c.text ?? `[${c.type}]`).join('')
    return `${result.isError ? 'mcp error' : 'mcp'}: ${text}`
  } finally {
    await mcp.close()
  }
}

/** Steps that only wait or exit. */
async function controlStep(step: FakeStep, session: SessionState): Promise<void> {
  if ('delay' in step) {
    await new Promise((resolve) => setTimeout(resolve, step.delay))
  } else if ('waitForCancel' in step) {
    if (session.cancelled) return
    await new Promise<void>((resolve) => {
      session.onCancel = resolve
    })
  } else if ('exit' in step) {
    process.exit(step.exit)
  }
}

async function playStep(
  step: FakeStep,
  sessionId: string,
  session: SessionState,
  client: acp.AgentContext
): Promise<void> {
  if ('setConfig' in step) {
    setOption(session, step.setConfig.configId, step.setConfig.value)
    return client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'config_option_update', configOptions: session.options }
    })
  }
  const update = updateOf(step)
  if (update) return client.notify('session/update', { sessionId, update })
  const text = await clientStep(step, sessionId, session, client)
  if (text === null) return controlStep(step, session)
  return client.notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
  })
}

const app = acp
  .agent({ name: 'fake-acp-agent' })
  .onRequest('initialize', () => {
    if (script.exitAfterInitialize !== undefined) {
      setTimeout(() => process.exit(script.exitAfterInitialize), 50)
    }
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: false,
        mcpCapabilities: { http: true },
        sessionCapabilities: {
          ...systemPromptCapability(script.sessionCapabilities?.systemPrompt),
          ...(script.sessionCapabilities?.close ? { close: {} } : {}),
          ...(script.sessionCapabilities?.resume ? { resume: {} } : {})
        }
      },
      agentInfo: script.agentInfo ?? { name: 'fake-acp-agent', version: '1.0.0' },
      authMethods: []
    }
  })
  .onRequest('session/new', ({ params }) => {
    if (script.authRequired) throw acp.RequestError.authRequired(undefined, 'Please log in')
    const sessionId = `fake-session-${nextSession++}`
    const options = structuredClone(script.configOptions ?? [])
    sessions.set(sessionId, {
      request: params,
      options,
      configCalls: [],
      prompt: '',
      turn: 0,
      cancelled: false,
      onCancel: undefined
    })
    return { sessionId, ...(script.configOptions ? { configOptions: options } : {}) }
  })
  // Any id resumes: the fake keeps no transcripts, so a session from an earlier run is accepted as is.
  .onRequest('session/resume', ({ params }) => {
    if (!script.sessionCapabilities?.resume) throw acp.RequestError.methodNotFound('session/resume')
    const options = structuredClone(script.configOptions ?? [])
    sessions.set(params.sessionId, {
      request: { ...params, mcpServers: params.mcpServers ?? [] },
      options,
      configCalls: [],
      prompt: '',
      turn: 0,
      cancelled: false,
      onCancel: undefined,
      resumed: true
    })
    return script.configOptions ? { configOptions: options } : {}
  })
  .onRequest('session/set_config_option', ({ params }) => {
    const session = sessions.get(params.sessionId)
    if (!session) throw acp.RequestError.sessionNotFound(params.sessionId)
    session.configCalls.push(`${params.configId}=${String(params.value)}`)
    setOption(session, params.configId, params.value)
    return { configOptions: session.options }
  })
  .onRequest('session/close', ({ params }) => {
    if (!sessions.delete(params.sessionId)) {
      throw acp.RequestError.sessionNotFound(params.sessionId)
    }
    closed.push(params.sessionId)
    return {}
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const session = sessions.get(params.sessionId)
    if (!session) throw acp.RequestError.sessionNotFound(params.sessionId)
    session.cancelled = false
    session.prompt = textOf(params.prompt)
    const turn = script.turns?.[session.turn++] ?? {
      steps: [{ message: `echo: ${textOf(params.prompt)}` }]
    }
    for (const step of turn.steps) {
      await playStep(step, params.sessionId, session, client)
      if (session.cancelled) return { stopReason: 'cancelled' }
    }
    if (turn.error) throw acp.RequestError.internalError(undefined, turn.error)
    if (turn.crash) throw new Error(turn.crash)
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
await connection.closed
process.exit(0)

/** The `sessionCapabilities.systemPrompt` a script asks for. */
function systemPromptCapability(
  systemPrompt: boolean | 'override' | undefined
): Record<string, unknown> {
  if (!systemPrompt) return {}
  return { systemPrompt: systemPrompt === 'override' ? { mode: { override: {} } } : {} }
}
