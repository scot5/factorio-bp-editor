import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent, AgentUpdate } from '@core/agent'
import type { FakeScript } from '../../../tests/fake-agent/fake-acp-agent.mts'
import { AgentService, type AgentServiceOptions } from './service'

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
function startService(
  script: FakeScript,
  extra: Partial<AgentServiceOptions> = {}
): { service: AgentService; events: AgentEvent[] } {
  const events: AgentEvent[] = []
  service = new AgentService({
    scratchRoot: join(dir, 'scratch'),
    command: () => ({ command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] }),
    initializeTimeoutMs: 10_000,
    ...extra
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

const MODEL_OPTION = {
  type: 'select',
  id: 'model',
  name: 'Model',
  category: 'model',
  currentValue: 'default',
  options: [
    { value: 'default', name: 'Default' },
    { value: 'sonnet', name: 'Sonnet' },
    { value: 'opus', name: 'Opus' }
  ]
} as const

const EFFORT_OPTION = {
  type: 'select',
  id: 'effort',
  name: 'Effort',
  category: 'thought_level',
  currentValue: 'medium',
  options: [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' }
  ]
} as const

const CONFIG_SCRIPT: FakeScript = {
  configOptions: [
    { ...MODEL_OPTION, options: [...MODEL_OPTION.options] },
    { ...EFFORT_OPTION, options: [...EFFORT_OPTION.options] }
  ],
  turns: [{ steps: [{ reportConfig: true }] }, { steps: [{ reportConfig: true }] }]
}

function sessionEvents(events: AgentEvent[], docId = 'doc'): Record<string, string>[] {
  return events.flatMap((e) =>
    e.type === 'session' && e.docId === docId
      ? [Object.fromEntries(e.options.map((o) => [o.id, o.currentValue]))]
      : []
  )
}

describe('AgentService session config', () => {
  it('reports the options and applies the model, then the effort', async () => {
    const { service, events } = startService(CONFIG_SCRIPT, {
      choices: () => ({ model: 'opus', effort: 'high' })
    })
    await service.prompt('doc', 'hi')
    expect(messages(events)).toEqual([
      'config: {"calls":["model=opus","effort=high"],"current":{"model":"opus","effort":"high"}}'
    ])
    // One event, after the choices are applied.
    expect(sessionEvents(events)).toEqual([{ model: 'opus', effort: 'high' }])
    const event = events.find((e) => e.type === 'session')
    expect(event?.type === 'session' && event.options[0]).toEqual({
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'opus',
      choices: [
        { value: 'default', name: 'Default' },
        { value: 'sonnet', name: 'Sonnet' },
        { value: 'opus', name: 'Opus' }
      ]
    })
  })

  it('takes a session out of plan mode first', async () => {
    const mode = {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: 'plan',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' }
      ]
    } as const
    const { service, events } = startService(
      {
        ...CONFIG_SCRIPT,
        configOptions: [...CONFIG_SCRIPT.configOptions!, { ...mode, options: [...mode.options] }]
      },
      { choices: () => ({ model: 'opus', effort: null }) }
    )
    await service.prompt('doc', 'hi')
    expect(messages(events)).toEqual([
      'config: {"calls":["mode=default","model=opus"],"current":{"model":"opus","effort":"medium","mode":"default"}}'
    ])
  })

  it('sends nothing for the agent default, the current value or an unlisted one', async () => {
    const { service, events } = startService(CONFIG_SCRIPT, {
      choices: () => ({ model: 'gpt-4', effort: 'medium' })
    })
    await service.prompt('doc', 'hi')
    expect(messages(events)).toEqual([
      'config: {"calls":[],"current":{"model":"default","effort":"medium"}}'
    ])
    expect(sessionEvents(events)).toEqual([{ model: 'default', effort: 'medium' }])
  })

  it('applies a changed choice to the open sessions', async () => {
    let model: string | null = null
    const { service, events } = startService(CONFIG_SCRIPT, {
      choices: () => ({ model, effort: null })
    })
    await service.prompt('doc', 'hi')
    model = 'sonnet'
    await service.applyChoices()
    expect(sessionEvents(events)).toEqual([
      { model: 'default', effort: 'medium' },
      { model: 'sonnet', effort: 'medium' }
    ])
    await service.prompt('doc', 'again')
    expect(messages(events).at(-1)).toBe(
      'config: {"calls":["model=sonnet"],"current":{"model":"sonnet","effort":"medium"}}'
    )
  })

  it('follows config_option_update from the agent', async () => {
    const { service, events } = startService({
      ...CONFIG_SCRIPT,
      turns: [{ steps: [{ setConfig: { configId: 'effort', value: 'low' } }] }]
    })
    await service.prompt('doc', 'hi')
    expect(sessionEvents(events)).toEqual([
      { model: 'default', effort: 'medium' },
      { model: 'default', effort: 'low' }
    ])
  })
})

describe('AgentService instructions', () => {
  it('sends them as the system prompt when the agent supports it', async () => {
    const { service, events } = startService(
      {
        sessionCapabilities: { systemPrompt: true },
        turns: [{ steps: [{ reportSession: true }, { reportPrompt: true }] }]
      },
      { instructions: 'Be helpful.' }
    )
    await service.prompt('doc', 'hi')
    const [session, prompt] = messages(events)
    expect(JSON.parse(session!.replace('session: ', ''))).toMatchObject({
      systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'Be helpful.' }] }
    })
    expect(prompt).toBe('prompt: hi')
  })

  it('replaces the agent instructions when it offers override mode', async () => {
    const { service, events } = startService(
      {
        sessionCapabilities: { systemPrompt: 'override' },
        turns: [{ steps: [{ reportSession: true }] }]
      },
      { instructions: 'Be helpful.' }
    )
    await service.prompt('doc', 'hi')
    const [session] = messages(events)
    expect(JSON.parse(session!.replace('session: ', ''))).toMatchObject({
      systemPrompt: { mode: 'override', content: [{ type: 'text', text: 'Be helpful.' }] }
    })
  })

  it('puts them before the first prompt of a session otherwise', async () => {
    const { service, events } = startService(
      {
        turns: [
          { steps: [{ reportSession: true }, { reportPrompt: true }] },
          { steps: [{ reportPrompt: true }] }
        ]
      },
      { instructions: 'Be helpful.' }
    )
    await service.prompt('doc', 'hi')
    await service.prompt('doc', 'again')
    const [session, first, second] = messages(events)
    expect(session).not.toContain('systemPrompt')
    expect(first).toBe('prompt: Be helpful.\n\nhi')
    expect(second).toBe('prompt: again')
  })
})

