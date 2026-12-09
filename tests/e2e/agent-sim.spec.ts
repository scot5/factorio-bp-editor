import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { encode } from '../../src/core/codec'
import type { AgentEvent } from '../../src/core/agent'
import type { BridgeApi } from '../../src/core/ipc'
import { CircuitBuilder, sig } from '../../src/core/sim/test-circuits'
import { importText, launchWithFakeAgent } from './fake-agent'
import { openPanel } from './launch'

/**
 * 09 § Agent access: the fake agent runs the circuit simulation headless
 * through `sim_run` and reads the debugger config and session.
 */

declare global {
  interface Window {
    api: BridgeApi
  }
}

const C = sig('C')
const out = { signal: C, at: { entity: { entity: 2 }, side: 'output', wires: 'both' } }

/** A clock: the decider (2) outputs C = (t − 1) mod 60 after tick t. */
function clock(): string {
  const b = new CircuitBuilder()
  const k = b.constant([[C, 1]])
  const d = b.decider({
    conditions: [{ first_signal: C, comparator: '<', constant: 60 }],
    outputs: [{ signal: C }]
  })
  b.wire('red', k, 'in', d, 'in').wire('red', d, 'out', d, 'in')
  return encode({ blueprint: b.blueprint() as never })
}

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  ;({ app, page } = await launchWithFakeAgent(
    {
      turns: [
        {
          steps: [
            {
              mcpCall: {
                tool: 'sim_run',
                args: {
                  ticks: 120,
                  watches: [{ id: 'clock', target: out }],
                  breakpoints: [
                    {
                      id: 'top',
                      enabled: true,
                      when: { kind: 'crosses', value: out, direction: 'up', threshold: 59 }
                    }
                  ]
                }
              }
            },
            { mcpCall: { tool: 'sim_get_config' } },
            { mcpCall: { tool: 'sim_get_session' } },
            { mcpCall: { tool: 'sim_run', args: { scenario_id: 'nope', ticks: 1 } } }
          ]
        },
        {
          steps: [
            {
              mcpCall: {
                tool: 'propose_breakpoints',
                args: {
                  breakpoints: [
                    {
                      id: 'top',
                      enabled: true,
                      when: { kind: 'crosses', value: out, direction: 'up', threshold: 59 }
                    }
                  ],
                  watches: [{ id: 'clock', label: 'Clock', target: out }],
                  summary: 'Break when the clock wraps.'
                }
              }
            }
          ]
        },
        { steps: [{ mcpCall: { tool: 'sim_get_config' } }] }
      ]
    },
    { noticeAccepted: true }
  ))
})

test.afterAll(async () => {
  await app?.close()
})

/** Sends a prompt and returns the fake agent's messages (one per step). */
function prompt(text: string): Promise<string[]> {
  return page.evaluate(async (text) => {
    const events: AgentEvent[] = []
    const off = window.api.agent.onEvent((e) => events.push(e))
    await window.api.agent.prompt('doc-1', text)
    off()
    return events.flatMap((e) =>
      e.type === 'update' && e.update.kind === 'message' ? [e.update.text] : []
    )
  }, text)
}

const json = (text: string | undefined): Record<string, unknown> =>
  JSON.parse((text ?? '').replace(/^mcp: /, '')) as Record<string, unknown>

test('the agent runs the simulation headless and reads the config', async () => {
  await importText(page, clock(), '2 entities')
  const [run, config, session, unknown] = await prompt('run it')
  const result = json(run)
  expect(result).toMatchObject({ path: [], final_tick: 120, train_events: [], not_simulated: [] })
  const [watch] = result['watches'] as { id: string; points: [number, number][] }[]
  expect(watch!.id).toBe('clock')
  expect(watch!.points.slice(0, 3)).toEqual([
    [0, 0],
    [2, 1],
    [3, 2]
  ])
  const hits = result['hits'] as { id: string; tick: number }[]
  expect(hits.map((h) => h.tick)).toEqual([60, 120])
  expect(json(config)).toEqual({
    path: [],
    scenarios: [],
    active: null,
    breakpoints: [],
    watches: []
  })
  expect(session).toBe('mcp: null')
  expect(unknown).toBe('mcp error: invalid-input: No scenario nope in this blueprint.')
})

test('a breakpoint proposal changes the debug config only once accepted', async () => {
  await openPanel(page, 'agent')
  const [proposed] = await prompt('watch it')
  expect(json(proposed)).toMatchObject({ proposal: { kind: 'breakpoints', path: [] } })
  const card = page.getByTestId('config-proposal')
  await expect(card).toContainText('Debug config: 1 breakpoint(s), 1 watch(es)')
  await expect(card.getByTestId('config-proposal-item')).toHaveCount(2)
  await card.getByTestId('config-proposal-accept').click()
  await expect(card).toBeHidden()
  const [config] = await prompt('check')
  expect(json(config)).toMatchObject({
    breakpoints: [{ id: 'top' }],
    watches: [{ id: 'clock', label: 'Clock', color: 0 }]
  })
})
