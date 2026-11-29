import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { AgentEvent } from '../../src/core/agent'
import type { BridgeApi } from '../../src/core/ipc'
import type { FakeScript } from '../fake-agent/fake-acp-agent.mts'
import { launchApp } from './launch'

/**
 * M6 step 2: the fake agent calls the blueprint MCP tools; main forwards each
 * call to the renderer, which answers from the live document store.
 */

declare global {
  interface Window {
    api: BridgeApi
  }
}

const FAKE_AGENT = resolve(__dirname, '..', 'fake-agent', 'fake-acp-agent.mts')
const corpus = (name: string): string => readFileSync(join(__dirname, '..', 'corpus', name), 'utf8')

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const script: FakeScript = {
    turns: [
      {
        steps: [
          { mcpListTools: true },
          { mcpCall: { tool: 'get_document_info' } },
          { mcpCall: { tool: 'query_entities', args: { name: 'roboport', limit: 2 } } },
          { mcpCall: { tool: 'get_entity', args: { entity_number: 999 } } },
          { mcpCall: { tool: 'get_blueprint_summary' } },
          { mcpCall: { tool: 'get_selection' } }
        ]
      }
    ]
  }
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      agent: { command: process.execPath, args: [FAKE_AGENT, JSON.stringify(script)] }
    })
  )
  app = await launchApp(userData)
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
})

test.afterAll(async () => {
  await app?.close()
})

test('the agent reads the open blueprint through the MCP tools', async () => {
  await page.getByTestId('import-button').click()
  await page.getByTestId('import-text').fill(corpus('roboport.txt'))
  await page.getByTestId('import-submit').click()
  await expect(page.getByTestId('entity-count')).toHaveText('9 entities')

  const messages = await page.evaluate(async () => {
    const events: AgentEvent[] = []
    const off = window.api.agent.onEvent((e) => events.push(e))
    await window.api.agent.prompt('doc-1', 'inspect')
    off()
    return events.flatMap((e) =>
      e.type === 'update' && e.update.kind === 'message' ? [e.update.text] : []
    )
  })
  const [tools, info, query, stale, summary, selection] = messages
  expect(tools).toBe(
    'tools: get_document_info,get_blueprint_summary,query_entities,get_entity,get_analysis,get_ascii_map,lookup_prototype,get_selection,render_snapshot,export_string,propose_edits,propose_import,discard_proposal'
  )
  const json = (text: string | undefined): Record<string, unknown> =>
    JSON.parse(text!.replace(/^mcp: /, '')) as Record<string, unknown>
  expect(json(info)).toMatchObject({ kind: 'blueprint', active_path: [], game_data: null })
  expect(json(query)).toMatchObject({ entities: [{ name: 'roboport' }] })
  expect(stale).toMatch(/^mcp error: stale-entity: /)
  expect(json(summary)).toMatchObject({ entity_count: 9, has_game_data: false })
  expect(json(selection)).toEqual({ path: [], entity_numbers: [] })
})
