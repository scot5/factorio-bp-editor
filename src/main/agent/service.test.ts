import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent, AgentUpdate } from '@core/agent'
import type { FakeScript } from '../../../tests/fake-agent/fake-acp-agent.mts'
import { AgentService } from './service'

const FAKE_AGENT = resolve(__dirname, '../../../tests/fake-agent/fake-acp-agent.mts')

let dir: string
let service: AgentService | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fbe-agent-'))
})

afterEach(async () => {
  await service?.stop()
  service = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** An AgentService that runs the fake agent with `script`, recording every event. */
function startService(script: FakeScript): { service: AgentService; events: AgentEvent[] } {
  const events: AgentEvent[] = []
  service = new AgentService({
    scratchRoot: join(dir, 'scratch'),
    command: () => ({ command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] }),
    initializeTimeoutMs: 10_000
  })
  service.onEvent((event) => events.push(event))
  return { service, events }
}

function updates(events: AgentEvent[], docId = 'doc'): AgentUpdate[] {
  return events.flatMap((e) => (e.type === 'update' && e.docId === docId ? [e.update] : []))
}

function messages(events: AgentEvent[], docId = 'doc'): string[] {
  return updates(events, docId).flatMap((u) => (u.kind === 'message' ? [u.text] : []))
}

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('AgentService', () => {
  it('starts stopped and does not spawn until asked', () => {
    const { service } = startService({})
    expect(service.status()).toEqual({ state: 'stopped' })
  })

  it('initializes and reports the agent name', async () => {
    const { service, events } = startService({ agentInfo: { name: 'fake', version: '9.9' } })
    const status = await service.start()
    expect(status).toEqual({ state: 'ready', agent: { name: 'fake', version: '9.9' } })
    expect(events.map((e) => e.type === 'status' && e.status.state)).toEqual(['starting', 'ready'])
  })

  it('streams a scripted turn: messages, thoughts, tool calls and a plan', async () => {
    const { service, events } = startService({
      turns: [
        {
          steps: [
            { thought: 'thinking' },
            { message: 'Hello ' },
            { message: 'world' },
            {
              toolCall: {
                toolCallId: 't1',
                title: 'Read file',
                kind: 'read',
                status: 'pending',
                rawInput: { path: 'a.txt' }
              }
            },
            {
              toolCallUpdate: {
                toolCallId: 't1',
                status: 'completed',
                content: [{ type: 'content', content: { type: 'text', text: 'done' } }]
              }
            },
            { plan: [{ content: 'step one', status: 'pending', priority: 'high' }] }
          ]
        }
      ]
    })
    await expect(service.prompt('doc', 'hi')).resolves.toBe('end_turn')
    expect(updates(events)).toEqual([
      { kind: 'thought', text: 'thinking' },
      { kind: 'message', text: 'Hello ' },
      { kind: 'message', text: 'world' },
      {
        kind: 'tool-call',
        id: 't1',
        title: 'Read file',
        status: 'pending',
        toolKind: 'read',
        input: '{"path":"a.txt"}'
      },
      { kind: 'tool-call-update', id: 't1', status: 'completed', output: 'done' },
      { kind: 'plan', entries: [{ content: 'step one', status: 'pending', priority: 'high' }] }
    ])
    expect(events.at(-1)).toEqual({ type: 'turn-end', docId: 'doc', stopReason: 'end_turn' })
  })

  it('starts the agent on the first prompt and keeps one session per document', async () => {
    const { service, events } = startService({
      turns: [{ steps: [{ reportSession: true }] }, { steps: [{ reportSession: true }] }]
    })
    await service.prompt('a', 'one')
    await service.prompt('a', 'two') // second turn of the same session
    await service.prompt('b', 'three') // new session: its first turn
    const [first, second] = messages(events, 'a')
    expect(first).toBe(second)
    const session = JSON.parse(first!.replace('session: ', '')) as { cwd: string; mcpServers: [] }
    expect(session.mcpServers).toEqual([])
    expect(session.cwd.startsWith(join(dir, 'scratch'))).toBe(true)
    const [third] = messages(events, 'b')
    expect(third).not.toBe(first)
    expect(third!.startsWith('session: ')).toBe(true)
  })

  it('passes the document’s MCP servers to session/new and tears them down on stop', async () => {
    const script = JSON.stringify({ turns: [{ steps: [{ reportSession: true }] }] })
    const events: AgentEvent[] = []
    let teardowns = 0
    service = new AgentService({
      scratchRoot: join(dir, 'scratch'),
      command: () => ({ command: process.execPath, args: [FAKE_AGENT, script] }),
      mcpServers: (docId) =>
        Promise.resolve([
          { type: 'http', name: 'tools', url: `http://127.0.0.1:1/${docId}`, headers: [] }
        ]),
      onTeardown: () => teardowns++,
      sessionMeta: () => ({ claudeCode: { options: { disallowedTools: ['WebSearch'] } } })
    })
    service.onEvent((event) => events.push(event))
    await service.prompt('doc-7', 'hi')
    const session = JSON.parse(messages(events, 'doc-7')[0]!.replace('session: ', '')) as {
      mcpServers: unknown[]
      _meta: unknown
    }
    expect(session._meta).toEqual({ claudeCode: { options: { disallowedTools: ['WebSearch'] } } })
    expect(session.mcpServers).toEqual([
      { type: 'http', name: 'tools', url: 'http://127.0.0.1:1/doc-7', headers: [] }
    ])
    await service.stop()
    expect(teardowns).toBeGreaterThanOrEqual(1)
  })

  it('echoes when the script has no more turns', async () => {
    const { service, events } = startService({})
    await service.prompt('doc', 'ping')
    expect(messages(events)).toEqual(['echo: ping'])
  })

  it('forwards permission requests and returns the chosen option', async () => {
    const { service, events } = startService({
      turns: [
        {
          steps: [
            {
              permission: {
                toolCall: {
                  toolCallId: 'p',
                  title: 'Fetch a page',
                  kind: 'fetch',
                  rawInput: { url: 'x' }
                },
                options: [
                  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
                  { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
                ]
              }
            }
          ]
        }
      ]
    })
    const turn = service.prompt('doc', 'go')
    await until(() => events.some((e) => e.type === 'permission'))
    const request = events.find((e) => e.type === 'permission')
    if (request?.type !== 'permission') throw new Error('no permission event')
    expect(request.request).toEqual({
      requestId: request.request.requestId,
      docId: 'doc',
      title: 'Fetch a page',
      toolKind: 'fetch',
      input: '{"url":"x"}',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' }
      ]
    })
    expect(service.respondPermission(request.request.requestId, 'allow')).toBe(true)
    expect(service.respondPermission(request.request.requestId, 'allow')).toBe(false) // already answered
    await turn
    expect(messages(events)).toEqual(['permission: allow'])
    expect(events).toContainEqual({
      type: 'permission-closed',
      requestId: request.request.requestId
    })
  })

  it('answers cancelled when the user dismisses a permission request', async () => {
    const { service, events } = startService({
      turns: [{ steps: [{ permission: { toolCall: { toolCallId: 'p' }, options: [] } }] }]
    })
    const turn = service.prompt('doc', 'go')
    await until(() => events.some((e) => e.type === 'permission'))
    const request = events.find((e) => e.type === 'permission')
    if (request?.type !== 'permission') throw new Error('no permission event')
    service.respondPermission(request.request.requestId, null)
    await turn
    expect(messages(events)).toEqual(['permission: cancelled'])
  })

  it('denies permission requests when nobody listens', async () => {
    const script: FakeScript = {
      turns: [{ steps: [{ permission: { toolCall: { toolCallId: 'p' }, options: [] } }] }]
    }
    service = new AgentService({
      scratchRoot: join(dir, 'scratch'),
      command: () => ({ command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] })
    })
    await expect(service.prompt('doc', 'go')).resolves.toBe('end_turn')
  })

  it('cancels a running turn and its pending permission requests', async () => {
    const { service, events } = startService({
      turns: [
        { steps: [{ message: 'working' }, { waitForCancel: true }, { message: 'never sent' }] },
        { steps: [{ permission: { toolCall: { toolCallId: 'p' }, options: [] } }] }
      ]
    })
    const first = service.prompt('doc', 'go')
    await until(() => messages(events).includes('working'))
    await service.cancel('doc')
    await expect(first).resolves.toBe('cancelled')
    expect(messages(events)).toEqual(['working'])

    const second = service.prompt('doc', 'again')
    await until(() => events.some((e) => e.type === 'permission'))
    await service.cancel('doc')
    await expect(second).resolves.toBe('cancelled')
    expect(events.some((e) => e.type === 'permission-closed')).toBe(true)
  })

  it('lets the agent read and write files only in its scratch directory', async () => {
    const outside = join(dir, 'secret.txt')
    writeFileSync(outside, 'secret')
    const { service, events } = startService({
      turns: [
        {
          steps: [
            { writeFile: { path: '{cwd}/notes/a.txt', content: 'one\ntwo\nthree' } },
            { readFile: '{cwd}/notes/a.txt' },
            { readFile: outside },
            { writeFile: { path: outside, content: 'x' } },
            { readFile: '{cwd}/../escape.txt' },
            { readFile: 'relative.txt' }
          ]
        }
      ]
    })
    await service.prompt('doc', 'files')
    const [write, read, ...denied] = messages(events)
    expect(write).toBe('write: ok')
    expect(read).toBe('read: one\ntwo\nthree')
    expect(denied).toHaveLength(4)
    for (const message of denied) expect(message).toMatch(/error: .*scratch directory/)
    expect(readFileSync(outside, 'utf8')).toBe('secret')
  })

  it('reports an exit with the stderr tail', async () => {
    const { service, events } = startService({
      stderr: 'boom: config broken',
      exitAfterInitialize: 3
    })
    await service.start()
    await until(() => service.status().state === 'error')
    expect(service.status()).toEqual({
      state: 'error',
      message: 'The agent exited (code 3)',
      stderrTail: 'boom: config broken'
    })
    expect(
      events.filter((e) => e.type === 'status').map((e) => e.type === 'status' && e.status.state)
    ).toEqual(['starting', 'ready', 'error'])
  })

  it('restarts after an exit', async () => {
    const { service } = startService({ turns: [{ steps: [{ exit: 1 }] }] })
    await expect(service.prompt('doc', 'die')).rejects.toThrow()
    await until(() => service.status().state === 'error')
    await expect(service.start()).resolves.toMatchObject({ state: 'ready' })
  })

  it('fails to start when the command does not exist', async () => {
    service = new AgentService({
      scratchRoot: join(dir, 'scratch'),
      command: () => ({ command: join(dir, 'no-such-agent.exe'), args: [] })
    })
    const status = await service.start()
    expect(status.state).toBe('error')
    expect(status.message).toMatch(/ENOENT/)
  })

  it('reports auth_required from session/new and retries on the next prompt', async () => {
    const { service, events } = startService({ authRequired: true })
    await expect(service.prompt('doc', 'hi')).rejects.toThrow(/log in/)
    expect(service.status()).toMatchObject({ state: 'error', authRequired: true })
    expect(events.at(-1)).toMatchObject({ type: 'turn-error', docId: 'doc' })
  })

  it('reports a failed prompt as a turn error', async () => {
    const { service, events } = startService({ turns: [{ steps: [], error: 'model overloaded' }] })
    await expect(service.prompt('doc', 'hi')).rejects.toThrow(/model overloaded/)
    expect(events.at(-1)).toEqual({
      type: 'turn-error',
      docId: 'doc',
      message: expect.stringMatching(/model overloaded/)
    })
  })

  it('keeps the details of a bare internal error', async () => {
    const { service } = startService({ turns: [{ steps: [], crash: 'spawn claude ENOENT' }] })
    await expect(service.prompt('doc', 'hi')).rejects.toThrow('Internal error: spawn claude ENOENT')
  })

  it('stops the process and goes back to stopped', async () => {
    const { service } = startService({})
    await service.start()
    await service.stop()
    expect(service.status()).toEqual({ state: 'stopped' })
  })
})
