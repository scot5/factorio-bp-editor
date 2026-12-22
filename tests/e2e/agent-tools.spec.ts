import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { AgentEvent } from '../../src/core/agent'
import type { BridgeApi } from '../../src/core/ipc'
import { importCorpus, launchWithFakeAgent } from './fake-agent'

/**
 * M6 step 2: the fake agent calls the blueprint MCP tools; main forwards each
 * call to the renderer, which answers from the live document store.
 */

declare global {
  interface Window {
    api: BridgeApi
  }
}

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  ;({ app, page } = await launchWithFakeAgent({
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
  }))
})

test.afterAll(async () => {
  await app?.close()
})

test('the agent reads the open blueprint through the MCP tools', async () => {
  await importCorpus(page, 'roboport.txt', '9 entities')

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
    'tools: get_document_info,get_blueprint_summary,query_entities,get_entity,get_analysis,get_ascii_map,lookup_prototype,get_guide,list_instances,get_parameters,search_library,trace_belt,explain_network,check_balancer,find_balancer,get_selection,render_snapshot,propose_edits,propose_import,discard_proposal,sim_get_config,sim_run,sim_get_session,propose_scenario,propose_breakpoints'
  )
  const json = (text: string | undefined): Record<string, unknown> =>
    JSON.parse(text!.replace(/^mcp: /, '')) as Record<string, unknown>
  expect(json(info)).toMatchObject({ kind: 'blueprint', game_data: null })
  expect(json(query)).toMatchObject({ entities: [{ name: 'roboport' }] })
  expect(stale).toMatch(/^mcp error: stale-entity: /)
  expect(json(summary)).toMatchObject({ entity_count: 9, has_game_data: false })
  expect(json(selection)).toEqual({ entity_numbers: [] })
})