describe('AgentService new chat', () => {
  it('closes the session; the next prompt starts a fresh one with the instructions', async () => {
    const closedDocs: string[] = []
    const { service, events } = startService(
      {
        sessionCapabilities: { close: true },
        turns: [
          { steps: [{ reportSession: true }, { reportPrompt: true }, { reportClosed: true }] }
        ]
      },
      { instructions: 'Rules.', onSessionClosed: (docId) => closedDocs.push(docId) }
    )
    await service.prompt('doc', 'one')
    const [firstSession] = messages(events)
    const { cwd } = JSON.parse(firstSession!.replace('session: ', '')) as { cwd: string }
    await service.newChat('doc')
    expect(closedDocs).toEqual(['doc'])
    expect(existsSync(cwd)).toBe(false)
    await service.prompt('doc', 'two')
    const [, , , secondSession, prompt, closed] = messages(events)
    expect(secondSession).not.toBe(firstSession)
    expect(prompt).toBe('prompt: Rules.\n\ntwo')
    expect(closed).toBe('closed: fake-session-1')
  })

  it('cancels a running turn quietly and drops its pending permission requests', async () => {
    const { service, events } = startService({
      turns: [
        {
          steps: [
            { message: 'working' },
            { permission: { toolCall: { toolCallId: 'p' }, options: [] } },
            { message: 'late' }
          ]
        }
      ]
    })
    const turn = service.prompt('doc', 'go')
    await until(() => events.some((e) => e.type === 'permission'))
    await service.newChat('doc')
    await expect(turn).resolves.toBe('cancelled')
    expect(events.some((e) => e.type === 'permission-closed')).toBe(true)
    expect(events.some((e) => e.type === 'turn-end')).toBe(false)
    expect(messages(events)).toEqual(['working'])
  })

  it('does nothing for a document without a session', async () => {
    const { service } = startService({})
    await expect(service.newChat('none')).resolves.toBeUndefined()
  })
})
