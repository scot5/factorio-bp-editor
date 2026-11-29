import { spawn, type ChildProcess } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import type { AgentEvent, AgentPermissionRequest, AgentStatus, AgentStopReason } from '@core/agent'
import { readScratchFile, ScratchDirs, writeScratchFile } from './scratch'
import { jsonPreview, toAgentUpdate, toPermissionOptions } from './updates'

/** How to start the agent process. */
export interface AgentCommand {
  command: string
  args: string[]
  env?: Record<string, string>
}

export interface AgentServiceOptions {
  /** Folder that holds the per-session scratch directories. */
  scratchRoot: string
  /** The command to run; read on every start, so settings changes apply on restart. */
  command: () => AgentCommand
  clientInfo?: { name: string; version: string }
  /** How long `initialize` may take. */
  initializeTimeoutMs?: number
  /** MCP servers for a document's new session (the blueprint tools), when the agent takes HTTP servers. */
  mcpServers?: (docId: string) => Promise<acp.McpServer[]>
  /** Called when the process and its sessions are gone (stop or exit). */
  onTeardown?: () => void
  /** `_meta` for `session/new` (agent-specific options, such as tools Claude Code may not use). */
  sessionMeta?: () => Record<string, unknown> | undefined
}

/** Keep this much of the agent's stderr for error reports. */
export const STDERR_TAIL_BYTES = 4096

const ACP_AUTH_REQUIRED = -32000

interface Session {
  id: string
  cwd: string
}

interface PendingPermission {
  docId: string
  sessionId: string
  resolve: (response: acp.RequestPermissionResponse) => void
}

/**
 * The ACP client (docs/spec/07-agent-acp.md § Lifecycle). Owns one agent
 * process, one ACP session per document, the session scratch directories and
 * the pending permission requests. Nothing starts until `start()` is called.
 */
export class AgentService {
  private child: ChildProcess | undefined
  private connection: acp.ClientConnection | undefined
  private current: AgentStatus = { state: 'stopped' }
  private stderr = ''
  private readonly listeners = new Set<(event: AgentEvent) => void>()
  private readonly sessions = new Map<string, Promise<Session>>()
  private readonly docOfSession = new Map<string, string>()
  private readonly sessionCwd = new Map<string, string>()
  private readonly permissions = new Map<string, PendingPermission>()
  private readonly scratch: ScratchDirs
  private nextRequest = 1
  private starting: Promise<AgentStatus> | undefined
  private mcpHttp = false

  constructor(private readonly options: AgentServiceOptions) {
    this.scratch = new ScratchDirs(options.scratchRoot)
  }

  status(): AgentStatus {
    return this.current
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Spawns the agent and runs `initialize`. Resolves to the new status; never throws. */
  start(): Promise<AgentStatus> {
    if (this.current.state === 'ready') return Promise.resolve(this.current)
    this.starting ??= this.spawnAndInitialize().finally(() => {
      this.starting = undefined
    })
    return this.starting
  }

  /** Sends a prompt in the document's session (created on first use). Resolves when the turn ends. */
  async prompt(docId: string, text: string): Promise<AgentStopReason> {
    const status = await this.start()
    const connection = this.connection
    if (status.state !== 'ready' || !connection)
      throw new Error(status.message ?? 'Agent not running')
    try {
      const session = await this.session(docId, connection)
      const response = await connection.agent.request('session/prompt', {
        sessionId: session.id,
        prompt: [{ type: 'text', text }]
      })
      this.emit({ type: 'turn-end', docId, stopReason: response.stopReason })
      return response.stopReason
    } catch (error) {
      const message = this.describe(error)
      this.emit({ type: 'turn-error', docId, message })
      throw new Error(message, { cause: error })
    }
  }

  /** ACP `session/cancel` for the document's running turn; pending permissions answer `cancelled`. */
  async cancel(docId: string): Promise<void> {
    const session = await this.sessions.get(docId)?.catch(() => undefined)
    if (!session || !this.connection) return
    this.closePermissions((p) => p.docId === docId)
    await this.connection.agent.notify('session/cancel', { sessionId: session.id })
  }

  /** The user's answer to a permission request; `null` means cancelled (dismissed). */
  respondPermission(requestId: string, optionId: string | null): boolean {
    const pending = this.permissions.get(requestId)
    if (!pending) return false
    this.permissions.delete(requestId)
    pending.resolve({
      outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }
    })
    this.emit({ type: 'permission-closed', requestId })
    return true
  }

