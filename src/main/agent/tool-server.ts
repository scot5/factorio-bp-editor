import { randomBytes } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool
} from '@modelcontextprotocol/sdk/types.js'
import type * as acp from '@agentclientprotocol/sdk'
import { z } from 'zod'
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUTS,
  TOOL_NAMES,
  WRITE_TOOLS,
  type ToolResult
} from '@core/agent'

/** The MCP server name; the model sees tools as `mcp__factorio-blueprint__<tool>`. */
export const TOOL_SERVER_NAME = 'factorio-blueprint'

/** MCP tool `_meta` key that keeps a tool loaded in Claude Code instead of deferring it. */
export const ALWAYS_LOAD = 'anthropic/alwaysLoad'

/** Largest MCP request body accepted. */
export const MAX_MCP_BODY_BYTES = 1024 * 1024

/** Runs one tool call for a document (forwarded to the renderer). */
export type ToolCaller = (docId: string, tool: string, args: unknown) => Promise<ToolResult>

/** The MCP tool list, with JSON Schemas generated from the core zod inputs. */
export function toolList(): Tool[] {
  return TOOL_NAMES.map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    inputSchema: z.toJSONSchema(TOOL_INPUTS[name], { io: 'input' }) as Tool['inputSchema'],
    annotations: { readOnlyHint: !WRITE_TOOLS.has(name) },
    // Claude Code: always in the prompt, never deferred behind its tool search.
    _meta: { [ALWAYS_LOAD]: true }
  }))
}

/** A tool result as MCP content: the data as compact JSON, or the error as text. */
export function toCallToolResult(result: ToolResult): CallToolResult {
  if (result.ok) {
    const text = { type: 'text' as const, text: JSON.stringify(result.data) }
    if (!result.image) return { content: [text] }
    const { data, mimeType } = result.image
    return { content: [text, { type: 'image', data, mimeType }] }
  }
  return { content: [{ type: 'text', text: `${result.code}: ${result.message}` }], isError: true }
}

/**
 * The blueprint MCP server (docs/spec/07-agent-acp.md § Blueprint tools): local
 * streamable HTTP on 127.0.0.1, stateless, one bearer token per ACP session so
 * each call knows its document. Calls go to `call`, which forwards them to the renderer.
 */
export class BlueprintToolServer {
  private http: HttpServer | undefined
  private port = 0
  private readonly tokens = new Map<string, string>()

  constructor(private readonly call: ToolCaller) {}

  /** Starts listening on a random local port (once). */
  async listen(): Promise<void> {
    if (this.http) return
    const http = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(0, '127.0.0.1', () => resolve())
    })
    this.http = http
    this.port = (http.address() as AddressInfo).port
  }

  /** The `session/new` MCP server entry for a document, with a fresh token. */
  async serverFor(docId: string): Promise<acp.McpServer> {
    await this.listen()
    const token = randomBytes(32).toString('hex')
    this.tokens.set(token, docId)
    return {
      type: 'http',
      name: TOOL_SERVER_NAME,
      url: `http://127.0.0.1:${this.port}/mcp`,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }]
    }
  }

  /** Forgets the document's tokens (its session was closed for a new chat). */
  revoke(docId: string): void {
    for (const [token, owner] of this.tokens) if (owner === docId) this.tokens.delete(token)
  }

  /** Forgets every token (the agent stopped: its sessions are gone). */
  revokeAll(): void {
    this.tokens.clear()
  }

  async close(): Promise<void> {
    this.revokeAll()
    const http = this.http
    this.http = undefined
    if (http) await new Promise<void>((resolve) => http.close(() => resolve()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // DNS rebinding: only our own host name; the token: only sessions we created.
    if (req.headers.host !== `127.0.0.1:${this.port}` || !req.url?.startsWith('/mcp')) {
      return reply(res, 404, 'Not found')
    }
    const auth = req.headers.authorization ?? ''
    const docId = auth.startsWith('Bearer ') ? this.tokens.get(auth.slice(7)) : undefined
    if (!docId) return reply(res, 401, 'Unauthorized')
    if (req.method !== 'POST') return reply(res, 405, 'Method not allowed')

    let body: unknown
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return reply(res, 400, 'Bad request')
    }
    const server = this.mcpServer(docId)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless: every request stands alone
      enableJsonResponse: true
    })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      if (!res.headersSent) reply(res, 500, 'Internal error')
    }
  }

  private mcpServer(docId: string): Server {
    const server = new Server(
      { name: TOOL_SERVER_NAME, version: '1.0.0' },
      { capabilities: { tools: {} } }
    )
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolList() }))
    server.setRequestHandler(CallToolRequestSchema, async (request) =>
      toCallToolResult(await this.call(docId, request.params.name, request.params.arguments ?? {}))
    )
    return server
  }
}

function reply(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain' }).end(text)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_MCP_BODY_BYTES) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
