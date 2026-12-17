import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { TOOL_NAMES, type ToolResult } from '@core/agent'
import {
  ALWAYS_LOAD,
  BlueprintToolServer,
  TOOL_SERVER_NAME,
  toCallToolResult,
  toolList
} from './tool-server'

let server: BlueprintToolServer | undefined
const calls: { docId: string; tool: string; args: unknown }[] = []

afterEach(async () => {
  await server?.close()
  server = undefined
  calls.length = 0
})

function start(
  answer: (tool: string) => ToolResult = () => ({ ok: true, data: { n: 1 } })
): BlueprintToolServer {
  server = new BlueprintToolServer((docId, tool, args) => {
    calls.push({ docId, tool, args })
    return Promise.resolve(answer(tool))
  })
  return server
}

interface HttpEntry {
  url: string
  name: string
  headers: { name: string; value: string }[]
}

async function connect(entry: HttpEntry): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' })
  const headers = Object.fromEntries(entry.headers.map((h) => [h.name, h.value]))
  await client.connect(
    new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers } })
  )
  return client
}

async function httpEntry(docId: string): Promise<HttpEntry> {
  const entry = await server!.serverFor(docId)
  if (!('type' in entry) || entry.type !== 'http') throw new Error('expected an HTTP server')
  return entry
}

function rawPost(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end('{}')
  })
}

describe('toolList', () => {
  it('lists every core tool with an object JSON Schema', () => {
    const tools = toolList()
    expect(tools.map((t) => t.name)).toEqual(TOOL_NAMES)
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object')
      expect(tool._meta).toEqual({ [ALWAYS_LOAD]: true })
      expect(tool.annotations?.readOnlyHint).toBe(
        !tool.name.startsWith('propose_') && tool.name !== 'discard_proposal'
      )
    }
    const query = tools.find((t) => t.name === 'query_entities')!
    expect(Object.keys(query.inputSchema.properties ?? {})).toContain('has_warning')
  })
})

describe('toCallToolResult', () => {
  it('adds an image after the text', () => {
    expect(
      toCallToolResult({ ok: true, data: {}, image: { data: 'AAAA', mimeType: 'image/png' } })
    ).toEqual({
      content: [
        { type: 'text', text: '{}' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' }
      ]
    })
  })

  it('sends data as JSON text and errors as isError text', () => {
    expect(toCallToolResult({ ok: true, data: { a: 1 } })).toEqual({
      content: [{ type: 'text', text: '{"a":1}' }]
    })
    expect(toCallToolResult({ ok: false, code: 'stale-entity', message: 'gone' })).toEqual({
      content: [{ type: 'text', text: 'stale-entity: gone' }],
      isError: true
    })
  })
})

describe('BlueprintToolServer', () => {
  it('serves the tools over MCP and routes calls to the token’s document', async () => {
    start()
    const a = await httpEntry('doc-a')
    const b = await httpEntry('doc-b')
    expect(a.name).toBe(TOOL_SERVER_NAME)
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(a.headers[0]?.value).not.toBe(b.headers[0]?.value)

    const client = await connect(a)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual(TOOL_NAMES)
    const result = await client.callTool({ name: 'get_entity', arguments: { entity_number: 3 } })
    expect(result.content).toEqual([{ type: 'text', text: '{"n":1}' }])
    await client.close()

    const other = await connect(b)
    await other.callTool({ name: 'get_selection', arguments: {} })
    await other.close()
    expect(calls).toEqual([
      { docId: 'doc-a', tool: 'get_entity', args: { entity_number: 3 } },
      { docId: 'doc-b', tool: 'get_selection', args: {} }
    ])
  })

  it('returns tool failures as isError results', async () => {
    start(() => ({ ok: false, code: 'no-game-data', message: 'load it' }))
    const client = await connect(await httpEntry('doc'))
    const result = await client.callTool({ name: 'get_analysis', arguments: { report: 'power' } })
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'no-game-data: load it' }])
    await client.close()
  })

  it('rejects requests without a valid token, from other hosts, and after revokeAll', async () => {
    start()
    const entry = await httpEntry('doc')
    const auth = entry.headers[0]!.value
    const port = new URL(entry.url).port
    const json = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    }
    expect(await rawPost(entry.url, json)).toBe(401)
    expect(await rawPost(entry.url, { ...json, Authorization: 'Bearer nope' })).toBe(401)
    expect(
      await rawPost(entry.url, { ...json, Authorization: auth, Host: `evil.example:${port}` })
    ).toBe(404)
    expect(await rawPost(`http://127.0.0.1:${port}/other`, { ...json, Authorization: auth })).toBe(
      404
    )
    server!.revokeAll()
    expect(await rawPost(entry.url, { ...json, Authorization: auth })).toBe(401)
    expect(calls).toEqual([])
  })

  it('revokes only the tokens of one document', async () => {
    start()
    const a = await httpEntry('a')
    const b = await httpEntry('b')
    const json = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    }
    server!.revoke('a')
    expect(await rawPost(a.url, { ...json, Authorization: a.headers[0]!.value })).toBe(401)
    expect(await rawPost(b.url, { ...json, Authorization: b.headers[0]!.value })).not.toBe(401)
  })
})