  /** Stops the agent process and removes the scratch directories. */
  async stop(): Promise<void> {
    const child = this.child
    this.teardown()
    if (child?.exitCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      child.kill()
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))])
    }
    await this.scratch.clear()
    this.setStatus({ state: 'stopped' })
  }

  private async spawnAndInitialize(): Promise<AgentStatus> {
    this.stderr = ''
    this.setStatus({ state: 'starting' })
    try {
      await this.scratch.clear() // stale directories from an earlier run
      const { command, args, env } = this.options.command()
      const child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
        windowsHide: true
      })
      this.child = child
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL_BYTES)
      })
      const spawned = new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      child.once('exit', (code, signal) => this.onExit(child, code, signal))
      await spawned

      const connection = this.client().connect(
        acp.ndJsonStream(
          Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>
        )
      )
      this.connection = connection
      const timeout = this.options.initializeTimeoutMs ?? 30_000
      const initialize: acp.InitializeRequest = {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
        clientInfo: this.options.clientInfo ?? null
      }
      const response = await withTimeout(
        connection.agent.request('initialize', initialize),
        timeout,
        'The agent did not answer initialize in time'
      )
      if (this.child !== child) return this.current // exited meanwhile
      this.mcpHttp = response.agentCapabilities?.mcpCapabilities?.http === true
      const info = response.agentInfo
      this.setStatus({
        state: 'ready',
        ...(info
          ? {
              agent: {
                name: info.name,
                ...(info.version ? { version: info.version } : {}),
                ...(info.title ? { title: info.title } : {})
              }
            }
          : {})
      })
    } catch (error) {
      const message = this.describe(error)
      this.teardown()
      this.setStatus(this.errorStatus(message))
    }
    return this.current
  }

  /** The ACP client handlers: updates, permission requests and scratch-only file access. */
  private client(): acp.ClientApp {
    return acp
      .client({ name: 'factorio-bp-editor' })
      .onNotification('session/update', ({ params }) => {
        const docId = this.docOfSession.get(params.sessionId)
        const update = toAgentUpdate(params.update)
        if (docId && update) this.emit({ type: 'update', docId, update })
      })
      .onRequest('session/request_permission', ({ params }) => this.askPermission(params))
      .onRequest('fs/read_text_file', ({ params }) =>
        fileRequest(async () => ({
          content: await readScratchFile(
            this.cwdOf(params.sessionId),
            params.path,
            params.line,
            params.limit
          )
        }))
      )
      .onRequest('fs/write_text_file', ({ params }) =>
        fileRequest(async () => {
          await writeScratchFile(this.cwdOf(params.sessionId), params.path, params.content)
          return {}
        })
      )
  }

  private askPermission(
    params: acp.RequestPermissionRequest
  ): Promise<acp.RequestPermissionResponse> {
    const docId = this.docOfSession.get(params.sessionId)
    // Nobody to ask (no window listening, unknown session): deny.
    if (!docId || this.listeners.size === 0) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    }
    const requestId = `permission-${this.nextRequest++}`
    const input = jsonPreview(params.toolCall.rawInput)
    const request: AgentPermissionRequest = {
      requestId,
      docId,
      title: params.toolCall.title ?? 'The agent asks for permission',
      ...(params.toolCall.kind ? { toolKind: params.toolCall.kind } : {}),
      ...(input ? { input } : {}),
      options: toPermissionOptions(params.options)
    }
    return new Promise((resolve) => {
      this.permissions.set(requestId, { docId, sessionId: params.sessionId, resolve })
      this.emit({ type: 'permission', request })
    })
  }

  private cwdOf(sessionId: string): string {
    const cwd = this.sessionCwd.get(sessionId)
    if (!cwd) throw new Error('Unknown session')
    return cwd
  }

  private session(docId: string, connection: acp.ClientConnection): Promise<Session> {
    let session = this.sessions.get(docId)
    if (!session) {
      session = this.newSession(docId, connection)
      this.sessions.set(docId, session)
      // A failed session/new (for example not logged in) is retried on the next prompt.
      session.catch(() => {
        if (this.sessions.get(docId) === session) this.sessions.delete(docId)
      })
    }
    return session
  }

  private async newSession(docId: string, connection: acp.ClientConnection): Promise<Session> {
    const cwd = await this.scratch.create()
    try {
      const mcpServers =
        this.mcpHttp && this.options.mcpServers ? await this.options.mcpServers(docId) : []
      const meta = this.options.sessionMeta?.()
      const { sessionId } = await connection.agent.request('session/new', {
        cwd,
        mcpServers,
        ...(meta ? { _meta: meta } : {})
      })
      this.docOfSession.set(sessionId, docId)
      this.sessionCwd.set(sessionId, cwd)
      return { id: sessionId, cwd }
    } catch (error) {
      if (isAuthRequired(error)) {
        this.setStatus({
          state: 'error',
          authRequired: true,
          message: this.describe(error),
          ...(this.current.agent ? { agent: this.current.agent } : {})
        })
      }
      throw error
    }
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return // stopped on purpose
    this.teardown()
    const how = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
    this.setStatus(this.errorStatus(`The agent exited (${how})`))
  }

  /** Drops the process, the connection, the sessions and pending permissions. */
  private teardown(): void {
    this.child = undefined
    this.connection?.close()
    this.connection = undefined
    this.sessions.clear()
    this.docOfSession.clear()
    this.sessionCwd.clear()
    this.closePermissions(() => true)
    this.options.onTeardown?.()
  }

  private closePermissions(match: (pending: PendingPermission) => boolean): void {
    for (const [requestId, pending] of this.permissions) {
      if (!match(pending)) continue
      this.permissions.delete(requestId)
      pending.resolve({ outcome: { outcome: 'cancelled' } })
      this.emit({ type: 'permission-closed', requestId })
    }
  }

  private errorStatus(message: string): AgentStatus {
    const stderrTail = this.stderr.trim()
    return { state: 'error', message, ...(stderrTail ? { stderrTail } : {}) }
  }

  private describe(error: unknown): string {
    if (error && typeof error === 'object' && 'message' in error) {
      const { message, data } = error as { message: unknown; data?: unknown }
      if (typeof message === 'string') return withDetails(message, data)
    }
    return typeof error === 'string' ? error : JSON.stringify(error)
  }

  private setStatus(status: AgentStatus): void {
    this.current = status
    this.emit({ type: 'status', status })
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

/** Runs a file request, turning failures into JSON-RPC errors that keep their message. */
async function fileRequest<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') throw acp.RequestError.resourceNotFound()
    const message = error instanceof Error ? error.message : String(error)
    throw new acp.RequestError(-32602, message)
  }
}

/**
 * A JSON-RPC error's message plus its `data.details`: an agent's uncaught
 * exception arrives as a bare "Internal error" with the real cause only there.
 */
function withDetails(message: string, data: unknown): string {
  if (!data || typeof data !== 'object' || !('details' in data)) return message
  const { details } = data as { details: unknown }
  if (typeof details !== 'string' || !details || message.includes(details)) return message
  return `${message}: ${details}`
}

function isAuthRequired(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === ACP_AUTH_REQUIRED
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
