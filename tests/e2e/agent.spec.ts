import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { AgentEvent } from '../../src/core/agent'
import type { BridgeApi } from '../../src/core/ipc'
import type { FakeScript } from '../fake-agent/fake-acp-agent.mts'
import { launchApp } from './launch'

/**
 * M6 step 1: the agent bridge end to end, with the fake scripted ACP agent
 * (docs/spec/07-agent-acp.md § Testing). The real agent is never started.
 */

declare global {
  interface Window {
    api: BridgeApi
  }
}

const FAKE_AGENT = resolve(__dirname, '..', 'fake-agent', 'fake-acp-agent.mts')

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const script: FakeScript = {
    agentInfo: { name: 'fake-acp-agent', version: '1.0.0' },
    turns: [
      {
        steps: [
          { message: 'Looking' },
          {
            permission: {
              toolCall: { toolCallId: 'p1', title: 'Fetch a web page', kind: 'fetch' },
              options: [
                { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
              ]
            }
          }
        ]
      }
    ]
  }
  // A custom agent command in settings: this Node runs the fake agent with the script inline.
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      agent: { command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] }
    })
  )
  app = await launchApp(userData)
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
  await page.evaluate(() => {
    const w = window as unknown as { agentEvents: AgentEvent[] }
    w.agentEvents = []
    window.api.agent.onEvent((event) => w.agentEvents.push(event))
  })
})

test.afterAll(async () => {
  await app?.close()
})

function events(): Promise<AgentEvent[]> {
  return page.evaluate(() => (window as unknown as { agentEvents: AgentEvent[] }).agentEvents)
}

test('the agent does not start until asked', async () => {
  expect(await page.evaluate(() => window.api.agent.getStatus())).toEqual({ state: 'stopped' })
})

test('prompts stream updates and permission requests through the bridge', async () => {
  // The Agent tab is closed, so the app's agent store denies the request itself (07 § Permissions).
  const turn = page.evaluate(() => window.api.agent.prompt('doc-1', 'hello'))
  await expect.poll(async () => (await events()).find((e) => e.type === 'permission')).toBeTruthy()
  const permission = (await events()).find((e) => e.type === 'permission')
  if (permission?.type !== 'permission') throw new Error('no permission request')
  expect(permission.request).toMatchObject({
    docId: 'doc-1',
    title: 'Fetch a web page',
    options: [
      { id: 'allow', kind: 'allow_once' },
      { id: 'deny', kind: 'reject_once' }
    ]
  })
  expect(await turn).toBe('end_turn')

  const all = await events()
  const texts = all.flatMap((e) =>
    e.type === 'update' && e.update.kind === 'message' ? [e.update.text] : []
  )
  expect(texts).toEqual(['Looking', 'permission: cancelled'])
  expect(all).toContainEqual({
    type: 'permission-closed',
    requestId: permission.request.requestId
  })
  expect(all.find((e) => e.type === 'status' && e.status.state === 'ready')).toMatchObject({
    status: { agent: { name: 'fake-acp-agent', version: '1.0.0' } }
  })
  expect(all.at(-1)).toEqual({ type: 'turn-end', docId: 'doc-1', stopReason: 'end_turn' })

  // Out of scripted turns: the fake agent echoes.
  await page.evaluate(() => window.api.agent.prompt('doc-1', 'again'))
  const echo = (await events()).flatMap((e) =>
    e.type === 'update' && e.update.kind === 'message' ? [e.update.text] : []
  )
  expect(echo.at(-1)).toBe('echo: again')
})

test('rejects invalid arguments and stops on request', async () => {
  await expect(page.evaluate(() => window.api.agent.prompt('', 'x'))).rejects.toThrow(
    /Invalid arguments/
  )
  await page.evaluate(() => window.api.agent.stop())
  expect(await page.evaluate(() => window.api.agent.getStatus())).toEqual({ state: 'stopped' })
})
